import crypto from 'node:crypto';
import {
  LIMITS,
  socketSendCommandSchema,
  socketStopCommandSchema,
  type ClientToServerEvents,
  type ConversationChangedEvent,
  type ServerToClientEvents,
  type SocketAckResult,
  type TurnDeltaEvent,
  type TurnDto,
  type TurnFinishedEvent,
  type TurnStartedEvent,
} from '@kairo/shared';
import type { Server, Socket } from 'socket.io';
import type { AppConfig } from '../config/env.js';
import type { AppLogger } from '../config/logger.js';
import { toPublicErrorBody } from '../middleware/errorHandler.js';
import type { AuthService } from '../services/authService.js';
import type { ChatEventBus, ChatService } from '../services/chatService.js';
import type { RateLimitService } from '../services/rateLimitService.js';
import { AppError } from '../utils/AppError.js';

interface SocketData {
  userId: string;
  sessionId: string;
  sessionExpiresAt: Date;
}

export type KairoSocketServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

export function createSocketEventBus(io: KairoSocketServer): ChatEventBus {
  return {
    emitTurnStarted(userId: string, event: TurnStartedEvent) {
      io.to(`user:${userId}`).emit('turn:started', event);
    },
    emitTurnDelta(userId: string, event: TurnDeltaEvent) {
      io.to(`user:${userId}`).emit('turn:delta', event);
    },
    emitTurnFinished(userId: string, event: TurnFinishedEvent) {
      io.to(`user:${userId}`).emit('turn:finished', event);
    },
    emitConversationChanged(userId: string, event: ConversationChangedEvent) {
      io.to(`user:${userId}`).emit('conversation:changed', event);
    },
  };
}

export function disconnectSessionSockets(io: KairoSocketServer, sessionId: string): void {
  io.in(`session:${sessionId}`).disconnectSockets(true);
}

function isPayloadWithinLimit(payload: unknown): boolean {
  try {
    return (
      Buffer.byteLength(JSON.stringify(payload ?? {}), 'utf8') <= LIMITS.SOCKET_PAYLOAD_MAX_BYTES
    );
  } catch {
    return false;
  }
}

export function registerChatHandlers(options: {
  io: KairoSocketServer;
  config: AppConfig;
  authService: AuthService;
  rateLimitService: RateLimitService;
  chatService: ChatService;
  logger: AppLogger;
}): void {
  const { io, config, authService, rateLimitService, chatService, logger } = options;
  const allowedOrigins = new Set(config.allowedOrigins);

  io.use(async (socket, next) => {
    try {
      const origin = socket.handshake.headers.origin;
      if (!origin || !allowedOrigins.has(origin)) {
        next(new Error('FORBIDDEN_ORIGIN'));
        return;
      }

      const rawTicket = (socket.handshake.auth as { ticket?: unknown } | undefined)?.ticket;
      if (typeof rawTicket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(rawTicket)) {
        next(new Error('INVALID_TICKET'));
        return;
      }

      const consumed = await rateLimitService.consumeSocketTicket(rawTicket);
      if (!consumed) {
        next(new Error('INVALID_TICKET'));
        return;
      }

      const principal = await authService.verifySession(consumed.userId, consumed.sessionId);
      socket.data.userId = principal.userId;
      socket.data.sessionId = principal.sessionId;
      socket.data.sessionExpiresAt = principal.sessionExpiresAt;
      next();
    } catch (err) {
      logger.warn({ errorType: typeof err }, 'Socket authentication rejected');
      next(new Error('UNAUTHENTICATED'));
    }
  });

  io.on(
    'connection',
    (
      socket: Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>,
    ) => {
      const { userId, sessionId, sessionExpiresAt } = socket.data;
      void socket.join(`user:${userId}`);
      void socket.join(`session:${sessionId}`);

      // Disconnect cleanly when session expires.
      const msUntilExpiry = Math.max(0, sessionExpiresAt.getTime() - Date.now());
      const maxTimeout = Math.min(msUntilExpiry, 2147483647);
      const expiryTimer = setTimeout(() => {
        socket.disconnect(true);
      }, maxTimeout);
      expiryTimer.unref();

      socket.on('disconnect', () => {
        clearTimeout(expiryTimer);
      });

      // Recheck idle sockets too. A revoked session must not keep receiving events.
      let checkingSession = false;
      const recheck = setInterval(async () => {
        if (checkingSession) return;
        checkingSession = true;
        try {
          await authService.verifySession(userId, sessionId);
        } catch {
          socket.disconnect(true);
        } finally {
          checkingSession = false;
        }
      }, 60000);
      recheck.unref();
      socket.once('disconnect', () => clearInterval(recheck));

      const ensureActiveSession = async () => {
        try {
          await authService.verifySession(userId, sessionId);
        } catch (error) {
          socket.disconnect(true);
          throw error;
        }
      };

      const replyError = (
        ack: (res: SocketAckResult<TurnDto>) => void,
        err: unknown,
        traceId: string,
      ) => {
        if (typeof ack !== 'function') return;
        const { body } = toPublicErrorBody(err, traceId);
        ack({ ok: false, error: body });
      };

      socket.on('chat:send', async (payload, ack) => {
        const traceId = crypto.randomUUID();
        try {
          await ensureActiveSession();
          if (!isPayloadWithinLimit(payload)) {
            throw new AppError({ code: 'PAYLOAD_TOO_LARGE', statusCode: 413 });
          }
          const parsed = socketSendCommandSchema.safeParse(payload);
          if (!parsed.success) {
            throw new AppError({
              code: 'VALIDATION_ERROR',
              statusCode: 422,
              fields: parsed.error.issues.map((i) => ({
                field: i.path.join('.') || 'payload',
                message: i.message,
              })),
            });
          }

          const result = await chatService.acceptChatTurn({
            userId,
            conversationId: parsed.data.conversationId,
            requestId: parsed.data.requestId,
            text: parsed.data.text,
            retryOf: parsed.data.retryOf,
          });

          if (typeof ack === 'function') {
            ack({ ok: true, data: result.turn });
          }
        } catch (err) {
          replyError(ack, err, traceId);
        }
      });

      socket.on('chat:stop', async (payload, ack) => {
        const traceId = crypto.randomUUID();
        try {
          if (!isPayloadWithinLimit(payload)) {
            throw new AppError({ code: 'PAYLOAD_TOO_LARGE', statusCode: 413 });
          }
          await ensureActiveSession();
          const parsed = socketStopCommandSchema.safeParse(payload);
          if (!parsed.success) {
            throw new AppError({
              code: 'VALIDATION_ERROR',
              statusCode: 422,
              fields: parsed.error.issues.map((i) => ({
                field: i.path.join('.') || 'payload',
                message: i.message,
              })),
            });
          }
          const turn = await chatService.stopGeneration({
            userId,
            conversationId: parsed.data.conversationId,
            turnId: parsed.data.turnId,
          });
          if (typeof ack === 'function') {
            ack({ ok: true, data: turn });
          }
        } catch (err) {
          replyError(ack, err, traceId);
        }
      });
    },
  );
}

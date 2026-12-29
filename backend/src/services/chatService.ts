import { Types } from 'mongoose';
import {
  deriveConversationTitle,
  isTerminalTurnStatus,
  type ConversationChangedEvent,
  type ErrorCode,
  type RatingValue,
  type TerminalTurnStatus,
  type TurnDeltaEvent,
  type TurnDto,
  type TurnFinishedEvent,
  type TurnListDto,
  type TurnStartedEvent,
} from '@kairo/shared';
import type { AppConfig } from '../config/env.js';
import type { AppLogger } from '../config/logger.js';
import { ConversationModel } from '../models/Conversation.js';
import { TurnModel, toTurnDto } from '../models/Turn.js';
import { AppError } from '../utils/AppError.js';
import { decodeCursor, encodeCursor } from '../utils/cursor.js';
import { getMongoDuplicateKeyErrorCode } from '../utils/redaction.js';
import type { AiProvider, AiTerminalOutcome } from './ai/aiProvider.js';
import { buildBoundedContext } from './ai/buildContext.js';
import type { ChatReservation, RateLimitService } from './rateLimitService.js';

export interface ChatEventBus {
  emitTurnStarted(userId: string, event: TurnStartedEvent): void;
  emitTurnDelta(userId: string, event: TurnDeltaEvent): void;
  emitTurnFinished(userId: string, event: TurnFinishedEvent): void;
  emitConversationChanged(userId: string, event: ConversationChangedEvent): void;
}

interface ActiveTurnHandle {
  turnId: string;
  conversationId: string;
  userId: string;
  controller: AbortController;
  deleted: boolean;
  promise: Promise<void>;
}

const SAVE_MAX_ATTEMPTS = 3;

export class ChatService {
  private readonly activeByTurnId = new Map<string, ActiveTurnHandle>();
  private readonly activeByConvId = new Map<string, ActiveTurnHandle>();

  constructor(
    private readonly config: AppConfig,
    private readonly aiProvider: AiProvider,
    private readonly rateLimitService: RateLimitService,
    private readonly logger: AppLogger,
    private readonly eventBus?: ChatEventBus,
  ) {}

  get activeTurnCount(): number {
    return this.activeByTurnId.size;
  }

  async waitForAllActive(): Promise<void> {
    const tasks = Array.from(this.activeByTurnId.values()).map((h) => h.promise);
    await Promise.allSettled(tasks);
  }

  async abortAllActive(): Promise<void> {
    const handles = Array.from(this.activeByTurnId.values());
    for (const handle of handles) {
      handle.controller.abort();
    }
    await Promise.allSettled(handles.map((h) => h.promise));
  }

  async abortActiveConversationTurn(conversationId: string): Promise<void> {
    const handle = this.activeByConvId.get(conversationId);
    if (!handle) return;
    handle.deleted = true;
    handle.controller.abort();
    await handle.promise.catch(() => undefined);
  }

  async listConversationTurns(input: {
    userId: string;
    conversationId: string;
    before?: string;
    limit: number;
  }): Promise<TurnListDto> {
    if (!Types.ObjectId.isValid(input.conversationId)) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    const convId = new Types.ObjectId(input.conversationId);
    const ownerId = new Types.ObjectId(input.userId);

    const conv = await ConversationModel.findOne({
      _id: convId,
      userId: ownerId,
      deletedAt: null,
    })
      .select('_id')
      .lean()
      .exec();

    if (!conv) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }

    const filter: Record<string, unknown> = {
      conversationId: convId,
      userId: ownerId,
    };

    if (input.before) {
      const cursor = decodeCursor(input.before);
      filter.$or = [
        { createdAt: { $lt: cursor.ts } },
        { createdAt: cursor.ts, _id: { $lt: cursor.id } },
      ];
    }

    // Query newest first for stable cursor pagination, then return chronological order.
    const docs = await TurnModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(input.limit + 1)
      .lean()
      .exec();

    const hasOlder = docs.length > input.limit;
    const pageNewestFirst = hasOlder ? docs.slice(0, input.limit) : docs;
    const oldest = pageNewestFirst[pageNewestFirst.length - 1];
    const nextCursor = hasOlder && oldest ? encodeCursor(oldest.createdAt, oldest._id) : null;
    const items = pageNewestFirst.reverse().map(toTurnDto);

    const activeTurn = await TurnModel.findOne({
      conversationId: convId,
      userId: ownerId,
      status: 'generating',
    })
      .select('_id')
      .lean()
      .exec();

    return {
      items,
      nextCursor,
      activeTurnId: activeTurn ? activeTurn._id.toHexString() : null,
    };
  }

  async getOwnedTurn(userId: string, conversationId: string, turnId: string): Promise<TurnDto> {
    if (!Types.ObjectId.isValid(conversationId) || !Types.ObjectId.isValid(turnId)) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    const convId = new Types.ObjectId(conversationId);
    const ownerId = new Types.ObjectId(userId);

    const conv = await ConversationModel.findOne({
      _id: convId,
      userId: ownerId,
      deletedAt: null,
    })
      .select('_id')
      .lean()
      .exec();
    if (!conv) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }

    const doc = await TurnModel.findOne({
      _id: new Types.ObjectId(turnId),
      conversationId: convId,
      userId: ownerId,
    })
      .lean()
      .exec();
    if (!doc) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    return toTurnDto(doc);
  }

  async acceptChatTurn(input: {
    userId: string;
    conversationId: string;
    requestId: string;
    text: string;
    retryOf?: string;
  }): Promise<{ turn: TurnDto; created: boolean }> {
    if (!Types.ObjectId.isValid(input.conversationId)) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    const ownerId = new Types.ObjectId(input.userId);
    const convId = new Types.ObjectId(input.conversationId);

    await this.rateLimitService.checkTransportLimit(input.userId);

    const conversation = await ConversationModel.findOne({
      _id: convId,
      userId: ownerId,
      deletedAt: null,
    })
      .lean()
      .exec();

    if (!conversation) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }

    // Check idempotent replay BEFORE charging generation budget.
    const existingByReq = await TurnModel.findOne({
      userId: ownerId,
      requestId: input.requestId,
    })
      .lean()
      .exec();

    if (existingByReq) {
      return this.resolveReplay(existingByReq, input);
    }

    let retryOfId: Types.ObjectId | null = null;
    if (input.retryOf) {
      if (!Types.ObjectId.isValid(input.retryOf)) {
        throw new AppError({
          code: 'BAD_REQUEST',
          statusCode: 400,
          message: 'Invalid retryOf ID.',
        });
      }
      const original = await TurnModel.findOne({
        _id: new Types.ObjectId(input.retryOf),
        conversationId: convId,
        userId: ownerId,
      })
        .select('_id')
        .lean()
        .exec();
      if (!original) {
        throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
      }
      retryOfId = original._id;
    }

    // Fast pre-check so we don't spend budget on an obviously busy conversation.
    const busyTurn = await TurnModel.findOne({
      conversationId: convId,
      status: 'generating',
    })
      .select('_id')
      .lean()
      .exec();
    if (busyTurn) {
      throw new AppError({ code: 'CHAT_BUSY', statusCode: 409 });
    }

    // Charge Redis generation budget only for fresh work.
    const reservation = await this.rateLimitService.reserveGenerationBudget(input.userId);

    const now = new Date();
    const deadlineAt = new Date(now.getTime() + this.config.aiDeadlineMs);

    let createdDoc;
    try {
      createdDoc = await TurnModel.create({
        userId: ownerId,
        conversationId: convId,
        requestId: input.requestId,
        userText: input.text,
        assistantText: '',
        status: 'generating',
        startedAt: now,
        deadlineAt,
        finishedAt: null,
        model: this.aiProvider.model,
        firstTokenMs: null,
        durationMs: null,
        safeErrorCode: null,
        retryAfterSeconds: null,
        rating: null,
        retryOf: retryOfId,
      });
    } catch (error) {
      await reservation.release();
      if (getMongoDuplicateKeyErrorCode(error)) {
        // Race could be either an identical requestId replay or another turn winning the active slot.
        const replay = await TurnModel.findOne({
          userId: ownerId,
          requestId: input.requestId,
        })
          .lean()
          .exec();
        if (replay) {
          return this.resolveReplay(replay, input);
        }
        throw new AppError({ code: 'CHAT_BUSY', statusCode: 409 });
      }
      throw error;
    }

    // Mark conversation active and derive initial title locally without an extra AI call.
    const updateConvSet: Record<string, unknown> = {
      hasAcceptedTurn: true,
      lastActivityAt: now,
    };
    let derivedTitle: string | undefined;
    if (!conversation.hasAcceptedTurn && !conversation.titleRenamed) {
      derivedTitle = deriveConversationTitle(input.text);
      updateConvSet.title = derivedTitle;
    }

    const updatedConv = await ConversationModel.findOneAndUpdate(
      { _id: convId, userId: ownerId, deletedAt: null },
      { $set: updateConvSet },
      { new: true },
    )
      .lean()
      .exec();

    if (!updatedConv) {
      // Conversation was deleted while we were reserving the turn.
      await reservation.release();
      await TurnModel.deleteOne({ _id: createdDoc._id }).exec();
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }

    const turnDto = toTurnDto(createdDoc);
    const controller = new AbortController();
    const handle: ActiveTurnHandle = {
      turnId: turnDto.id,
      conversationId: input.conversationId,
      userId: input.userId,
      controller,
      deleted: false,
      promise: Promise.resolve(),
    };

    // Register active handle BEFORE starting async work or returning acceptance.
    this.activeByTurnId.set(handle.turnId, handle);
    this.activeByConvId.set(handle.conversationId, handle);

    this.eventBus?.emitTurnStarted(input.userId, {
      conversationId: input.conversationId,
      turnId: turnDto.id,
      requestId: turnDto.requestId,
      turn: turnDto,
    });

    this.eventBus?.emitConversationChanged(input.userId, {
      conversationId: input.conversationId,
      changeType: conversation.hasAcceptedTurn ? 'activity' : 'created',
      title: updatedConv.title,
      lastActivityAt: updatedConv.lastActivityAt.toISOString(),
    });

    // Launch supervised generation task detached from the HTTP/socket ack lifecycle.
    handle.promise = this.runGeneration({
      handle,
      conversationMode: updatedConv.mode,
      turnId: createdDoc._id,
      convId,
      ownerId,
      requestId: input.requestId,
      userText: input.text,
      startedAt: now,
      reservation,
    }).catch((err) => {
      this.logger.error(
        {
          turnId: handle.turnId,
          err: err instanceof Error ? err.message : String(err),
        },
        'Unhandled error in supervised generation task',
      );
    });

    return { turn: turnDto, created: true };
  }

  private resolveReplay(
    existing: {
      _id: Types.ObjectId;
      conversationId: Types.ObjectId;
      requestId: string;
      userText: string;
      assistantText: string;
      status: TurnDto['status'];
      model: string;
      startedAt: Date;
      deadlineAt: Date;
      finishedAt: Date | null;
      firstTokenMs: number | null;
      durationMs: number | null;
      safeErrorCode: ErrorCode | null;
      retryAfterSeconds?: number | null;
      rating: RatingValue | null;
      retryOf: Types.ObjectId | null;
      createdAt: Date;
      updatedAt: Date;
    },
    input: { conversationId: string; text: string },
  ): { turn: TurnDto; created: boolean } {
    if (
      existing.conversationId.toHexString() !== input.conversationId ||
      existing.userText !== input.text
    ) {
      throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409 });
    }
    return { turn: toTurnDto(existing), created: false };
  }

  private async runGeneration(params: {
    handle: ActiveTurnHandle;
    conversationMode: 'casual' | 'professional' | 'creative';
    turnId: Types.ObjectId;
    convId: Types.ObjectId;
    ownerId: Types.ObjectId;
    requestId: string;
    userText: string;
    startedAt: Date;
    reservation: ChatReservation;
  }): Promise<void> {
    const { handle, turnId, convId, ownerId, requestId, userText, startedAt, reservation } = params;
    let firstTextTimer: NodeJS.Timeout | null = null;
    let deadlineTimer: NodeJS.Timeout | null = null;
    let timedOutReason: 'FIRST_TEXT_TIMEOUT' | 'PROVIDER_TIMEOUT' | null = null;

    let visibleText = '';
    let firstTokenMs: number | null = null;
    let seq = 0;

    try {
      // Re-check deletion before calling the provider.
      const stillAlive = await ConversationModel.exists({
        _id: convId,
        userId: ownerId,
        deletedAt: null,
      }).exec();

      if (!stillAlive || handle.deleted || handle.controller.signal.aborted) {
        if (!handle.deleted) {
          await this.settleTurn({
            turnId,
            convId,
            ownerId,
            requestId,
            startedAt,
            status: 'cancelled',
            assistantText: '',
            firstTokenMs: null,
            safeErrorCode: null,
            retryAfterSeconds: null,
          });
        }
        return;
      }

      // Retrieve up to 10 most recent COMPLETED turns for context.
      const completedDocs = await TurnModel.find({
        conversationId: convId,
        userId: ownerId,
        status: 'completed',
        _id: { $ne: turnId },
      })
        .sort({ createdAt: -1, _id: -1 })
        .limit(10)
        .select('userText assistantText')
        .lean()
        .exec();

      const context = buildBoundedContext({
        mode: params.conversationMode,
        completedTurnsNewestFirst: completedDocs.map((d) => ({
          userText: d.userText,
          assistantText: d.assistantText,
        })),
        currentPrompt: userText,
      });

      firstTextTimer = setTimeout(() => {
        if (firstTokenMs === null && !handle.controller.signal.aborted) {
          timedOutReason = 'FIRST_TEXT_TIMEOUT';
          handle.controller.abort();
        }
      }, this.config.aiFirstTextTimeoutMs);
      firstTextTimer.unref();

      deadlineTimer = setTimeout(() => {
        if (!handle.controller.signal.aborted) {
          timedOutReason = 'PROVIDER_TIMEOUT';
          handle.controller.abort();
        }
      }, this.config.aiDeadlineMs);
      deadlineTimer.unref();

      let terminalOutcome: AiTerminalOutcome = {
        kind: 'interrupted',
        errorCode: 'STREAM_INTERRUPTED',
      };

      const stream = this.aiProvider.streamReply(
        {
          mode: params.conversationMode,
          systemInstruction: context.systemInstruction,
          history: context.history,
          prompt: context.prompt,
          maxOutputTokens: this.config.aiMaxOutputTokens,
          model: this.aiProvider.model,
        },
        handle.controller.signal,
      );

      for await (const event of stream) {
        if (handle.deleted) {
          return;
        }
        if (handle.controller.signal.aborted) {
          terminalOutcome = timedOutReason
            ? { kind: 'interrupted', errorCode: timedOutReason }
            : { kind: 'cancelled' };
          break;
        }

        if (event.type === 'text') {
          if (event.text.length === 0) continue;
          if (firstTokenMs === null) {
            firstTokenMs = Math.max(0, Date.now() - startedAt.getTime());
            if (firstTextTimer) {
              clearTimeout(firstTextTimer);
              firstTextTimer = null;
            }
          }
          visibleText += event.text;
          seq += 1;
          this.eventBus?.emitTurnDelta(params.handle.userId, {
            conversationId: handle.conversationId,
            turnId: handle.turnId,
            requestId,
            seq,
            delta: event.text,
          });
        } else if (event.type === 'terminal') {
          terminalOutcome = event.outcome;
          break;
        }
      }

      if (handle.deleted) {
        return;
      }

      // Override with timeout reason if abort fired while awaiting next chunk.
      if (timedOutReason && terminalOutcome.kind === 'cancelled') {
        terminalOutcome = { kind: 'interrupted', errorCode: timedOutReason };
      }

      // Check once more if the conversation was deleted mid-stream.
      const convStillExists = await ConversationModel.exists({
        _id: convId,
        deletedAt: null,
      }).exec();
      if (!convStillExists) {
        return;
      }

      const settled = this.mapOutcomeToStatus(terminalOutcome, visibleText);
      await this.settleTurn({
        turnId,
        convId,
        ownerId,
        requestId,
        startedAt,
        status: settled.status,
        assistantText: settled.assistantText,
        firstTokenMs,
        safeErrorCode: settled.safeErrorCode,
        retryAfterSeconds: settled.retryAfterSeconds,
      });
    } catch (error) {
      if (!handle.deleted) {
        this.logger.warn(
          { turnId: handle.turnId, err: error instanceof Error ? error.message : String(error) },
          'Generation task failed unexpectedly',
        );
        await this.settleTurn({
          turnId,
          convId,
          ownerId,
          requestId,
          startedAt,
          status: timedOutReason ? 'interrupted' : 'failed',
          assistantText: visibleText,
          firstTokenMs,
          safeErrorCode: timedOutReason ?? 'PROVIDER_UNAVAILABLE',
          retryAfterSeconds: null,
        }).catch(() => undefined);
      }
    } finally {
      if (firstTextTimer) clearTimeout(firstTextTimer);
      if (deadlineTimer) clearTimeout(deadlineTimer);
      await reservation.release();
      if (this.activeByTurnId.get(handle.turnId) === handle) {
        this.activeByTurnId.delete(handle.turnId);
      }
      if (this.activeByConvId.get(handle.conversationId) === handle) {
        this.activeByConvId.delete(handle.conversationId);
      }
    }
  }

  private mapOutcomeToStatus(
    outcome: AiTerminalOutcome,
    visibleText: string,
  ): {
    status: TerminalTurnStatus;
    assistantText: string;
    safeErrorCode: ErrorCode | null;
    retryAfterSeconds: number | null;
  } {
    switch (outcome.kind) {
      case 'completed':
        if (visibleText.trim().length === 0) {
          return {
            status: 'failed',
            assistantText: '',
            safeErrorCode: 'EMPTY_RESPONSE',
            retryAfterSeconds: null,
          };
        }
        return {
          status: 'completed',
          assistantText: visibleText,
          safeErrorCode: null,
          retryAfterSeconds: null,
        };
      case 'cancelled':
        return {
          status: 'cancelled',
          assistantText: visibleText,
          safeErrorCode: null,
          retryAfterSeconds: null,
        };
      case 'blocked':
        // Discard content that should no longer be visible when blocked by safety filters.
        return {
          status: 'blocked',
          assistantText: '',
          safeErrorCode: 'SAFETY_BLOCKED',
          retryAfterSeconds: null,
        };
      case 'interrupted':
        return {
          status: 'interrupted',
          assistantText: visibleText,
          safeErrorCode: outcome.errorCode,
          retryAfterSeconds: null,
        };
      case 'failed':
        return {
          status: 'failed',
          assistantText: visibleText,
          safeErrorCode: outcome.errorCode,
          retryAfterSeconds: outcome.retryAfterSeconds ?? null,
        };
    }
  }

  private async settleTurn(params: {
    turnId: Types.ObjectId;
    convId: Types.ObjectId;
    ownerId: Types.ObjectId;
    requestId: string;
    startedAt: Date;
    status: TerminalTurnStatus;
    assistantText: string;
    firstTokenMs: number | null;
    safeErrorCode: ErrorCode | null;
    retryAfterSeconds: number | null;
  }): Promise<void> {
    const finishedAt = new Date();
    const durationMs = Math.max(0, finishedAt.getTime() - params.startedAt.getTime());

    let lastError: unknown;
    for (let attempt = 1; attempt <= SAVE_MAX_ATTEMPTS; attempt += 1) {
      try {
        const winner = await TurnModel.findOneAndUpdate(
          {
            _id: params.turnId,
            conversationId: params.convId,
            userId: params.ownerId,
            status: 'generating',
          },
          {
            $set: {
              status: params.status,
              assistantText: params.assistantText,
              finishedAt,
              durationMs,
              firstTokenMs: params.firstTokenMs,
              safeErrorCode: params.safeErrorCode,
              retryAfterSeconds: params.retryAfterSeconds,
            },
          },
          { new: true },
        )
          .lean()
          .exec();

        if (!winner) {
          // Another actor (e.g. stopGeneration or maintenanceWorker) already finalized this turn.
          return;
        }

        const turnDto = toTurnDto(winner);
        this.eventBus?.emitTurnFinished(params.ownerId.toHexString(), {
          conversationId: turnDto.conversationId,
          turnId: turnDto.id,
          requestId: turnDto.requestId,
          status: params.status,
          turn: turnDto,
        });
        return;
      } catch (err) {
        lastError = err;
        if (attempt < SAVE_MAX_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, attempt * 150));
        }
      }
    }

    this.logger.error(
      {
        turnId: params.turnId.toHexString(),
        err: lastError instanceof Error ? lastError.message : String(lastError),
      },
      'Failed to persist final turn after retries',
    );
    // Notify open clients so they know the reply was not confirmed saved.
    const fallbackDto: TurnDto = {
      id: params.turnId.toHexString(),
      conversationId: params.convId.toHexString(),
      requestId: params.requestId,
      userText: '',
      assistantText: params.assistantText,
      status: 'failed',
      model: this.aiProvider.model,
      startedAt: params.startedAt.toISOString(),
      deadlineAt: finishedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      firstTokenMs: params.firstTokenMs,
      durationMs,
      safeErrorCode: 'PERSISTENCE_FAILED',
      safeErrorMessage: 'The reply could not be saved. Refresh to check the latest saved message.',
      retryAfterSeconds: null,
      rating: null,
      retryOf: null,
      createdAt: params.startedAt.toISOString(),
      updatedAt: finishedAt.toISOString(),
    };
    this.eventBus?.emitTurnFinished(params.ownerId.toHexString(), {
      conversationId: fallbackDto.conversationId,
      turnId: fallbackDto.id,
      requestId: fallbackDto.requestId,
      status: 'failed',
      turn: fallbackDto,
    });
  }

  async stopGeneration(input: {
    userId: string;
    conversationId: string;
    turnId: string;
  }): Promise<TurnDto> {
    if (!Types.ObjectId.isValid(input.conversationId) || !Types.ObjectId.isValid(input.turnId)) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    const ownerId = new Types.ObjectId(input.userId);
    const convId = new Types.ObjectId(input.conversationId);
    const turnId = new Types.ObjectId(input.turnId);

    const conv = await ConversationModel.findOne({
      _id: convId,
      userId: ownerId,
      deletedAt: null,
    })
      .select('_id')
      .lean()
      .exec();
    if (!conv) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }

    const existing = await TurnModel.findOne({
      _id: turnId,
      conversationId: convId,
      userId: ownerId,
    })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }

    if (isTerminalTurnStatus(existing.status)) {
      return toTurnDto(existing);
    }

    const now = new Date();
    const cancelled = await TurnModel.findOneAndUpdate(
      { _id: turnId, conversationId: convId, userId: ownerId, status: 'generating' },
      {
        $set: {
          status: 'cancelled',
          finishedAt: now,
          durationMs: Math.max(0, now.getTime() - existing.startedAt.getTime()),
        },
      },
      { new: true },
    )
      .lean()
      .exec();

    const handle = this.activeByTurnId.get(input.turnId);
    if (handle) {
      handle.controller.abort();
    }

    if (cancelled) {
      const dto = toTurnDto(cancelled);
      this.eventBus?.emitTurnFinished(input.userId, {
        conversationId: dto.conversationId,
        turnId: dto.id,
        requestId: dto.requestId,
        status: 'cancelled',
        turn: dto,
      });
      return dto;
    }

    // Lost the race to natural completion; return the authoritative persisted state.
    const winner = await TurnModel.findOne({
      _id: turnId,
      conversationId: convId,
      userId: ownerId,
    })
      .lean()
      .exec();
    if (!winner) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    return toTurnDto(winner);
  }

  async rateTurn(input: {
    userId: string;
    conversationId: string;
    turnId: string;
    rating: RatingValue | null;
  }): Promise<TurnDto> {
    if (!Types.ObjectId.isValid(input.conversationId) || !Types.ObjectId.isValid(input.turnId)) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    const ownerId = new Types.ObjectId(input.userId);
    const convId = new Types.ObjectId(input.conversationId);
    const turnId = new Types.ObjectId(input.turnId);

    const conv = await ConversationModel.findOne({
      _id: convId,
      userId: ownerId,
      deletedAt: null,
    })
      .select('_id')
      .lean()
      .exec();
    if (!conv) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }

    const updated = await TurnModel.findOneAndUpdate(
      { _id: turnId, conversationId: convId, userId: ownerId, status: 'completed' },
      { $set: { rating: input.rating } },
      { new: true },
    )
      .lean()
      .exec();

    if (!updated) {
      const exists = await TurnModel.findOne({
        _id: turnId,
        conversationId: convId,
        userId: ownerId,
      })
        .select('status')
        .lean()
        .exec();
      if (!exists) {
        throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
      }
      throw new AppError({
        code: 'CONFLICT',
        statusCode: 409,
        message: 'Only completed replies can be rated.',
      });
    }

    return toTurnDto(updated);
  }
}

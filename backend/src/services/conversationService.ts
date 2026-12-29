import { Types } from 'mongoose';
import type {
  ChatMode,
  ConversationChangedEvent,
  ConversationDto,
  ConversationListDto,
} from '@kairo/shared';
import { ConversationModel, toConversationDto } from '../models/Conversation.js';
import { TurnModel } from '../models/Turn.js';
import { AppError } from '../utils/AppError.js';
import { decodeCursor, encodeCursor } from '../utils/cursor.js';
import { escapeRegex, getMongoDuplicateKeyErrorCode } from '../utils/redaction.js';

export interface ConversationEventEmitter {
  emitConversationChanged(userId: string, event: ConversationChangedEvent): void;
  abortActiveConversationTurn(conversationId: string): Promise<void>;
}

export class ConversationService {
  constructor(private readonly emitter?: ConversationEventEmitter) {}

  async createOrGetConversation(input: {
    userId: string;
    clientCreateId: string;
    mode: ChatMode;
    title?: string;
  }): Promise<{ conversation: ConversationDto; created: boolean }> {
    const ownerId = new Types.ObjectId(input.userId);
    const existing = await ConversationModel.findOne({
      userId: ownerId,
      clientCreateId: input.clientCreateId,
    })
      .lean()
      .exec();

    if (existing) {
      if (existing.deletedAt !== null) {
        throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
      }
      return { conversation: toConversationDto(existing), created: false };
    }

    const now = new Date();
    try {
      const createdDoc = await ConversationModel.create({
        userId: ownerId,
        clientCreateId: input.clientCreateId,
        title: input.title ?? 'New chat',
        titleRenamed: false,
        mode: input.mode,
        lastActivityAt: now,
        deletedAt: null,
        hasAcceptedTurn: false,
      });
      const dto = toConversationDto(createdDoc);
      return { conversation: dto, created: true };
    } catch (error) {
      if (getMongoDuplicateKeyErrorCode(error)) {
        const winner = await ConversationModel.findOne({
          userId: ownerId,
          clientCreateId: input.clientCreateId,
          deletedAt: null,
        })
          .lean()
          .exec();
        if (winner) {
          return { conversation: toConversationDto(winner), created: false };
        }
      }
      throw error;
    }
  }

  async listUserConversations(input: {
    userId: string;
    cursor?: string;
    limit: number;
    q?: string;
  }): Promise<ConversationListDto> {
    const filter: Record<string, unknown> = {
      userId: new Types.ObjectId(input.userId),
      deletedAt: null,
      hasAcceptedTurn: true,
    };

    const trimmedQuery = input.q?.trim();
    if (trimmedQuery && trimmedQuery.length > 0) {
      // Bounded literal match scoped strictly to the owner's conversations.
      filter.title = { $regex: escapeRegex(trimmedQuery), $options: 'i' };
    }

    if (input.cursor) {
      const decoded = decodeCursor(input.cursor);
      filter.$or = [
        { lastActivityAt: { $lt: decoded.ts } },
        { lastActivityAt: decoded.ts, _id: { $lt: decoded.id } },
      ];
    }

    const docs = await ConversationModel.find(filter)
      .sort({ lastActivityAt: -1, _id: -1 })
      .limit(input.limit + 1)
      .lean()
      .exec();

    const hasMore = docs.length > input.limit;
    const page = hasMore ? docs.slice(0, input.limit) : docs;
    const last = page[page.length - 1];
    const nextCursor = hasMore && last ? encodeCursor(last.lastActivityAt, last._id) : null;

    return {
      items: page.map(toConversationDto),
      nextCursor,
    };
  }

  async getOwnedConversation(userId: string, conversationId: string): Promise<ConversationDto> {
    if (!Types.ObjectId.isValid(conversationId)) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    const doc = await ConversationModel.findOne({
      _id: new Types.ObjectId(conversationId),
      userId: new Types.ObjectId(userId),
      deletedAt: null,
    })
      .lean()
      .exec();

    if (!doc) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    return toConversationDto(doc);
  }

  async renameConversation(
    userId: string,
    conversationId: string,
    title: string,
  ): Promise<ConversationDto> {
    if (!Types.ObjectId.isValid(conversationId)) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    const doc = await ConversationModel.findOneAndUpdate(
      {
        _id: new Types.ObjectId(conversationId),
        userId: new Types.ObjectId(userId),
        deletedAt: null,
      },
      { $set: { title: title.trim(), titleRenamed: true } },
      { new: true, runValidators: true },
    )
      .lean()
      .exec();

    if (!doc) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    this.emitter?.emitConversationChanged(userId, {
      conversationId,
      changeType: 'renamed',
      title: doc.title,
      lastActivityAt: doc.lastActivityAt.toISOString(),
    });
    return toConversationDto(doc);
  }

  async deleteConversation(userId: string, conversationId: string): Promise<void> {
    if (!Types.ObjectId.isValid(conversationId)) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    const convObjectId = new Types.ObjectId(conversationId);
    const ownerObjectId = new Types.ObjectId(userId);
    const now = new Date();

    const updated = await ConversationModel.findOneAndUpdate(
      { _id: convObjectId, userId: ownerObjectId, deletedAt: null },
      { $set: { deletedAt: now } },
      { new: true },
    )
      .lean()
      .exec();

    if (!updated) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }

    // Abort any running generation immediately and suppress late events.
    if (this.emitter) {
      await this.emitter.abortActiveConversationTurn(conversationId);
      this.emitter.emitConversationChanged(userId, {
        conversationId,
        changeType: 'deleted',
      });
    }

    // Remove turns immediately; maintenanceWorker finishes cleanup if interrupted.
    await TurnModel.deleteMany({ conversationId: convObjectId }).exec();
  }
}

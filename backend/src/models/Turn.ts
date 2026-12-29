import {
  ERROR_CODES,
  RATING_VALUES,
  TURN_STATUSES,
  getSafeErrorCopy,
  type ErrorCode,
  type RatingValue,
  type TurnDto,
  type TurnStatus,
} from '@kairo/shared';
import mongoose, { Schema, type Model, type Types } from 'mongoose';

export interface TurnDocument {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  conversationId: Types.ObjectId;
  requestId: string;
  userText: string;
  assistantText: string;
  status: TurnStatus;
  startedAt: Date;
  deadlineAt: Date;
  finishedAt: Date | null;
  model: string;
  firstTokenMs: number | null;
  durationMs: number | null;
  safeErrorCode: ErrorCode | null;
  retryAfterSeconds: number | null;
  rating: RatingValue | null;
  retryOf: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const turnSchema = new Schema<TurnDocument>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    conversationId: {
      type: Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
    },
    requestId: {
      type: String,
      required: true,
    },
    userText: {
      type: String,
      required: true,
    },
    assistantText: {
      type: String,
      default: '',
    },
    status: {
      type: String,
      enum: TURN_STATUSES,
      default: 'generating',
      required: true,
    },
    startedAt: {
      type: Date,
      required: true,
    },
    deadlineAt: {
      type: Date,
      required: true,
    },
    finishedAt: {
      type: Date,
      default: null,
    },
    model: {
      type: String,
      required: true,
      maxlength: 120,
    },
    firstTokenMs: {
      type: Number,
      default: null,
    },
    durationMs: {
      type: Number,
      default: null,
    },
    safeErrorCode: {
      type: String,
      enum: ERROR_CODES,
      default: null,
    },
    retryAfterSeconds: {
      type: Number,
      default: null,
    },
    rating: {
      type: String,
      enum: RATING_VALUES,
      default: null,
    },
    retryOf: {
      type: Schema.Types.ObjectId,
      ref: 'Turn',
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
    autoIndex: false,
  },
);

// Prevent duplicate turns from retries or double-clicks across REST and Socket.IO.
turnSchema.index({ userId: 1, requestId: 1 }, { unique: true, name: 'uq_turns_user_request_id' });
// Enforce at most one active generating turn per conversation at the database level.
turnSchema.index(
  { conversationId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'generating' },
    name: 'uq_turns_one_generating_per_conversation',
  },
);
// Cursor pagination for transcript history.
turnSchema.index({ conversationId: 1, createdAt: 1, _id: 1 }, { name: 'idx_turns_history' });
// Bounded recovery queries for stale generating turns.
turnSchema.index({ status: 1, deadlineAt: 1 }, { name: 'idx_turns_status_deadline' });
// Admin analytics range queries.
turnSchema.index({ createdAt: 1, userId: 1 }, { name: 'idx_turns_analytics_created' });

export function toTurnDto(doc: {
  _id: Types.ObjectId | string;
  conversationId: Types.ObjectId | string;
  requestId: string;
  userText: string;
  assistantText: string;
  status: TurnStatus;
  model: string;
  startedAt: Date;
  deadlineAt: Date;
  finishedAt: Date | null;
  firstTokenMs: number | null;
  durationMs: number | null;
  safeErrorCode: ErrorCode | null;
  retryAfterSeconds?: number | null;
  rating: RatingValue | null;
  retryOf: Types.ObjectId | string | null;
  createdAt: Date;
  updatedAt: Date;
}): TurnDto {
  const retryAfter = doc.retryAfterSeconds ?? null;
  return {
    id: typeof doc._id === 'string' ? doc._id : doc._id.toHexString(),
    conversationId:
      typeof doc.conversationId === 'string'
        ? doc.conversationId
        : doc.conversationId.toHexString(),
    requestId: doc.requestId,
    userText: doc.userText,
    assistantText: doc.assistantText,
    status: doc.status,
    model: doc.model,
    startedAt: doc.startedAt.toISOString(),
    deadlineAt: doc.deadlineAt.toISOString(),
    finishedAt: doc.finishedAt ? doc.finishedAt.toISOString() : null,
    firstTokenMs: doc.firstTokenMs,
    durationMs: doc.durationMs,
    safeErrorCode: doc.safeErrorCode,
    safeErrorMessage: doc.safeErrorCode ? getSafeErrorCopy(doc.safeErrorCode, retryAfter) : null,
    retryAfterSeconds: retryAfter,
    rating: doc.rating,
    retryOf: doc.retryOf
      ? typeof doc.retryOf === 'string'
        ? doc.retryOf
        : doc.retryOf.toHexString()
      : null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export const TurnModel: Model<TurnDocument> =
  (mongoose.models.Turn as Model<TurnDocument> | undefined) ??
  mongoose.model<TurnDocument>('Turn', turnSchema);

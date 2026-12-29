import { CHAT_MODES, LIMITS, type ChatMode, type ConversationDto } from '@kairo/shared';
import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';

export interface ConversationDocument extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  clientCreateId: string;
  title: string;
  titleRenamed: boolean;
  mode: ChatMode;
  lastActivityAt: Date;
  deletedAt: Date | null;
  hasAcceptedTurn: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const conversationSchema = new Schema<ConversationDocument>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    clientCreateId: {
      type: String,
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      minlength: LIMITS.TITLE_MIN,
      maxlength: LIMITS.TITLE_MAX,
    },
    titleRenamed: {
      type: Boolean,
      default: false,
      required: true,
    },
    mode: {
      type: String,
      enum: CHAT_MODES,
      required: true,
    },
    lastActivityAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    hasAcceptedTurn: {
      type: Boolean,
      default: false,
      required: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
    autoIndex: false,
  },
);

conversationSchema.index(
  { userId: 1, clientCreateId: 1 },
  { unique: true, name: 'uq_conversations_user_client_create_id' },
);
conversationSchema.index(
  { userId: 1, deletedAt: 1, lastActivityAt: -1, _id: -1 },
  { name: 'idx_conversations_owner_list' },
);
conversationSchema.index(
  { deletedAt: 1, hasAcceptedTurn: 1, createdAt: 1 },
  { name: 'idx_conversations_maintenance' },
);

export function toConversationDto(doc: {
  _id: Types.ObjectId | string;
  clientCreateId: string;
  title: string;
  mode: ChatMode;
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
}): ConversationDto {
  return {
    id: typeof doc._id === 'string' ? doc._id : doc._id.toHexString(),
    clientCreateId: doc.clientCreateId,
    title: doc.title,
    mode: doc.mode,
    lastActivityAt: doc.lastActivityAt.toISOString(),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export const ConversationModel: Model<ConversationDocument> =
  (mongoose.models.Conversation as Model<ConversationDocument> | undefined) ??
  mongoose.model<ConversationDocument>('Conversation', conversationSchema);

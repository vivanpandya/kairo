import crypto from 'node:crypto';
import mongoose, { Schema, type Model, type Types } from 'mongoose';

export interface SessionDocument {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  credentialVersion: number;
  publicHandle: string;
  mfaVerifiedAt: Date | null;
  restrictedRecovery: boolean;
  lastActiveAt: Date;
  recentAuthAt: Date;
  userAgentLabel: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

const sessionSchema = new Schema<SessionDocument>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    credentialVersion: {
      type: Number,
      required: true,
      default: 1,
    },
    publicHandle: {
      type: String,
      required: true,
      default: () => crypto.randomUUID(),
    },
    mfaVerifiedAt: {
      type: Date,
      default: null,
    },
    restrictedRecovery: {
      type: Boolean,
      default: false,
      required: true,
    },
    lastActiveAt: {
      type: Date,
      default: () => new Date(),
      required: true,
    },
    recentAuthAt: {
      type: Date,
      default: () => new Date(),
      required: true,
    },
    userAgentLabel: {
      type: String,
      default: 'Web browser',
      maxlength: 64,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    createdAt: {
      type: Date,
      default: () => new Date(),
      required: true,
    },
  },
  {
    versionKey: false,
    autoIndex: false,
  },
);

sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'ttl_sessions_expires_at' });
sessionSchema.index({ userId: 1 }, { name: 'idx_sessions_user_id' });
sessionSchema.index({ publicHandle: 1 }, { unique: true, name: 'uq_sessions_public_handle' });

export const SessionModel: Model<SessionDocument> =
  (mongoose.models.Session as Model<SessionDocument> | undefined) ??
  mongoose.model<SessionDocument>('Session', sessionSchema);

import {
  APP_NAME,
  CHAT_MODES,
  LIMITS,
  THEMES,
  USER_ROLES,
  type ChatMode,
  type PasskeyDto,
  type PublicUserDto,
  type ThemePreference,
  type UserRole,
} from '@kairo/shared';
import mongoose, { Schema, type Model, type Types } from 'mongoose';

export interface UserPreferencesSubdoc {
  theme: ThemePreference;
  assistantName: string;
  defaultMode: ChatMode;
  reduceMotion: boolean;
}

export interface TokenGrantSubdoc {
  tokenDigest: string;
  expiresAt: Date;
  sentAt: Date;
  credentialVersion?: number;
}

export interface PasskeySubdoc {
  handle: string;
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string[];
  deviceType: string;
  backedUp: boolean;
  label: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface RecoveryCodeSubdoc {
  handle: string;
  digest: string;
  usedAt: Date | null;
  createdAt: Date;
}

export interface UserDocument {
  _id: Types.ObjectId;
  displayName: string;
  normalizedEmail: string;
  passwordHash: string | null;
  emailVerifiedAt: Date | null;
  credentialVersion: number;
  role: UserRole;
  preferences: UserPreferencesSubdoc;
  verificationGrant: TokenGrantSubdoc | null;
  passwordResetGrant: TokenGrantSubdoc | null;
  passkeys: PasskeySubdoc[];
  recoveryCodes: RecoveryCodeSubdoc[];
  mfaRecoveryRequired: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const preferencesSchema = new Schema<UserPreferencesSubdoc>(
  {
    theme: {
      type: String,
      enum: THEMES,
      default: 'dark',
      required: true,
    },
    assistantName: {
      type: String,
      default: APP_NAME,
      required: true,
      maxlength: LIMITS.ASSISTANT_NAME_MAX,
    },
    defaultMode: {
      type: String,
      enum: CHAT_MODES,
      default: 'professional',
      required: true,
    },
    reduceMotion: {
      type: Boolean,
      default: false,
      required: true,
    },
  },
  { _id: false },
);

const tokenGrantSchema = new Schema<TokenGrantSubdoc>(
  {
    tokenDigest: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    sentAt: { type: Date, required: true },
    credentialVersion: { type: Number },
  },
  { _id: false },
);

const passkeySchema = new Schema<PasskeySubdoc>(
  {
    handle: { type: String, required: true },
    credentialId: { type: String, required: true },
    publicKey: { type: String, required: true },
    counter: { type: Number, required: true, default: 0 },
    transports: { type: [String], default: [] },
    deviceType: { type: String, required: true, default: 'singleDevice' },
    backedUp: { type: Boolean, required: true, default: false },
    label: { type: String, required: true, maxlength: 64 },
    createdAt: { type: Date, required: true, default: () => new Date() },
    lastUsedAt: { type: Date, default: null },
  },
  { _id: false },
);

const recoveryCodeSchema = new Schema<RecoveryCodeSubdoc>(
  {
    handle: { type: String, required: true },
    digest: { type: String, required: true },
    usedAt: { type: Date, default: null },
    createdAt: { type: Date, required: true, default: () => new Date() },
  },
  { _id: false },
);

const userSchema = new Schema<UserDocument>(
  {
    displayName: {
      type: String,
      required: true,
      trim: true,
      minlength: LIMITS.DISPLAY_NAME_MIN,
      maxlength: LIMITS.DISPLAY_NAME_MAX,
    },
    normalizedEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: LIMITS.EMAIL_MAX,
    },
    passwordHash: {
      type: String,
      default: null,
      select: false,
    },
    emailVerifiedAt: {
      type: Date,
      default: null,
    },
    credentialVersion: {
      type: Number,
      default: 1,
      required: true,
    },
    role: {
      type: String,
      enum: USER_ROLES,
      default: 'user',
      required: true,
    },
    preferences: {
      type: preferencesSchema,
      default: () => ({
        theme: 'dark',
        assistantName: APP_NAME,
        defaultMode: 'professional',
        reduceMotion: false,
      }),
      required: true,
    },
    verificationGrant: {
      type: tokenGrantSchema,
      default: null,
      select: false,
    },
    passwordResetGrant: {
      type: tokenGrantSchema,
      default: null,
      select: false,
    },
    passkeys: {
      type: [passkeySchema],
      default: [],
      select: false,
    },
    recoveryCodes: {
      type: [recoveryCodeSchema],
      default: [],
      select: false,
    },
    mfaRecoveryRequired: {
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

userSchema.index({ normalizedEmail: 1 }, { unique: true, name: 'uq_users_normalized_email' });
userSchema.index(
  { 'passkeys.credentialId': 1 },
  { sparse: true, name: 'idx_users_passkey_credential_id' },
);

export function toPublicUserDto(user: {
  _id: Types.ObjectId | string;
  displayName: string;
  normalizedEmail: string;
  role: UserRole;
  emailVerifiedAt?: Date | null;
  passkeys?: PasskeySubdoc[];
  mfaEnabled?: boolean;
  mfaRecoveryRequired?: boolean;
  preferences: UserPreferencesSubdoc;
  createdAt: Date;
}): PublicUserDto {
  const mfaEnabled =
    typeof user.mfaEnabled === 'boolean'
      ? user.mfaEnabled
      : Array.isArray(user.passkeys) && user.passkeys.length > 0;
  return {
    id: typeof user._id === 'string' ? user._id : user._id.toHexString(),
    displayName: user.displayName,
    email: user.normalizedEmail,
    role: user.role,
    emailVerified: Boolean(user.emailVerifiedAt),
    mfaEnabled,
    mfaRecoveryRequired: Boolean(user.mfaRecoveryRequired),
    preferences: {
      theme: user.preferences.theme,
      assistantName: user.preferences.assistantName,
      defaultMode: user.preferences.defaultMode,
      reduceMotion: user.preferences.reduceMotion,
    },
    createdAt: user.createdAt.toISOString(),
  };
}

export function toPasskeyDto(pk: PasskeySubdoc): PasskeyDto {
  return {
    handle: pk.handle,
    label: pk.label,
    deviceType: pk.deviceType,
    backedUp: pk.backedUp,
    createdAt: pk.createdAt.toISOString(),
    lastUsedAt: pk.lastUsedAt ? pk.lastUsedAt.toISOString() : null,
  };
}

export const UserModel: Model<UserDocument> =
  (mongoose.models.User as Model<UserDocument> | undefined) ??
  mongoose.model<UserDocument>('User', userSchema);

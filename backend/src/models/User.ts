import {
  APP_NAME,
  CHAT_MODES,
  LIMITS,
  THEMES,
  USER_ROLES,
  type ChatMode,
  type PublicUserDto,
  type ThemePreference,
  type UserRole,
} from '@kairo/shared';
import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';

export interface UserPreferencesSubdoc {
  theme: ThemePreference;
  assistantName: string;
  defaultMode: ChatMode;
  reduceMotion: boolean;
}

export interface UserDocument extends Document {
  _id: Types.ObjectId;
  displayName: string;
  normalizedEmail: string;
  passwordHash: string;
  role: UserRole;
  preferences: UserPreferencesSubdoc;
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
      required: true,
      select: false,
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
  },
  {
    timestamps: true,
    versionKey: false,
    autoIndex: false,
  },
);

userSchema.index({ normalizedEmail: 1 }, { unique: true, name: 'uq_users_normalized_email' });

export function toPublicUserDto(user: {
  _id: Types.ObjectId | string;
  displayName: string;
  normalizedEmail: string;
  role: UserRole;
  preferences: UserPreferencesSubdoc;
  createdAt: Date;
}): PublicUserDto {
  return {
    id: typeof user._id === 'string' ? user._id : user._id.toHexString(),
    displayName: user.displayName,
    email: user.normalizedEmail,
    role: user.role,
    preferences: {
      theme: user.preferences.theme,
      assistantName: user.preferences.assistantName,
      defaultMode: user.preferences.defaultMode,
      reduceMotion: user.preferences.reduceMotion,
    },
    createdAt: user.createdAt.toISOString(),
  };
}

export const UserModel: Model<UserDocument> =
  (mongoose.models.User as Model<UserDocument> | undefined) ??
  mongoose.model<UserDocument>('User', userSchema);

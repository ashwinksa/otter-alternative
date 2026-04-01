import mongoose, { Schema, Document } from 'mongoose';
import type { User } from '@google-meet-assistant/types';

export interface UserDocument extends Omit<User, '_id'>, Document {}

const userSchema = new Schema<UserDocument>(
  {
    email: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    avatar: { type: String },
    googleAccessToken: { type: String, required: true },
    googleRefreshToken: { type: String, required: true },
  },
  { timestamps: true }
);

export const UserModel = mongoose.models.User || mongoose.model<UserDocument>('User', userSchema);

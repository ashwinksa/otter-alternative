import mongoose, { Schema, Document } from 'mongoose';
import type { Settings } from '@google-meet-assistant/types';

export interface SettingsDocument extends Omit<Settings, '_id'>, Document {}

const settingsSchema = new Schema<SettingsDocument>(
  {
    userId: { type: String, required: true, unique: true },
    botMode: { type: String, enum: ['puppeteer', 'recall'], default: 'puppeteer' },
    botName: { type: String, default: 'Meeting Assistant' },
    openRouterApiKey: { type: String },
    openRouterModel: { type: String, default: 'anthropic/claude-sonnet-4' },
    recallApiKey: { type: String },
    whisperApiKey: { type: String },
    slackWebhookUrl: { type: String },
    sendgridApiKey: { type: String },
    notifySlack: { type: Boolean, default: false },
    notifyEmail: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export const SettingsModel =
  mongoose.models.Settings || mongoose.model<SettingsDocument>('Settings', settingsSchema);

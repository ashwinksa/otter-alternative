import mongoose, { Schema, Document } from 'mongoose';
import type { Meeting } from '@google-meet-assistant/types';

export interface MeetingDocument extends Omit<Meeting, '_id'>, Document {}

const participantSchema = new Schema(
  {
    name: { type: String, required: true },
    email: { type: String },
    speakerId: { type: String },
  },
  { _id: false }
);

const transcriptChunkSchema = new Schema(
  {
    text: { type: String, required: true },
    speaker: { type: String, required: true },
    speakerId: { type: String },
    startTime: { type: Number, required: true },
    endTime: { type: Number, required: true },
    confidence: { type: Number, required: true },
  },
  { _id: false }
);

const actionItemSchema = new Schema(
  {
    description: { type: String, required: true },
    assignee: { type: String },
    deadline: { type: String },
    priority: { type: String, enum: ['high', 'medium', 'low'], default: 'medium' },
    completed: { type: Boolean, default: false },
  },
  { _id: false }
);

const meetingSchema = new Schema<MeetingDocument>(
  {
    title: { type: String, required: true },
    date: { type: Date, required: true },
    duration: { type: Number },
    meetUrl: { type: String, required: true },
    calendarEventId: { type: String, required: true },
    participants: [participantSchema],
    transcriptChunks: [transcriptChunkSchema],
    fullTranscript: { type: String },
    summary: { type: String },
    agenda: [{ type: String }],
    actionItems: [actionItemSchema],
    keyDecisions: [{ type: String }],
    followUps: [{ type: String }],
    status: {
      type: String,
      enum: ['scheduled', 'joining', 'recording', 'processing', 'completed', 'failed'],
      default: 'scheduled',
    },
    botProvider: { type: String, enum: ['puppeteer', 'recall'], required: true },
    userId: { type: String, required: true, index: true },
  },
  { timestamps: true }
);

meetingSchema.index({ fullTranscript: 'text', summary: 'text', title: 'text' });

export const MeetingModel =
  mongoose.models.Meeting || mongoose.model<MeetingDocument>('Meeting', meetingSchema);

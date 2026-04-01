export interface User {
  _id: string;
  email: string;
  name: string;
  avatar?: string;
  googleAccessToken: string;
  googleRefreshToken: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface Participant {
  name: string;
  email?: string;
  speakerId?: string;
}

export interface TranscriptChunk {
  text: string;
  speaker: string;
  speakerId?: string;
  startTime: number;
  endTime: number;
  confidence: number;
}

export interface ActionItem {
  description: string;
  assignee?: string;
  deadline?: string;
  priority: 'high' | 'medium' | 'low';
  completed: boolean;
}

export interface MeetingStatus {
  type: 'scheduled' | 'joining' | 'recording' | 'processing' | 'completed' | 'failed';
}

export interface Meeting {
  _id: string;
  title: string;
  date: Date;
  duration?: number;
  meetUrl: string;
  calendarEventId: string;
  participants: Participant[];
  transcriptChunks: TranscriptChunk[];
  fullTranscript?: string;
  summary?: string;
  agenda?: string[];
  actionItems: ActionItem[];
  keyDecisions?: string[];
  followUps?: string[];
  status: MeetingStatus['type'];
  botProvider: 'puppeteer' | 'recall';
  userId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface Settings {
  _id: string;
  userId: string;
  botMode: 'puppeteer' | 'recall';
  botName: string;
  openRouterApiKey?: string;
  openRouterModel: string;
  recallApiKey?: string;
  whisperApiKey?: string;
  slackWebhookUrl?: string;
  sendgridApiKey?: string;
  notifySlack: boolean;
  notifyEmail: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface AudioChunk {
  data: Buffer;
  startTime: number;
  endTime: number;
  format: 'wav' | 'webm';
}

export interface BotProvider {
  joinMeeting(meetUrl: string, botName: string): Promise<void>;
  onAudioChunk(callback: (chunk: AudioChunk) => void): void;
  leaveMeeting(): Promise<void>;
  getParticipants(): Promise<Participant[]>;
}

export interface MeetingJobData {
  meetingId: string;
  meetUrl: string;
  botName: string;
  botProvider: 'puppeteer' | 'recall';
  userId: string;
}

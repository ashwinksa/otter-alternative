# Google Meet Assistant — Design Spec

## Overview

A self-hosted Google Meet assistant (similar to Otter.ai) that integrates with Google Calendar, automatically joins meetings via a bot, captures audio for transcription, and uses AI to generate summaries, action items, and agendas.

## Architecture

### Monorepo Structure (Turborepo)

```
google-meet-assistant/
├── apps/
│   ├── web/                  # Next.js 14 (App Router) + shadcn/ui + Tailwind
│   └── bot-service/          # Standalone Node.js bot worker
├── packages/
│   ├── db/                   # Mongoose models, shared DB access
│   ├── types/                # Shared TypeScript types
│   └── bot-core/             # BotProvider interface + implementations
├── turbo.json
└── package.json
```

### Two Deployable Services

1. **`apps/web`** — Next.js 14 web app handling:
   - Admin panel and dashboard UI
   - Google OAuth 2.0 authentication
   - Google Calendar webhook listener (API routes)
   - Meeting history, search, and detail views
   - Enqueues "join meeting" jobs to BullMQ

2. **`apps/bot-service`** — Standalone Node.js service handling:
   - BullMQ worker consuming meeting jobs from Redis
   - Bot joining via Puppeteer or Recall.ai (configurable)
   - Audio capture and chunked transcription via Whisper
   - Post-call AI processing via OpenRouter
   - Notification dispatch (Slack + Email)

### Infrastructure Dependencies

- **MongoDB** — Primary data store
- **Redis** — BullMQ job queue between web app and bot service

## Data Flow

1. Google Calendar API webhook notifies `apps/web` of upcoming meetings
2. Web app creates a meeting record in MongoDB + enqueues a "join meeting" job to BullMQ
3. Bot service picks up the job, uses the configured provider (Puppeteer or Recall.ai) to join
4. Audio captured in 30-second chunks, streamed to Whisper API for near-real-time transcription with speaker diarization
5. Transcript chunks saved incrementally to MongoDB
6. When meeting ends, full transcript sent to OpenRouter LLM for: summary, action items, agenda, key decisions, follow-ups
7. Summary + action items sent via Slack webhook and/or SendGrid email
8. User views everything in the dashboard

## Bot Service — Dual Mode Design

### BotProvider Interface (Strategy Pattern)

```typescript
interface BotProvider {
  joinMeeting(meetUrl: string, botName: string): Promise<void>
  onAudioChunk(callback: (chunk: AudioChunk) => void): void
  leaveMeeting(): Promise<void>
  getParticipants(): Promise<Participant[]>
}
```

### Puppeteer Provider

- Launches headless Chrome, navigates to Meet URL
- Dismisses join prompts, enters as a named bot (e.g., "Meeting Assistant")
- Captures audio via WebRTC `MediaRecorder` API
- Captures participant list from DOM
- Uses resilient selectors + health-check mechanism for Google UI changes

### Recall.ai Provider

- Calls Recall.ai REST API to create a bot and join the meeting
- Polls for status updates, receives audio via their webhook/API
- Costs ~$0.50/hour
- Handles participant detection through their API

### Audio Pipeline

- Both providers emit `AudioChunk` events (30-second WAV segments)
- Chunks sent to OpenAI Whisper API with `response_format: verbose_json` for word-level timestamps
- Speaker diarization: start with Whisper's built-in capabilities; if quality is insufficient, add pyannote as a secondary diarization pass
- Results stored incrementally in MongoDB

### Meeting Worker (BullMQ)

- Consumes jobs from `meeting-join` queue
- Instantiates correct provider based on admin settings
- Manages lifecycle: join → record → transcribe → AI process → notify → cleanup
- Handles retries, timeouts, graceful shutdown

## AI Processing (OpenRouter)

### Post-Meeting Extraction

Full transcript sent to configured LLM with structured prompts to extract:

1. **Meeting Summary** — 3-5 paragraph overview
2. **Agenda** — Reconstructed topic list with approximate timestamps
3. **Action Items** — Description, assignee (matched from participants), deadline, priority
4. **Key Decisions** — Important decisions made
5. **Follow-ups** — Unanswered questions, deferred items

### OpenRouter Integration

- Admin panel model selection (Claude, GPT-4, Llama, Mistral, etc.)
- API key stored encrypted in MongoDB
- Configurable system prompts per extraction type

## Web App

### Tech Stack

- Next.js 14 (App Router)
- shadcn/ui + Tailwind CSS
- Google OAuth 2.0 for auth

### Pages

| Route | Purpose |
|-------|---------|
| `/` | Dashboard — upcoming meetings, recent transcripts, stats |
| `/meetings` | Meeting history — searchable with filters |
| `/meetings/[id]` | Meeting detail — transcript, summary, action items, player |
| `/settings` | Admin — bot mode, API keys, model, notifications |
| `/calendar` | Calendar view with meeting status |

### Admin Panel Settings

- Bot Mode: Puppeteer vs Recall.ai toggle
- AI Model: OpenRouter model dropdown
- API Keys: OpenRouter, Recall.ai, Google OAuth
- Notifications: Slack webhook URL, SendGrid key, enable/disable
- Bot Name: Customizable display name

### Dashboard Widgets

- Upcoming meetings (next 24h) with join status
- Recent meeting summaries
- Pending action items across meetings
- Bot health status indicator

## MongoDB Collections

### `users`
- Google OAuth profile (email, name, avatar)
- Preferences
- Encrypted API keys

### `meetings`
- Title, date, duration, Google Meet URL
- Participants (name, email, speaker ID)
- Transcript chunks (text, speaker, timestamp)
- Full transcript (assembled)
- AI outputs: summary, agenda, action items, key decisions, follow-ups
- Status: `scheduled` | `joining` | `recording` | `processing` | `completed` | `failed`
- Recording metadata

### `settings`
- Bot mode (`puppeteer` | `recall`)
- OpenRouter model ID
- OpenRouter API key (encrypted)
- Recall.ai API key (encrypted)
- Notification preferences (Slack URL, SendGrid key, toggles)
- Bot display name

## Search & History

- MongoDB text index on transcript + summary + action items
- Filter by: date range, participants, keywords, meeting title
- Paginated results with highlighted matches

## Notifications

### Slack
- Webhook integration
- Formatted message: summary + action items
- Configurable channel or DM

### Email (SendGrid)
- HTML email: summary, action items table, link to dashboard
- Sent to meeting participants

### Configuration
- Per-user: Slack, email, both, or none

## Verification Plan

1. **Calendar Integration**: Connect Google account, verify upcoming meetings appear on dashboard
2. **Bot Join**: Trigger a test meeting, verify bot joins via Puppeteer and Recall.ai modes
3. **Transcription**: Verify audio chunks produce transcript text in near-real-time
4. **AI Processing**: Verify summary, action items, and agenda are generated after meeting ends
5. **Search**: Create multiple meetings, verify text search and filters work
6. **Notifications**: Verify Slack message and email are sent with correct content
7. **Admin Panel**: Toggle settings, verify bot mode switch works correctly

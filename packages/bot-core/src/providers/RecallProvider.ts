import type { BotProvider, AudioChunk, Participant } from '@google-meet-assistant/types';

interface RecallBotStatus {
  id: string;
  status_changes: Array<{
    code: string;
    created_at: string;
    sub_code?: string;
    message?: string;
  }>;
  meeting_participants: Array<{
    id: number;
    name: string;
    identifier?: string;
  }>;
}

interface RecallTranscriptSegment {
  participant: {
    id: number;
    name: string | null;
  };
  language_code: string;
  words: Array<{
    text: string;
    start_timestamp: { absolute: string | null; relative: number };
    end_timestamp: { absolute: string | null; relative: number };
  }>;
}

function getSegmentRelativeStart(segment: RecallTranscriptSegment): number {
  return segment.words[0]?.start_timestamp.relative ?? Number.MAX_SAFE_INTEGER;
}

interface RecallTranscriptArtifact {
  id: string;
  status: { code: 'processing' | 'done' | 'failed' | 'deleted' };
  data: {
    download_url: string | null;
  };
}

interface RecallBotDetail {
  id: string;
  status_changes: RecallBotStatus['status_changes'];
  meeting_participants: RecallBotStatus['meeting_participants'];
  transcript?: { id: string } | null;
  recordings?: Array<{ id: string; transcript?: { id: string } | null }>;
}

interface RecallRecording {
  id: string;
  bot: { id: string };
  status: { code: string };
  transcript?: { id: string } | null;
}

type BotState =
  | 'ready'
  | 'joining'
  | 'in_waiting_room'
  | 'in_call'
  | 'recording'
  | 'done'
  | 'fatal'
  | 'analysis_done';

const STATUS_POLL_INTERVAL_MS = 5_000;
const TRANSCRIPT_POLL_INTERVAL_MS = 30_000;
const MAX_JOIN_WAIT_MS = 5 * 60 * 1000; // 5 minutes to get into a call
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2_000;

export class RecallProvider implements BotProvider {
  private audioCallback: ((chunk: AudioChunk) => void) | null = null;
  private apiKey: string;
  private baseUrl: string;
  private botId: string | null = null;
  private statusPollTimer: ReturnType<typeof setInterval> | null = null;
  private currentState: BotState = 'ready';
  private abortController: AbortController | null = null;
  private lastTranscriptIndex = 0;

  constructor(apiKey: string, baseUrl = 'https://ap-northeast-1.recall.ai/api/v1/') {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  }

  // ─── HTTP helpers ──────────────────────────────────────────────

  private async request<T>(
    path: string,
    options: RequestInit = {},
    retries = MAX_RETRIES
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Token ${this.apiKey}`,
      'Content-Type': 'application/json',
      ...((options.headers as Record<string, string>) ?? {}),
    };

    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const response = await fetch(url, {
          ...options,
          headers,
          signal: this.abortController?.signal,
        });

        if (response.status === 429) {
          // Rate-limited — back off and retry
          const retryAfter = parseInt(response.headers.get('Retry-After') ?? '5', 10);
          console.warn(`[Recall] Rate-limited, retrying after ${retryAfter}s (attempt ${attempt}/${retries})`);
          await this.sleep(retryAfter * 1000);
          continue;
        }

        if (!response.ok) {
          const body = await response.text().catch(() => '');
          throw new Error(`Recall API ${response.status}: ${body}`);
        }

        // Some endpoints (leave_call) return 204 with no body
        if (response.status === 204) {
          return undefined as unknown as T;
        }

        return (await response.json()) as T;
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        if (attempt === retries) throw err;
        console.warn(`[Recall] Request failed (attempt ${attempt}/${retries}), retrying...`, (err as Error).message);
        await this.sleep(RETRY_DELAY_MS * attempt);
      }
    }

    // Should never reach here, but satisfies TypeScript
    throw new Error('[Recall] Exhausted retries');
  }

  // ─── Public BotProvider interface ──────────────────────────────

  async joinMeeting(meetUrl: string, botName: string): Promise<void> {
    console.log(`[Recall] Joining ${meetUrl} as ${botName}`);

    this.abortController = new AbortController();

    // 1. Create the bot
    const bot = await this.request<{ id: string }>('bot/', {
      method: 'POST',
      body: JSON.stringify({
        meeting_url: meetUrl,
        bot_name: botName,
      }),
    });

    this.botId = bot.id;
    console.log(`[Recall] Bot created: ${this.botId}`);

    // 2. Wait until the bot is actually in the call (or fails)
    await this.waitForCallJoin();

    // 3. Wait for meeting to end, then request async transcription
    await this.waitForMeetingEnd();
    await this.requestAndWaitForTranscript();
  }

  onAudioChunk(callback: (chunk: AudioChunk) => void): void {
    this.audioCallback = callback;
  }

  async leaveMeeting(): Promise<void> {
    console.log('[Recall] Leaving meeting');
    this.stopPolling();

    if (this.botId) {
      try {
        await this.request(`bot/${this.botId}/leave_call/`, { method: 'POST' });
        console.log('[Recall] Bot leave_call requested');
      } catch (err) {
        console.warn('[Recall] Error requesting leave_call:', (err as Error).message);
      }
    }

    this.cleanup();
  }

  async getParticipants(): Promise<Participant[]> {
    if (!this.botId) return [];

    try {
      const status = await this.request<RecallBotStatus>(`bot/${this.botId}/`);
      return (status.meeting_participants ?? []).map((p) => ({
        name: p.name,
        email: p.identifier,
        speakerId: String(p.id),
      }));
    } catch (err) {
      console.error('[Recall] Failed to get participants:', (err as Error).message);
      return [];
    }
  }

  // ─── Status polling ────────────────────────────────────────────

  private async waitForCallJoin(): Promise<void> {
    const deadline = Date.now() + MAX_JOIN_WAIT_MS;

    return new Promise<void>((resolve, reject) => {
      const poll = async () => {
        if (Date.now() > deadline) {
          this.stopPolling();
          reject(new Error('[Recall] Timed out waiting for bot to join the call'));
          return;
        }

        try {
          const state = await this.fetchBotState();
          console.log(`[Recall] Bot state: ${state}`);

          if (state === 'in_call' || state === 'recording') {
            this.currentState = state;
            if (this.statusPollTimer) clearInterval(this.statusPollTimer);
            this.statusPollTimer = null;
            resolve();
            return;
          }

          if (state === 'done' || state === 'fatal') {
            this.currentState = state;
            if (this.statusPollTimer) clearInterval(this.statusPollTimer);
            this.statusPollTimer = null;
            reject(new Error(`[Recall] Bot reached terminal state before joining: ${state}`));
            return;
          }

          this.currentState = state;
        } catch (err) {
          console.warn('[Recall] Status poll error:', (err as Error).message);
        }
      };

      // First poll immediately, then on interval
      poll();
      this.statusPollTimer = setInterval(poll, STATUS_POLL_INTERVAL_MS);
    });
  }

  private async fetchBotState(): Promise<BotState> {
    if (!this.botId) return 'ready';

    const status = await this.request<RecallBotStatus>(`bot/${this.botId}/`);
    const changes = status.status_changes ?? [];
    if (changes.length === 0) return 'ready';

    // The last status change is the current state
    const latest = changes[changes.length - 1];
    return this.mapStatusCode(latest.code);
  }

  private mapStatusCode(code: string): BotState {
    const map: Record<string, BotState> = {
      ready: 'ready',
      joining_call: 'joining',
      in_waiting_room: 'in_waiting_room',
      in_call_not_recording: 'in_call',
      in_call_recording: 'recording',
      call_ended: 'done',
      done: 'done',
      fatal: 'fatal',
      analysis_done: 'analysis_done',
    };
    return map[code] ?? 'ready';
  }

  // ─── Meeting end detection ──────────────────────────────────────

  private async waitForMeetingEnd(): Promise<void> {
    console.log('[Recall] Waiting for meeting to end...');

    return new Promise<void>((resolve) => {
      const poll = async () => {
        try {
          if (!this.botId) {
            console.log('[Recall] Bot ID is null, resolving...');
            if (this.statusPollTimer) clearInterval(this.statusPollTimer);
            resolve();
            return;
          }

          const status = await this.request<RecallBotStatus>(`bot/${this.botId}/`);
          const changes = status.status_changes ?? [];
          const latestCode = changes.length > 0 ? changes[changes.length - 1].code : 'unknown';
          const state = this.mapStatusCode(latestCode);

          console.log(`[Recall] Poll state: ${latestCode} -> ${state}`);

          if (state === 'done' || state === 'fatal' || state === 'analysis_done') {
            console.log(`[Recall] Meeting ended (state: ${state})`);
            if (this.statusPollTimer) {
              clearInterval(this.statusPollTimer);
              this.statusPollTimer = null;
            }
            resolve();
            return;
          }
        } catch (err) {
          console.warn('[Recall] End-poll error:', (err as Error).message);
        }
      };

      this.statusPollTimer = setInterval(poll, STATUS_POLL_INTERVAL_MS);
    });
  }

  // ─── Async transcription ───────────────────────────────────────

  private async requestAndWaitForTranscript(): Promise<void> {
    if (!this.botId) return;

    // 1. Get bot details to find recording ID
    const bot = await this.request<RecallBotDetail>(`bot/${this.botId}/`);
    const recordingId = bot.recordings?.[0]?.id;

    if (!recordingId) {
      console.warn('[Recall] No recording found on bot — skipping transcription');
      return;
    }

    console.log(`[Recall] Recording ID: ${recordingId}. Requesting async transcription...`);

    // 2. Request async transcription
    const transcript = await this.request<{ id: string }>(`recording/${recordingId}/create_transcript/`, {
      method: 'POST',
      body: JSON.stringify({
        provider: {
          recallai_async: {
            language_code: 'en',
          },
        },
        diarization: {
          use_separate_streams_when_available: true,
        },
      }),
    });

    const transcriptId = transcript.id;
    console.log(`[Recall] Transcript requested: ${transcriptId}. Polling for completion...`);

    // 3. Poll until transcript is done (up to 5 minutes)
    const deadline = Date.now() + 5 * 60 * 1000;
    const POLL_INTERVAL = 10_000;

    while (Date.now() < deadline) {
      await this.sleep(POLL_INTERVAL);

      const artifact = await this.request<RecallTranscriptArtifact>(`transcript/${transcriptId}/`);
      console.log(`[Recall] Transcript status: ${artifact.status.code}`);

      if (artifact.status.code === 'failed') {
        console.error('[Recall] Transcript processing failed');
        return;
      }

      if (artifact.status.code === 'done' && artifact.data.download_url) {
        console.log('[Recall] Transcript ready. Downloading...');

        const response = await fetch(artifact.data.download_url);
        if (!response.ok) {
          console.error('[Recall] Failed to download transcript');
          return;
        }

        const segments = (await response.json()) as RecallTranscriptSegment[];
        const orderedSegments = [...segments].sort(
          (a, b) => getSegmentRelativeStart(a) - getSegmentRelativeStart(b)
        );
        console.log(`[Recall] Downloaded ${segments.length} transcript segments`);

        for (const segment of orderedSegments) {
          this.emitTranscriptAsAudioChunk(segment);
        }
        return;
      }
    }

    console.error('[Recall] Timed out waiting for transcript');
  }

  /**
   * Converts a Recall transcript segment into an AudioChunk-compatible event.
   * The `data` buffer carries the UTF-8 transcript text so downstream consumers
   * (e.g. the meetingWorker) can process it uniformly through the onAudioChunk
   * callback without needing a separate transcript callback.
   */
  private emitTranscriptAsAudioChunk(segment: RecallTranscriptSegment): void {
    if (!this.audioCallback || !segment.words.length) return;

    const fullText = segment.words.map((w) => w.text).join(' ');
    const startTime = segment.words[0].start_timestamp.relative;
    const endTime = segment.words[segment.words.length - 1].end_timestamp.relative;

    const chunk: AudioChunk = {
      data: Buffer.from(
        JSON.stringify({
          text: fullText,
          speaker: segment.participant.name || 'Unknown',
          speakerId: String(segment.participant.id),
          startTime,
          endTime,
          confidence: 1.0,
        }),
        'utf-8'
      ),
      startTime,
      endTime,
      format: 'wav',
    };

    this.audioCallback(chunk);
  }

  // ─── Utilities ─────────────────────────────────────────────────

  private stopPolling(): void {
    if (this.statusPollTimer) {
      clearInterval(this.statusPollTimer);
      this.statusPollTimer = null;
    }
  }

  private cleanup(): void {
    this.abortController?.abort();
    this.abortController = null;
    this.botId = null;
    this.lastTranscriptIndex = 0;
    this.currentState = 'ready';
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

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
  speaker: string;
  speaker_id: number;
  words: Array<{
    text: string;
    start_timestamp: number;
    end_timestamp: number;
    confidence: number;
  }>;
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
  private transcriptPollTimer: ReturnType<typeof setInterval> | null = null;
  private lastTranscriptIndex = 0;
  private currentState: BotState = 'ready';
  private abortController: AbortController | null = null;

  constructor(apiKey: string, baseUrl = 'https://api.recall.ai/api/v1/') {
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
        transcription_options: {
          provider: 'default',
        },
      }),
    });

    this.botId = bot.id;
    console.log(`[Recall] Bot created: ${this.botId}`);

    // 2. Wait until the bot is actually in the call (or fails)
    await this.waitForCallJoin();

    // 3. Start background polling for transcripts
    this.startTranscriptPolling();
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

  // ─── Transcript polling ────────────────────────────────────────

  private startTranscriptPolling(): void {
    const poll = async () => {
      try {
        await this.fetchNewTranscriptSegments();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        console.warn('[Recall] Transcript poll error:', (err as Error).message);
      }

      // Also check if the meeting ended
      try {
        const state = await this.fetchBotState();
        if (state === 'done' || state === 'fatal' || state === 'analysis_done') {
          console.log(`[Recall] Bot reached terminal state: ${state}. Doing final transcript fetch.`);
          // One last fetch to grab remaining segments
          await this.fetchNewTranscriptSegments();
          this.stopPolling();
          this.cleanup();
        }
      } catch {
        // ignore
      }
    };

    // First poll soon after joining
    setTimeout(poll, 5_000);
    this.transcriptPollTimer = setInterval(poll, TRANSCRIPT_POLL_INTERVAL_MS);
  }

  private async fetchNewTranscriptSegments(): Promise<void> {
    if (!this.botId) return;

    const segments = await this.request<RecallTranscriptSegment[]>(
      `bot/${this.botId}/transcript/`
    );

    if (!segments || segments.length <= this.lastTranscriptIndex) return;

    const newSegments = segments.slice(this.lastTranscriptIndex);
    this.lastTranscriptIndex = segments.length;

    for (const segment of newSegments) {
      this.emitTranscriptAsAudioChunk(segment);
    }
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
    const startTime = segment.words[0].start_timestamp;
    const endTime = segment.words[segment.words.length - 1].end_timestamp;

    const chunk: AudioChunk = {
      data: Buffer.from(
        JSON.stringify({
          text: fullText,
          speaker: segment.speaker,
          speakerId: String(segment.speaker_id),
          startTime,
          endTime,
          confidence: segment.words.reduce((sum, w) => sum + w.confidence, 0) / segment.words.length,
        }),
        'utf-8'
      ),
      startTime,
      endTime,
      format: 'wav', // signal that this is transcript data wrapped in AudioChunk
    };

    this.audioCallback(chunk);
  }

  // ─── Utilities ─────────────────────────────────────────────────

  private stopPolling(): void {
    if (this.statusPollTimer) {
      clearInterval(this.statusPollTimer);
      this.statusPollTimer = null;
    }
    if (this.transcriptPollTimer) {
      clearInterval(this.transcriptPollTimer);
      this.transcriptPollTimer = null;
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

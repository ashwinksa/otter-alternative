import puppeteer, { type Browser, type Page } from 'puppeteer';
import type { BotProvider, AudioChunk, Participant } from '@google-meet-assistant/types';

/** How often (ms) the in-page MediaRecorder flushes a chunk. */
const AUDIO_SEGMENT_MS = 30_000;

/** Maximum time (ms) to wait for admission into the meeting. */
const JOIN_TIMEOUT_MS = 5 * 60_000;

/** Interval (ms) between meeting-end detection polls. */
const END_POLL_MS = 5_000;

/**
 * Puppeteer-based bot that joins a Google Meet as a guest,
 * captures audio via the browser's MediaRecorder API, and
 * exposes participant information from the DOM.
 */
export class PuppeteerProvider implements BotProvider {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private audioCallback: ((chunk: AudioChunk) => void) | null = null;
  private endPollTimer: ReturnType<typeof setInterval> | null = null;
  private meetingActive = false;
  private chunkIndex = 0;

  /* ------------------------------------------------------------------ */
  /*  Public API                                                         */
  /* ------------------------------------------------------------------ */

  onAudioChunk(callback: (chunk: AudioChunk) => void): void {
    this.audioCallback = callback;
  }

  async joinMeeting(meetUrl: string, botName: string): Promise<void> {
    console.log(`[Puppeteer] Launching browser for ${meetUrl}`);

    this.browser = await puppeteer.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        // Required for WebRTC audio capture in headless mode
        '--use-fake-ui-for-media-stream',       // auto-grant mic/cam
        '--use-fake-device-for-media-stream',    // provide fake devices
        '--autoplay-policy=no-user-gesture-required',
        '--disable-features=PreloadMediaEngagementData,MediaEngagementBypassAutoplayPolicies',
        '--enable-usermedia-screen-capturing',
        '--allow-running-insecure-content',
        '--disable-web-security',
      ],
    });

    this.page = await this.browser.newPage();

    // Expose a bridge so the in-page script can send audio data back to Node
    await this.page.exposeFunction(
      '__onAudioChunkBridge',
      (base64: string, startTime: number, endTime: number) => {
        this.handleAudioChunk(base64, startTime, endTime);
      },
    );

    // Expose a bridge for meeting-end detection from the page
    await this.page.exposeFunction('__onMeetingEnded', () => {
      this.handleMeetingEnded();
    });

    // Set a realistic viewport and user-agent so Meet doesn't block us
    await this.page.setViewport({ width: 1280, height: 720 });
    await this.page.setUserAgent(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    );

    // ---- Navigate to the meeting ----
    console.log(`[Puppeteer] Navigating to ${meetUrl}`);
    await this.page.goto(meetUrl, { waitUntil: 'networkidle2', timeout: 60_000 });

    // ---- Pre-join screen handling ----
    await this.handlePreJoinScreen(botName);

    // ---- Wait until we are actually inside the meeting ----
    await this.waitForMeetingRoom();

    this.meetingActive = true;
    console.log('[Puppeteer] Successfully joined the meeting');

    // ---- Start audio capture ----
    await this.startAudioCapture();

    // ---- Poll for meeting end ----
    this.startEndDetection();
  }

  async leaveMeeting(): Promise<void> {
    console.log('[Puppeteer] Leaving meeting');
    this.meetingActive = false;

    if (this.endPollTimer) {
      clearInterval(this.endPollTimer);
      this.endPollTimer = null;
    }

    // Try clicking the leave/hang-up button gracefully
    if (this.page && !this.page.isClosed()) {
      try {
        await this.page.evaluate(() => {
          // Stop the MediaRecorder if it's still running
          if ((window as any).__mediaRecorder?.state === 'recording') {
            (window as any).__mediaRecorder.stop();
          }
        });

        // Click the hang-up / leave button
        const leaveBtn = await this.page.$(
          '[data-tooltip="Leave call"], [aria-label="Leave call"], [data-tooltip="Leave meeting"]',
        );
        if (leaveBtn) {
          await leaveBtn.click();
          // Brief pause to let Meet process the leave
          await new Promise((r) => setTimeout(r, 2000));
        }
      } catch {
        // Page may already be closed — that's fine
      }
    }

    await this.cleanup();
  }

  async getParticipants(): Promise<Participant[]> {
    if (!this.page || this.page.isClosed()) return [];

    try {
      const participants = await this.page.evaluate(() => {
        const results: { name: string }[] = [];

        // Strategy 1: participant list panel (when open)
        const listItems = document.querySelectorAll(
          '[data-participant-id] [data-self-name], [data-participant-id] [data-caller-name]',
        );
        if (listItems.length > 0) {
          listItems.forEach((el) => {
            const name = el.textContent?.trim();
            if (name) results.push({ name });
          });
          return results;
        }

        // Strategy 2: participant chips shown at the top of the meeting
        const chips = document.querySelectorAll(
          '[data-requested-participant-id], [data-participant-id]',
        );
        chips.forEach((chip) => {
          const nameEl =
            chip.querySelector('[data-self-name]') ||
            chip.querySelector('[aria-label]');
          const name =
            nameEl?.getAttribute('data-self-name') ||
            nameEl?.getAttribute('aria-label') ||
            nameEl?.textContent?.trim();
          if (name) results.push({ name });
        });
        if (results.length > 0) return results;

        // Strategy 3: scrape visible video tiles for display names
        const tiles = document.querySelectorAll(
          '[data-resolution-cap] [data-self-name], .NnTWjc',
        );
        tiles.forEach((tile) => {
          const name = tile.textContent?.trim();
          if (name) results.push({ name });
        });

        return results;
      });

      // Deduplicate by name
      const seen = new Set<string>();
      return participants.filter((p) => {
        if (seen.has(p.name)) return false;
        seen.add(p.name);
        return true;
      });
    } catch {
      return [];
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Pre-join & navigation helpers                                      */
  /* ------------------------------------------------------------------ */

  private async handlePreJoinScreen(botName: string): Promise<void> {
    if (!this.page) throw new Error('Page not initialised');

    // Dismiss any "Turn off camera / microphone" dialogs that appear
    await this.dismissMediaPrompts();

    // Wait for the pre-join screen to be ready (name input or join button)
    console.log('[Puppeteer] Handling pre-join screen');

    // Try to enter the bot name in the "Your name" input field
    await this.enterBotName(botName);

    // Turn off camera and microphone on the pre-join screen
    await this.turnOffCameraAndMic();

    // Click "Ask to join" or "Join now"
    await this.clickJoinButton();
  }

  /**
   * Dismiss cookie consent or other overlay dialogs.
   */
  private async dismissMediaPrompts(): Promise<void> {
    if (!this.page) return;

    try {
      // Dismiss "Got it" or cookie consent buttons
      const gotItBtn = await this.page.$(
        'button[aria-label="Got it"], button[aria-label="Dismiss"]',
      );
      if (gotItBtn) {
        await gotItBtn.click();
        await new Promise((r) => setTimeout(r, 500));
      }
    } catch {
      // Non-critical
    }
  }

  /**
   * Enter the bot display name on the pre-join screen.
   */
  private async enterBotName(botName: string): Promise<void> {
    if (!this.page) return;

    try {
      // Wait for the name input — Google Meet uses an <input> with
      // aria-label "Your name" for guest users
      const nameInput = await this.page.waitForSelector(
        'input[aria-label="Your name"], input[placeholder="Your name"], input[data-placeholder="Your name"]',
        { timeout: 15_000 },
      );

      if (nameInput) {
        // Clear any existing value and type the bot name
        await nameInput.click({ clickCount: 3 });
        await nameInput.type(botName, { delay: 50 });
        console.log(`[Puppeteer] Entered bot name: ${botName}`);
      }
    } catch {
      // If no name input is found the user might be signed in; continue
      console.log('[Puppeteer] No name input found — may already have a display name');
    }
  }

  /**
   * Attempt to toggle off camera and microphone on the pre-join screen.
   */
  private async turnOffCameraAndMic(): Promise<void> {
    if (!this.page) return;

    const selectors = [
      '[data-is-muted="false"][aria-label*="microphone" i]',
      '[data-is-muted="false"][aria-label*="camera" i]',
      '[aria-label="Turn off microphone"]',
      '[aria-label="Turn off camera"]',
    ];

    for (const sel of selectors) {
      try {
        const btn = await this.page.$(sel);
        if (btn) {
          await btn.click();
          await new Promise((r) => setTimeout(r, 300));
        }
      } catch {
        // Non-critical
      }
    }
  }

  /**
   * Click the "Ask to join" or "Join now" button.
   */
  private async clickJoinButton(): Promise<void> {
    if (!this.page) return;

    console.log('[Puppeteer] Looking for join button');

    // The join button text varies: "Ask to join", "Join now", "Join"
    const joinBtnSelector = [
      'button[data-idom-class*="join"]',
      'button[jsname="Qx7uuf"]', // common jsname for the join button
      // Fallback: match by visible text via XPath
    ].join(', ');

    // First try CSS selectors
    let joinBtn = await this.page.$(joinBtnSelector);

    if (!joinBtn) {
      // Fallback: use XPath to find a button whose text contains join keywords
      const xpaths = [
        '//button[contains(., "Ask to join")]',
        '//button[contains(., "Join now")]',
        '//button[contains(., "Join")]',
        '//span[contains(., "Ask to join")]/ancestor::button',
        '//span[contains(., "Join now")]/ancestor::button',
      ];

      for (const xpath of xpaths) {
        try {
          await this.page.waitForSelector(`::-p-xpath(${xpath})`, { timeout: 5_000 });
          joinBtn = await this.page.$(`::-p-xpath(${xpath})`);
          if (joinBtn) break;
        } catch {
          // Try next
        }
      }
    }

    if (joinBtn) {
      await joinBtn.click();
      console.log('[Puppeteer] Clicked join button');
    } else {
      console.warn('[Puppeteer] Could not find a join button — attempting to continue');
    }
  }

  /**
   * Wait until the meeting room UI is visible, meaning we've been admitted.
   * This may take a while if the host has admission control enabled.
   */
  private async waitForMeetingRoom(): Promise<void> {
    if (!this.page) throw new Error('Page not initialised');

    console.log('[Puppeteer] Waiting to be admitted to the meeting...');

    // Indicators that we are inside the meeting:
    // - The leave-call button appears
    // - The main meeting container is visible
    const meetingIndicators = [
      '[data-tooltip="Leave call"]',
      '[aria-label="Leave call"]',
      '[data-call-active="true"]',
      '[data-meeting-active="true"]',
      // The bottom toolbar with call controls
      '[jscontroller][data-tooltip="More options"]',
    ].join(', ');

    try {
      await this.page.waitForSelector(meetingIndicators, { timeout: JOIN_TIMEOUT_MS });
    } catch {
      // As a last-resort heuristic, check if the URL changed to include a meeting token
      // or if there's any video element playing (indicates we're in the call)
      const hasVideo = await this.page.evaluate(() => {
        const videos = document.querySelectorAll('video');
        return Array.from(videos).some((v) => !v.paused);
      });

      if (!hasVideo) {
        throw new Error(
          'Timed out waiting to join the meeting. The bot may not have been admitted.',
        );
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Audio capture                                                      */
  /* ------------------------------------------------------------------ */

  /**
   * Inject a script into the page that captures all audio output
   * using the Web Audio API + MediaRecorder, and sends chunks
   * back to Node via the exposed bridge function.
   */
  private async startAudioCapture(): Promise<void> {
    if (!this.page) return;

    console.log('[Puppeteer] Starting audio capture');

    await this.page.evaluate((segmentMs: number) => {
      (async () => {
        try {
          // Grab the default audio output via getDisplayMedia or
          // by tapping into all <audio>/<video> elements on the page.
          const audioCtx = new AudioContext();
          const destination = audioCtx.createMediaStreamDestination();

          // Connect every existing and future <video>/<audio> element
          const connectedElements = new WeakSet<HTMLMediaElement>();

          function connectMediaElements() {
            document.querySelectorAll<HTMLMediaElement>('video, audio').forEach((el) => {
              if (connectedElements.has(el)) return;
              try {
                const source = audioCtx.createMediaElementSource(el);
                source.connect(destination);
                source.connect(audioCtx.destination); // keep audible
                connectedElements.add(el);
              } catch {
                // Element may already have a source in another context
              }
            });
          }

          connectMediaElements();

          // Observe DOM for newly added media elements
          const observer = new MutationObserver(() => connectMediaElements());
          observer.observe(document.body, { childList: true, subtree: true });

          // Set up MediaRecorder on the captured stream
          const stream = destination.stream;
          const recorder = new MediaRecorder(stream, {
            mimeType: 'audio/webm;codecs=opus',
          });
          (window as any).__mediaRecorder = recorder;
          (window as any).__audioCtx = audioCtx;
          (window as any).__mutationObserver = observer;

          let chunkStart = Date.now();

          recorder.ondataavailable = async (event: BlobEvent) => {
            if (event.data.size === 0) return;

            const chunkEnd = Date.now();
            const buffer = await event.data.arrayBuffer();
            const bytes = new Uint8Array(buffer);

            // Convert to base64 so we can send it through the bridge
            let binary = '';
            for (let i = 0; i < bytes.length; i++) {
              binary += String.fromCharCode(bytes[i]);
            }
            const base64 = btoa(binary);

            // Send to Node.js
            (window as any).__onAudioChunkBridge(base64, chunkStart, chunkEnd);
            chunkStart = Date.now();
          };

          recorder.start(segmentMs);
          console.log('[PuppeteerAudio] MediaRecorder started');
        } catch (err) {
          console.error('[PuppeteerAudio] Failed to start audio capture', err);
        }
      })();
    }, AUDIO_SEGMENT_MS);
  }

  /**
   * Called from the in-page bridge when a chunk is ready.
   */
  private handleAudioChunk(base64: string, startTime: number, endTime: number): void {
    if (!this.audioCallback) return;

    const data = Buffer.from(base64, 'base64');
    const chunk: AudioChunk = {
      data,
      startTime,
      endTime,
      format: 'webm',
    };

    this.chunkIndex++;
    console.log(
      `[Puppeteer] Audio chunk #${this.chunkIndex} received (${(data.length / 1024).toFixed(1)} KB)`,
    );

    this.audioCallback(chunk);
  }

  /* ------------------------------------------------------------------ */
  /*  Meeting-end detection                                              */
  /* ------------------------------------------------------------------ */

  private startEndDetection(): void {
    this.endPollTimer = setInterval(async () => {
      if (!this.meetingActive) return;

      try {
        const ended = await this.checkMeetingEnded();
        if (ended) {
          this.handleMeetingEnded();
        }
      } catch {
        // Page might have been closed externally
        this.handleMeetingEnded();
      }
    }, END_POLL_MS);
  }

  /**
   * Detect whether the meeting has ended by checking for:
   * - "You've been removed" overlay
   * - "The meeting has ended" / "Return to home screen" text
   * - No other participants left
   * - Navigation away from the meeting URL
   */
  private async checkMeetingEnded(): Promise<boolean> {
    if (!this.page || this.page.isClosed()) return true;

    return this.page.evaluate(() => {
      const body = document.body.innerText || '';

      // Kicked out or meeting ended by host
      if (
        body.includes('You were removed from the meeting') ||
        body.includes('been removed') ||
        body.includes('The meeting has ended') ||
        body.includes('Return to home screen') ||
        body.includes('You left the meeting') ||
        body.includes('The video call ended')
      ) {
        return true;
      }

      // Check if the leave button is still present (indicates we're still in the call)
      const leaveBtn = document.querySelector(
        '[data-tooltip="Leave call"], [aria-label="Leave call"]',
      );
      if (!leaveBtn) {
        // No leave button and we're not on the pre-join screen — meeting likely ended
        const joinBtn = document.querySelector(
          'button[jsname="Qx7uuf"], [aria-label="Join"], [aria-label="Ask to join"]',
        );
        if (!joinBtn) return true;
      }

      return false;
    });
  }

  private handleMeetingEnded(): void {
    if (!this.meetingActive) return;

    console.log('[Puppeteer] Meeting has ended');
    this.meetingActive = false;

    // Stop polling
    if (this.endPollTimer) {
      clearInterval(this.endPollTimer);
      this.endPollTimer = null;
    }

    // Final flush: stop the recorder so the last chunk fires
    if (this.page && !this.page.isClosed()) {
      this.page
        .evaluate(() => {
          if ((window as any).__mediaRecorder?.state === 'recording') {
            (window as any).__mediaRecorder.stop();
          }
          (window as any).__mutationObserver?.disconnect();
          (window as any).__audioCtx?.close();
        })
        .catch(() => {
          // Ignore — page may already be gone
        });
    }

    // Clean up after a short delay to allow the final chunk to arrive
    setTimeout(() => this.cleanup(), 3000);
  }

  /* ------------------------------------------------------------------ */
  /*  Cleanup                                                            */
  /* ------------------------------------------------------------------ */

  private async cleanup(): Promise<void> {
    if (this.endPollTimer) {
      clearInterval(this.endPollTimer);
      this.endPollTimer = null;
    }

    if (this.page && !this.page.isClosed()) {
      try {
        await this.page.close();
      } catch {
        // Ignore
      }
      this.page = null;
    }

    if (this.browser) {
      try {
        await this.browser.close();
      } catch {
        // Ignore
      }
      this.browser = null;
    }

    console.log('[Puppeteer] Browser cleaned up');
  }
}

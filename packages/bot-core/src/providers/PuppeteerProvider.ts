import puppeteer, { type Browser, type Frame, type Page } from 'puppeteer';
import { existsSync } from 'node:fs';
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

    const launchConfig = this.getLaunchConfig();
    if (launchConfig.executablePath) {
      console.log(`[Puppeteer] Using browser binary: ${launchConfig.executablePath}`);
    } else if (launchConfig.channel) {
      console.log(`[Puppeteer] Using browser channel: ${launchConfig.channel}`);
    } else {
      console.log('[Puppeteer] Using bundled Puppeteer browser');
    }

    const headlessMode = process.env.PUPPETEER_HEADLESS === 'false' ? false : 'new';
    console.log(`[Puppeteer] Headless mode: ${headlessMode}`);

    // Use a persistent Chrome profile so the bot can use an existing Google session.
    // Set CHROME_USER_DATA_DIR to a profile directory that is signed into Google.
    // To create one: launch Chrome with --user-data-dir=/path/to/profile, sign in, then close.
    const userDataDir = process.env.CHROME_USER_DATA_DIR?.trim();
    if (userDataDir) {
      console.log(`[Puppeteer] Using Chrome profile: ${userDataDir}`);
    } else {
      console.warn(
        '[Puppeteer] No CHROME_USER_DATA_DIR set — bot will join as anonymous guest. ' +
        'Google Meet may block anonymous users. Set CHROME_USER_DATA_DIR to a Chrome profile ' +
        'directory with a signed-in Google account.',
      );
    }

    this.browser = await puppeteer.launch({
      headless: headlessMode,
      executablePath: launchConfig.executablePath,
      channel: launchConfig.channel,
      userDataDir: userDataDir || undefined,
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

  /**
   * Resolve the browser launch target in this order:
   * 1) Explicit env vars (PUPPETEER_EXECUTABLE_PATH / CHROME_PATH)
   * 2) Standard local Chrome install locations
   * 3) Chrome channel auto-discovery by Puppeteer
   * 4) Bundled browser cache managed by Puppeteer
   */
  private getLaunchConfig(): { executablePath?: string; channel?: 'chrome' } {
    const explicitPath =
      process.env.PUPPETEER_EXECUTABLE_PATH?.trim() ||
      process.env.CHROME_PATH?.trim();
    if (explicitPath && existsSync(explicitPath)) {
      return { executablePath: explicitPath };
    }

    const localChromeCandidates = [
      // macOS
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      // Linux
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium-browser',
      '/usr/bin/chromium',
    ];

    const detectedPath = localChromeCandidates.find((candidate) => existsSync(candidate));
    if (detectedPath) {
      return { executablePath: detectedPath };
    }

    return { channel: 'chrome' };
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
    const frames = this.getAllFrames();

    // Strategy 1: guarded ElementHandle click for known selectors.
    const candidates = [
      'button[jsname="Qx7uuf"]',
      'button[data-idom-class*="join"]',
      '[role="button"][aria-label*="join" i]',
      '[role="button"][data-tooltip*="join" i]',
      '::-p-xpath(//button[contains(., "Ask to join")])',
      '::-p-xpath(//button[contains(., "Join now")])',
      '::-p-xpath(//button[contains(., "Join")])',
      '::-p-xpath(//span[contains(., "Ask to join")]/ancestor::button)',
      '::-p-xpath(//span[contains(., "Join now")]/ancestor::button)',
      '::-p-xpath(//*[@role="button" and (contains(., "Ask to join") or contains(., "Join now") or normalize-space(.)="Join")])',
    ];

    for (const frame of frames) {
      for (const selector of candidates) {
        try {
          const handle = await frame.$(selector);
          if (!handle) continue;

          await handle.evaluate((el) => {
            (el as HTMLElement).scrollIntoView({ block: 'center', inline: 'center' });
          });

          try {
            await handle.click({ delay: 50 });
          } catch {
            await handle.evaluate((el) => {
              (el as HTMLElement).click();
            });
          }
          console.log(
            `[Puppeteer] Clicked join button via selector: ${selector} (frame: ${frame.url()})`,
          );
          return;
        } catch {
          // Continue to next strategy.
        }
      }
    }

    // Strategy 2: scan visible buttons by text/label and click the first join-like action.
    for (const frame of frames) {
      try {
        const handles = await frame.$$('button, [role="button"], div[jsname], span[jsname]');
        for (const handle of handles) {
          const candidate = await handle.evaluate((el) => {
            const h = el as HTMLElement;
            const rect = h.getBoundingClientRect();
            const style = window.getComputedStyle(h);
            const text = (h.innerText || h.textContent || '').trim().toLowerCase();
            const label =
              (h.getAttribute('aria-label') ||
                h.getAttribute('data-tooltip') ||
                h.getAttribute('data-idom-class') ||
                h.getAttribute('jsname') ||
                '').toLowerCase();

            const visible =
              rect.width > 0 &&
              rect.height > 0 &&
              style.visibility !== 'hidden' &&
              style.display !== 'none';
            const enabled = !h.hasAttribute('disabled') && h.getAttribute('aria-disabled') !== 'true';
            const joinLike =
              text.includes('ask to join') ||
              text.includes('join now') ||
              text === 'join' ||
              label.includes('join') ||
              label.includes('qx7uuf');

            return { visible, enabled, joinLike };
          });

          if (!candidate.visible || !candidate.enabled || !candidate.joinLike) continue;

          await handle.evaluate((el) => {
            (el as HTMLElement).scrollIntoView({ block: 'center', inline: 'center' });
          });

          try {
            await handle.click({ delay: 50 });
          } catch {
            await handle.evaluate((el) => {
              (el as HTMLElement).click();
            });
          }

          console.log(`[Puppeteer] Clicked join button via button scan (frame: ${frame.url()})`);
          return;
        }
      } catch {
        // Non-critical
      }
    }

    await this.logJoinButtonDiagnostics(frames);
    console.warn('[Puppeteer] Could not find a clickable join button — attempting to continue');
  }

  private getAllFrames(): Frame[] {
    if (!this.page) return [];
    const all = this.page.frames();
    const main = this.page.mainFrame();
    return [main, ...all.filter((frame) => frame !== main)];
  }

  private async logJoinButtonDiagnostics(frames: Frame[]): Promise<void> {
    for (const frame of frames) {
      try {
        const labels = await frame.evaluate(() => {
          const nodes = Array.from(
            document.querySelectorAll<HTMLElement>('button, [role="button"], div[jsname], span[jsname]'),
          );
          const visible = nodes.filter((node) => {
            const rect = node.getBoundingClientRect();
            const style = window.getComputedStyle(node);
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              style.visibility !== 'hidden' &&
              style.display !== 'none'
            );
          });

          return visible
            .map((node) => ({
              text: (node.innerText || node.textContent || '').trim(),
              ariaLabel: node.getAttribute('aria-label') || '',
              tooltip: node.getAttribute('data-tooltip') || '',
              jsname: node.getAttribute('jsname') || '',
            }))
            .filter((item) => item.text || item.ariaLabel || item.tooltip || item.jsname)
            .slice(0, 12);
        });

        if (labels.length > 0) {
          console.log(`[Puppeteer] Visible controls in frame ${frame.url()}:`, labels);
        }
      } catch {
        // Ignore diagnostics errors.
      }
    }
  }

  /**
   * Wait until the meeting room UI is visible, meaning we've been admitted.
   * This may take a while if the host has admission control enabled.
   */
  private async waitForMeetingRoom(): Promise<void> {
    if (!this.page) throw new Error('Page not initialised');

    console.log('[Puppeteer] Waiting to be admitted to the meeting...');
    const start = Date.now();
    let lastStatusLogAt = 0;
    let lastReclickAt = 0;

    while (Date.now() - start < JOIN_TIMEOUT_MS) {
      const state = await this.getMeetingJoinState();

      if (state.inMeeting) return;

      if (state.deniedReason) {
        throw new Error(`Meeting admission was denied or blocked: ${state.deniedReason}`);
      }

      const now = Date.now();
      if (now - lastStatusLogAt >= 15_000) {
        if (state.pendingAdmission) {
          console.log('[Puppeteer] Admission request is pending host approval...');
        } else {
          console.log('[Puppeteer] Still on pre-join screen; waiting for admission state...');
        }
        lastStatusLogAt = now;
      }

      if (!state.pendingAdmission && state.joinActionVisible && now - lastReclickAt >= 20_000) {
        console.log('[Puppeteer] Join action still visible; retrying join click');
        await this.clickJoinButton();
        lastReclickAt = now;
      }

      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }

    throw new Error('Timed out waiting to join the meeting. The host may not have admitted the bot.');
  }

  private async getMeetingJoinState(): Promise<{
    inMeeting: boolean;
    pendingAdmission: boolean;
    joinActionVisible: boolean;
    deniedReason: string | null;
  }> {
    const frames = this.getAllFrames();
    let inMeeting = false;
    let pendingAdmission = false;
    let joinActionVisible = false;
    let deniedReason: string | null = null;

    for (const frame of frames) {
      try {
        const state = await frame.evaluate(() => {
          const text = (document.body?.innerText || '').replace(/\s+/g, ' ').replace(/[\u2018\u2019\u2032]/g, "'").toLowerCase();
          const hasText = (needle: string): boolean => text.includes(needle);

          const inMeetingSelectors = [
            '[data-tooltip="Leave call"]',
            '[aria-label="Leave call"]',
            '[data-tooltip="More options"]',
            '[aria-label="More options"]',
            '[data-call-active="true"]',
            '[data-meeting-active="true"]',
          ];

          const pendingMarkers = [
            'asking to join',
            'ask to join sent',
            'someone in this call will let you in soon',
            'someone in the call will let you in soon',
            'you\'ll join when someone lets you in',
            'waiting for someone to let you in',
            'request to join sent',
          ];

          const deniedMarkers = [
            'you can\'t join this call',
            'you can\'t join this video call',
            'you were denied entry',
            'couldn\'t join the call',
            'call has ended',
            'meeting not found',
            'invalid meeting code',
          ];

          const joinLikeControls = Array.from(
            document.querySelectorAll<HTMLElement>('button, [role="button"], div[jsname], span[jsname]'),
          );
          const hasJoinActionVisible = joinLikeControls.some((node) => {
            const nodeText = (node.innerText || node.textContent || '').trim().toLowerCase();
            const label =
              (node.getAttribute('aria-label') ||
                node.getAttribute('data-tooltip') ||
                node.getAttribute('data-idom-class') ||
                node.getAttribute('jsname') ||
                '').toLowerCase();
            const rect = node.getBoundingClientRect();
            const style = window.getComputedStyle(node);
            const visible =
              rect.width > 0 &&
              rect.height > 0 &&
              style.visibility !== 'hidden' &&
              style.display !== 'none';

            if (!visible) return false;
            return (
              nodeText.includes('ask to join') ||
              nodeText.includes('join now') ||
              nodeText === 'join' ||
              label.includes('join') ||
              label.includes('qx7uuf')
            );
          });

          const selectorMeeting = inMeetingSelectors.some((selector) => document.querySelector(selector));
          const videoMeeting = Array.from(document.querySelectorAll('video')).some((video) => !video.paused);
          const pending = pendingMarkers.some((marker) => hasText(marker));
          const denied = deniedMarkers.find((marker) => hasText(marker)) || null;

          return {
            inMeeting: selectorMeeting || videoMeeting,
            pendingAdmission: pending,
            joinActionVisible: hasJoinActionVisible,
            deniedReason: denied,
          };
        });

        inMeeting = inMeeting || state.inMeeting;
        pendingAdmission = pendingAdmission || state.pendingAdmission;
        joinActionVisible = joinActionVisible || state.joinActionVisible;
        deniedReason = deniedReason || state.deniedReason;
      } catch {
        // Ignore frame evaluation errors and continue.
      }
    }

    return { inMeeting, pendingAdmission, joinActionVisible, deniedReason };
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

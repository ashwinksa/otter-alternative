import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { PuppeteerProvider, RecallProvider } from '@google-meet-assistant/bot-core';
import { MeetingModel, SettingsModel } from '@google-meet-assistant/db';
import type { MeetingJobData, BotProvider, TranscriptChunk } from '@google-meet-assistant/types';
import { TranscriptionService } from '../services/transcription';
import { AIProcessor } from '../services/aiProcessor';
import { NotificationService } from '../services/notifications';

const connection = new IORedis(process.env.REDIS_URL || 'redis://localhost:6379', {
  maxRetriesPerRequest: null,
});

function createProvider(jobData: MeetingJobData): BotProvider {
  if (jobData.botProvider === 'recall') {
    return new RecallProvider(process.env.RECALL_API_KEY || '');
  }
  return new PuppeteerProvider();
}

export function startMeetingWorker() {
  const worker = new Worker<MeetingJobData>(
    'meeting-join',
    async (job) => {
      const { meetingId, meetUrl, botName, botProvider: providerType, userId } = job.data;
      console.log(`Processing meeting job: ${meetingId} via ${providerType}`);

      const settings = await SettingsModel.findOne({ userId });
      const transcriptionService = new TranscriptionService(
        settings?.whisperApiKey || process.env.WHISPER_API_KEY || ''
      );

      const allChunks: TranscriptChunk[] = [];
      const transcriptionTasks = new Set<Promise<void>>();

      const compareChunksByTime = (a: TranscriptChunk, b: TranscriptChunk): number => {
        if (a.startTime !== b.startTime) return a.startTime - b.startTime;
        if (a.endTime !== b.endTime) return a.endTime - b.endTime;
        return a.text.localeCompare(b.text);
      };

      try {
        // Update status to joining
        await MeetingModel.findByIdAndUpdate(meetingId, { status: 'joining' });

        const provider = createProvider(job.data);

        // Set up audio chunk handler with transcription
        provider.onAudioChunk((chunk) => {
          const task = (async () => {
            try {
              let transcriptChunks: TranscriptChunk[];

              if (providerType === 'recall') {
                // Recall sends pre-transcribed data as JSON in the chunk buffer.
                const parsed = JSON.parse(chunk.data.toString('utf-8'));
                transcriptChunks = [{
                  text: parsed.text,
                  speaker: parsed.speaker || 'Unknown',
                  speakerId: parsed.speakerId,
                  startTime: parsed.startTime,
                  endTime: parsed.endTime,
                  confidence: parsed.confidence ?? 1.0,
                }];
              } else {
                // Puppeteer sends raw audio — transcribe with Whisper.
                transcriptChunks = await transcriptionService.transcribeChunk(chunk);
              }

              if (transcriptChunks.length === 0) return;

              allChunks.push(...transcriptChunks);

              // Keep incremental updates for live Puppeteer transcription.
              if (providerType !== 'recall') {
                await MeetingModel.findByIdAndUpdate(meetingId, {
                  $push: { transcriptChunks: { $each: transcriptChunks } },
                });
              }

              console.log(
                `Transcribed ${transcriptChunks.length} segments for meeting ${meetingId}`
              );
            } catch (err) {
              console.error(`Transcription error for chunk:`, err);
            }
          })();

          transcriptionTasks.add(task);
          task.finally(() => {
            transcriptionTasks.delete(task);
          });
        });

        // Join the meeting (Recall blocks until meeting end + transcript fetch;
        // Puppeteer returns soon after joining)
        await provider.joinMeeting(meetUrl, botName);
        if (providerType === 'recall') {
          console.log(`Recall capture complete: ${meetingId}`);
        } else {
          await MeetingModel.findByIdAndUpdate(meetingId, { status: 'recording' });
          console.log(`Bot joined meeting: ${meetingId}`);
        }

        // Get participants
        const participants = await provider.getParticipants();
        await MeetingModel.findByIdAndUpdate(meetingId, { participants });

        // Wait for meeting to end (provider will handle this)
        // The onAudioChunk callbacks will fire during the meeting
        // When leaveMeeting is called (either by end detection or manually), we proceed

        // Ensure all async transcription callbacks are complete before final assembly.
        if (transcriptionTasks.size > 0) {
          await Promise.allSettled(Array.from(transcriptionTasks));
        }

        const orderedChunks = [...allChunks].sort(compareChunksByTime);

        // After meeting ends, process with AI
        await MeetingModel.findByIdAndUpdate(meetingId, { status: 'processing' });
        console.log(`Starting post-meeting processing: ${meetingId}`);

        const fullTranscript = orderedChunks.map((c) => `${c.speaker}: ${c.text}`).join('\n');
        console.log(`Full transcript (${orderedChunks.length} chunks): ${fullTranscript.substring(0, 200)}`);

        if (fullTranscript.length > 0) {
          console.log(`Starting AI processing with OpenRouter...`);
          await job.updateProgress(50);

          const aiProcessor = new AIProcessor(
            settings?.openRouterApiKey || process.env.OPENROUTER_API_KEY || '',
            settings?.openRouterModel || process.env.OPENROUTER_MODEL || 'anthropic/claude-sonnet-4'
          );

          const meeting = await MeetingModel.findById(meetingId);
          const participantNames = (meeting?.participants || []).map((p: any) => p.name);

          const aiResults = await aiProcessor.processFullMeeting(
            fullTranscript,
            meeting?.title || 'Untitled Meeting',
            participantNames
          );
          console.log(`AI processing complete. Summary length: ${aiResults.summary.length}`);

          await MeetingModel.findByIdAndUpdate(meetingId, {
            transcriptChunks: orderedChunks,
            fullTranscript,
            summary: aiResults.summary,
            agenda: aiResults.agenda,
            actionItems: aiResults.actionItems,
            keyDecisions: aiResults.keyDecisions,
            followUps: aiResults.followUps,
            status: 'completed',
          });

          // Send notifications
          const notificationService = new NotificationService();

          if (settings?.notifySlack && settings.slackWebhookUrl) {
            try {
              await notificationService.sendSlack(settings.slackWebhookUrl, {
                title: meeting?.title || 'Untitled Meeting',
                summary: aiResults.summary,
                actionItems: aiResults.actionItems,
              });
              console.log(`Slack notification sent for meeting ${meetingId}`);
            } catch (err) {
              console.error('Slack notification error:', err);
            }
          }

          if (settings?.notifyEmail && settings.sendgridApiKey && meeting?.participants) {
            const emails = meeting.participants
              .map((p: any) => p.email)
              .filter((e: any): e is string => !!e);

            if (emails.length > 0) {
              try {
                await notificationService.sendEmail(settings.sendgridApiKey, emails, {
                  title: meeting.title,
                  summary: aiResults.summary,
                  actionItems: aiResults.actionItems,
                });
                console.log(`Email notification sent for meeting ${meetingId}`);
              } catch (err) {
                console.error('Email notification error:', err);
              }
            }
          }
        } else {
          await MeetingModel.findByIdAndUpdate(meetingId, {
            transcriptChunks: orderedChunks,
            status: 'completed',
            fullTranscript: '',
          });
        }

        console.log(`Meeting processing complete: ${meetingId}`);
      } catch (error) {
        console.error(`Meeting job failed: ${meetingId}`, error);
        await MeetingModel.findByIdAndUpdate(meetingId, { status: 'failed' });
        throw error;
      }
    },
    {
      connection,
      concurrency: 5,
      stalledInterval: 120_000, // 2 minutes — AI processing can take a while
      lockDuration: 300_000,    // 5 minutes — enough for full meeting pipeline
    }
  );

  worker.on('completed', (job) => {
    console.log(`Meeting job completed: ${job.id}`);
  });

  worker.on('failed', (job, err) => {
    console.error(`Meeting job failed: ${job?.id}`, err.message);
  });

  return worker;
}

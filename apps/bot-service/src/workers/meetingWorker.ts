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

      try {
        // Update status to joining
        await MeetingModel.findByIdAndUpdate(meetingId, { status: 'joining' });

        const provider = createProvider(job.data);

        // Set up audio chunk handler with transcription
        provider.onAudioChunk(async (chunk) => {
          try {
            const transcriptChunks = await transcriptionService.transcribeChunk(chunk);

            if (transcriptChunks.length > 0) {
              allChunks.push(...transcriptChunks);

              // Store incrementally
              await MeetingModel.findByIdAndUpdate(meetingId, {
                $push: { transcriptChunks: { $each: transcriptChunks } },
              });

              console.log(
                `Transcribed ${transcriptChunks.length} segments for meeting ${meetingId}`
              );
            }
          } catch (err) {
            console.error(`Transcription error for chunk:`, err);
          }
        });

        // Join the meeting
        await provider.joinMeeting(meetUrl, botName);
        await MeetingModel.findByIdAndUpdate(meetingId, { status: 'recording' });
        console.log(`Bot joined meeting: ${meetingId}`);

        // Get participants
        const participants = await provider.getParticipants();
        await MeetingModel.findByIdAndUpdate(meetingId, { participants });

        // Wait for meeting to end (provider will handle this)
        // The onAudioChunk callbacks will fire during the meeting
        // When leaveMeeting is called (either by end detection or manually), we proceed

        // After meeting ends, process with AI
        await MeetingModel.findByIdAndUpdate(meetingId, { status: 'processing' });

        const fullTranscript = allChunks.map((c) => `${c.speaker}: ${c.text}`).join('\n');

        if (fullTranscript.length > 0) {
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

          await MeetingModel.findByIdAndUpdate(meetingId, {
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

import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import type { MeetingJobData } from '@google-meet-assistant/types';

const connection = new IORedis(process.env.REDIS_URL || 'redis://localhost:6379', {
  maxRetriesPerRequest: null,
});

export const meetingQueue = new Queue<MeetingJobData>('meeting-join', {
  connection,
});

export async function scheduleMeetingJob(data: MeetingJobData, startTime: Date) {
  const delay = Math.max(0, startTime.getTime() - Date.now() - 60000); // Join 1 min early

  await meetingQueue.add('join', data, {
    delay,
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 5000,
    },
  });

  console.log(
    `Scheduled meeting job: ${data.meetingId} for ${startTime.toISOString()} (delay: ${delay}ms)`
  );
}

import 'dotenv/config';
import { connectDB } from '@google-meet-assistant/db';
import { startMeetingWorker } from './workers/meetingWorker';

async function main() {
  console.log('Starting bot service...');

  await connectDB();
  console.log('Database connected');

  const worker = startMeetingWorker();
  console.log('Meeting worker started, waiting for jobs...');

  const shutdown = async () => {
    console.log('Shutting down...');
    await worker.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start bot service:', err);
  process.exit(1);
});

import { connectDB, MeetingModel } from '@google-meet-assistant/db';
import type { TranscriptChunk } from '@google-meet-assistant/types';

type MigrationOptions = {
  apply: boolean;
  limit?: number;
  meetingId?: string;
};

function parseArgs(argv: string[]): MigrationOptions {
  const options: MigrationOptions = { apply: false };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === '--apply') {
      options.apply = true;
      continue;
    }

    if (arg === '--limit') {
      const value = argv[i + 1];
      const parsed = Number(value);
      if (!value || Number.isNaN(parsed) || parsed <= 0) {
        throw new Error('Invalid --limit value. Example: --limit 100');
      }
      options.limit = parsed;
      i += 1;
      continue;
    }

    if (arg === '--meeting-id') {
      const value = argv[i + 1];
      if (!value) {
        throw new Error('Missing value for --meeting-id');
      }
      options.meetingId = value;
      i += 1;
      continue;
    }

    if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return options;
}

function printUsage(): void {
  console.log(`
Reorder transcript chunks by timestamp for existing meetings.

Usage:
  pnpm --filter bot-service migrate:transcript-order [--apply] [--limit N] [--meeting-id ID]

Options:
  --apply          Persist changes. Without this flag, the script runs in dry-run mode.
  --limit N        Process at most N meetings.
  --meeting-id ID  Process only one meeting.
  --help, -h       Show this help text.
`);
}

function compareChunksByTime(a: TranscriptChunk, b: TranscriptChunk): number {
  if (a.startTime !== b.startTime) return a.startTime - b.startTime;
  if (a.endTime !== b.endTime) return a.endTime - b.endTime;
  return (a.text || '').localeCompare(b.text || '');
}

function buildFullTranscript(chunks: TranscriptChunk[]): string {
  return chunks.map((chunk) => `${chunk.speaker}: ${chunk.text}`).join('\n');
}

function chunksEqual(a: TranscriptChunk[], b: TranscriptChunk[]): boolean {
  if (a.length !== b.length) return false;

  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];

    if (
      left.text !== right.text ||
      left.speaker !== right.speaker ||
      left.speakerId !== right.speakerId ||
      left.startTime !== right.startTime ||
      left.endTime !== right.endTime ||
      left.confidence !== right.confidence
    ) {
      return false;
    }
  }

  return true;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  await connectDB();

  const query: Record<string, unknown> = options.meetingId
    ? { _id: options.meetingId }
    : { 'transcriptChunks.0': { $exists: true } };

  let cursor = MeetingModel.find(query)
    .select('_id title transcriptChunks fullTranscript')
    .cursor();

  if (options.limit) {
    cursor = MeetingModel.find(query)
      .select('_id title transcriptChunks fullTranscript')
      .limit(options.limit)
      .cursor();
  }

  let scanned = 0;
  let needingUpdate = 0;
  let updated = 0;
  let unchanged = 0;

  for await (const meeting of cursor) {
    scanned += 1;

    const chunks = (meeting.transcriptChunks || []) as TranscriptChunk[];
    if (chunks.length === 0) {
      unchanged += 1;
      continue;
    }

    const sortedChunks = [...chunks].sort(compareChunksByTime);
    const sortedTranscript = buildFullTranscript(sortedChunks);

    const orderChanged = !chunksEqual(chunks, sortedChunks);
    const transcriptChanged = (meeting.fullTranscript || '') !== sortedTranscript;

    if (!orderChanged && !transcriptChanged) {
      unchanged += 1;
      continue;
    }

    needingUpdate += 1;

    console.log(
      `[${options.apply ? 'apply' : 'dry-run'}] Meeting ${String(meeting._id)} (${meeting.title || 'Untitled'})` +
      ` | chunks=${chunks.length} orderChanged=${orderChanged} transcriptChanged=${transcriptChanged}`
    );

    if (options.apply) {
      await MeetingModel.updateOne(
        { _id: meeting._id },
        {
          $set: {
            transcriptChunks: sortedChunks,
            fullTranscript: sortedTranscript,
          },
        }
      );
      updated += 1;
    }
  }

  console.log('');
  console.log(`Scanned meetings: ${scanned}`);
  console.log(`Meetings needing update: ${needingUpdate}`);
  console.log(`Meetings updated: ${updated}`);
  console.log(`Meetings unchanged: ${unchanged}`);

  if (!options.apply) {
    console.log('Dry run only. Re-run with --apply to persist changes.');
  }
}

main()
  .catch((err) => {
    console.error('Migration failed:', err);
    process.exitCode = 1;
  });

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { connectDB, SettingsModel } from '@google-meet-assistant/db';
import { authOptions } from '@/lib/auth';

function maskKey(key: string | undefined, source: 'db' | 'env' = 'db'): { value: string; source: 'db' | 'env' | 'none' } {
  if (!key) return { value: '', source: 'none' };
  return { value: '••••' + key.slice(-4), source };
}

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  await connectDB();
  const settings = await SettingsModel.findOne({ userId: (session as any).userId }).lean() as any;

  const defaults = {
    botMode: 'puppeteer',
    botName: 'Meeting Assistant',
    openRouterModel: 'anthropic/claude-sonnet-4',
    notifySlack: false,
    notifyEmail: false,
    slackWebhookUrl: '',
  };

  const merged = { ...defaults, ...settings };

  // For each API key, prefer DB value, fall back to .env
  const openRouterApiKey = merged.openRouterApiKey
    ? maskKey(merged.openRouterApiKey, 'db')
    : maskKey(process.env.OPENROUTER_API_KEY, 'env');

  const recallApiKey = merged.recallApiKey
    ? maskKey(merged.recallApiKey, 'db')
    : maskKey(process.env.RECALL_API_KEY, 'env');

  const whisperApiKey = merged.whisperApiKey
    ? maskKey(merged.whisperApiKey, 'db')
    : maskKey(process.env.WHISPER_API_KEY, 'env');

  const sendgridApiKey = merged.sendgridApiKey
    ? maskKey(merged.sendgridApiKey, 'db')
    : maskKey(process.env.SENDGRID_API_KEY, 'env');

  const slackWebhookUrl = merged.slackWebhookUrl
    || process.env.SLACK_WEBHOOK_URL
    || '';

  return NextResponse.json({
    ...merged,
    openRouterApiKey: openRouterApiKey.value,
    recallApiKey: recallApiKey.value,
    whisperApiKey: whisperApiKey.value,
    sendgridApiKey: sendgridApiKey.value,
    slackWebhookUrl,
    keySources: {
      openRouterApiKey: openRouterApiKey.source,
      recallApiKey: recallApiKey.source,
      whisperApiKey: whisperApiKey.source,
      sendgridApiKey: sendgridApiKey.source,
    },
  });
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  await connectDB();
  const body = await req.json();
  const userId = (session as any).userId;

  // Only update API keys if they're not masked
  const updateData: any = {
    userId,
    botMode: body.botMode,
    botName: body.botName,
    openRouterModel: body.openRouterModel,
    notifySlack: body.notifySlack,
    notifyEmail: body.notifyEmail,
    slackWebhookUrl: body.slackWebhookUrl,
  };

  if (body.openRouterApiKey && !body.openRouterApiKey.startsWith('••••')) {
    updateData.openRouterApiKey = body.openRouterApiKey;
  }
  if (body.recallApiKey && !body.recallApiKey.startsWith('••••')) {
    updateData.recallApiKey = body.recallApiKey;
  }
  if (body.whisperApiKey && !body.whisperApiKey.startsWith('••••')) {
    updateData.whisperApiKey = body.whisperApiKey;
  }
  if (body.sendgridApiKey && !body.sendgridApiKey.startsWith('••••')) {
    updateData.sendgridApiKey = body.sendgridApiKey;
  }

  await SettingsModel.findOneAndUpdate(
    { userId },
    updateData,
    { upsert: true, new: true }
  );

  return NextResponse.json({ ok: true });
}

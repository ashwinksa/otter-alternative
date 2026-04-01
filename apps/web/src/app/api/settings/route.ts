import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { connectDB, SettingsModel } from '@google-meet-assistant/db';
import { authOptions } from '@/lib/auth';

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  await connectDB();
  const settings = await SettingsModel.findOne({ userId: (session as any).userId }).lean() as any;

  if (!settings) {
    return NextResponse.json({
      botMode: 'puppeteer',
      botName: 'Meeting Assistant',
      openRouterModel: 'anthropic/claude-sonnet-4',
      notifySlack: false,
      notifyEmail: false,
    });
  }

  // Don't expose full API keys
  return NextResponse.json({
    ...settings,
    openRouterApiKey: settings.openRouterApiKey ? '••••' + settings.openRouterApiKey.slice(-4) : '',
    recallApiKey: settings.recallApiKey ? '••••' + settings.recallApiKey.slice(-4) : '',
    whisperApiKey: settings.whisperApiKey ? '••••' + settings.whisperApiKey.slice(-4) : '',
    sendgridApiKey: settings.sendgridApiKey ? '••••' + settings.sendgridApiKey.slice(-4) : '',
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

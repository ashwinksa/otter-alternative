import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { connectDB, MeetingModel, SettingsModel } from '@google-meet-assistant/db';
import { scheduleMeetingJob } from '@/lib/queue';

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { meetUrl, title } = await req.json();
  if (!meetUrl) {
    return NextResponse.json({ error: 'meetUrl is required' }, { status: 400 });
  }

  try {
    await connectDB();
    const userId = (session as any).userId;
    const settings = await SettingsModel.findOne({ userId });

    const meetingDoc = await MeetingModel.create({
      title: title || 'Manual Test Meeting',
      date: new Date(),
      meetUrl,
      calendarEventId: `manual-${Date.now()}`,
      participants: [],
      status: 'scheduled',
      botProvider: settings?.botMode || 'puppeteer',
      userId,
    });

    // Schedule immediately (no delay)
    await scheduleMeetingJob(
      {
        meetingId: meetingDoc._id.toString(),
        meetUrl,
        botName: settings?.botName || 'Meeting Assistant',
        botProvider: settings?.botMode || 'puppeteer',
        userId,
      },
      new Date() // now — bot joins immediately
    );

    return NextResponse.json({
      ok: true,
      meetingId: meetingDoc._id.toString(),
      message: 'Bot join job queued — it should join shortly',
    });
  } catch (error: any) {
    console.error('Manual join error:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to queue bot' },
      { status: 500 }
    );
  }
}

import { NextRequest, NextResponse } from 'next/server';
import { connectDB, MeetingModel, SettingsModel, UserModel } from '@google-meet-assistant/db';
import { getUpcomingMeetings } from '@/lib/google-calendar';
import { scheduleMeetingJob } from '@/lib/queue';

export async function POST(req: NextRequest) {
  // Google Calendar sends notifications via POST
  const channelId = req.headers.get('x-goog-channel-id');
  const resourceState = req.headers.get('x-goog-resource-state');

  if (!channelId || resourceState === 'sync') {
    // Initial sync notification, just acknowledge
    return NextResponse.json({ ok: true });
  }

  try {
    await connectDB();

    // Extract userId from channel ID (format: meet-assistant-{timestamp}-{userId})
    // For now, process all users
    const users = await UserModel.find({});

    for (const user of users) {
      const meetings = await getUpcomingMeetings(user.googleAccessToken);
      const settings = await SettingsModel.findOne({ userId: user._id.toString() });

      for (const meeting of meetings) {
        if (!meeting.meetUrl) continue;

        // Check if we already have this meeting
        const existing = await MeetingModel.findOne({
          calendarEventId: meeting.id,
          userId: user._id.toString(),
        });

        if (existing) continue;

        // Create meeting record
        const meetingDoc = await MeetingModel.create({
          title: meeting.title,
          date: new Date(meeting.start),
          meetUrl: meeting.meetUrl,
          calendarEventId: meeting.id,
          participants: meeting.attendees.map((a: { email: string; name: string }) => ({
            name: a.name,
            email: a.email,
          })),
          status: 'scheduled',
          botProvider: settings?.botMode || 'puppeteer',
          userId: user._id.toString(),
        });

        // Schedule the bot to join
        await scheduleMeetingJob(
          {
            meetingId: meetingDoc._id.toString(),
            meetUrl: meeting.meetUrl,
            botName: settings?.botName || 'Meeting Assistant',
            botProvider: settings?.botMode || 'puppeteer',
            userId: user._id.toString(),
          },
          new Date(meeting.start)
        );
      }
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Calendar webhook error:', error);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

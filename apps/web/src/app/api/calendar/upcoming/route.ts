import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getUpcomingMeetings } from '@/lib/google-calendar';

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const accessToken = (session as any).accessToken;
    const meetings = await getUpcomingMeetings(accessToken);
    return NextResponse.json(meetings);
  } catch (error) {
    console.error('Failed to fetch upcoming meetings:', error);
    return NextResponse.json({ error: 'Failed to fetch meetings' }, { status: 500 });
  }
}

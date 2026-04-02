import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { watchCalendar } from '@/lib/google-calendar';

export async function POST() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const accessToken = (session as any).accessToken;
  if (!accessToken) {
    return NextResponse.json({ error: 'No access token' }, { status: 401 });
  }

  const baseUrl = process.env.NEXTAUTH_URL;
  if (!baseUrl) {
    return NextResponse.json({ error: 'NEXTAUTH_URL not configured' }, { status: 500 });
  }

  try {
    const result = await watchCalendar(accessToken, `${baseUrl}/api/calendar/webhook`);
    return NextResponse.json({
      ok: true,
      channelId: result.id,
      expiration: result.expiration,
    });
  } catch (error: any) {
    console.error('Failed to register calendar webhook:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to register webhook' },
      { status: 500 }
    );
  }
}

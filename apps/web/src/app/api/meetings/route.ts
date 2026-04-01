import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { connectDB, MeetingModel } from '@google-meet-assistant/db';
import { authOptions } from '@/lib/auth';

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  await connectDB();

  const searchParams = req.nextUrl.searchParams;
  const page = parseInt(searchParams.get('page') || '1');
  const limit = parseInt(searchParams.get('limit') || '10');
  const search = searchParams.get('search') || '';
  const status = searchParams.get('status') || '';

  const query: any = { userId: (session as any).userId };

  if (search) {
    query.$text = { $search: search };
  }

  if (status) {
    query.status = status;
  }

  const [meetings, total] = await Promise.all([
    MeetingModel.find(query)
      .sort({ date: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    MeetingModel.countDocuments(query),
  ]);

  return NextResponse.json({
    meetings,
    total,
    page,
    totalPages: Math.ceil(total / limit),
  });
}

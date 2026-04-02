import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { connectDB, MeetingModel } from '@google-meet-assistant/db';
import { authOptions } from '@/lib/auth';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  await connectDB();

  const { id } = await params;
  const meeting = await MeetingModel.findOne({
    _id: id,
    userId: (session as any).userId,
  }).lean();

  if (!meeting) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  return NextResponse.json(meeting);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  await connectDB();

  const { id } = await params;
  const body = await req.json();
  const { status } = body;

  if (!status || !['completed', 'failed'].includes(status)) {
    return NextResponse.json(
      { error: 'Invalid status. Allowed: completed, failed' },
      { status: 400 }
    );
  }

  const meeting = await MeetingModel.findOneAndUpdate(
    {
      _id: id,
      userId: (session as any).userId,
      status: { $in: ['scheduled', 'joining', 'recording', 'processing'] },
    },
    { $set: { status } },
    { new: true }
  ).lean();

  if (!meeting) {
    return NextResponse.json(
      { error: 'Meeting not found or already in a final status' },
      { status: 404 }
    );
  }

  return NextResponse.json(meeting);
}

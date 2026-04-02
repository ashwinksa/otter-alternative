'use client';

import { useSession } from 'next-auth/react';
import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  CalendarDays,
  MessageSquare,
  CheckCircle2,
  Clock,
  Activity,
} from 'lucide-react';

interface UpcomingMeeting {
  id: string;
  title: string;
  start: string;
  end: string;
  meetUrl: string;
  attendees: { email: string; name: string }[];
}

interface RecentMeeting {
  _id: string;
  title: string;
  date: string;
  status: string;
  summary?: string;
  actionItems: { description: string; completed: boolean }[];
}

const statusVariant: Record<string, 'default' | 'secondary' | 'destructive' | 'success' | 'warning'> = {
  scheduled: 'secondary',
  joining: 'warning',
  recording: 'warning',
  processing: 'warning',
  completed: 'success',
  failed: 'destructive',
};

export default function DashboardPage() {
  const { data: session } = useSession();
  const [upcoming, setUpcoming] = useState<UpcomingMeeting[]>([]);
  const [recent, setRecent] = useState<RecentMeeting[]>([]);
  const [stats, setStats] = useState({ total: 0, pending: 0 });
  const [calendarError, setCalendarError] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;

    fetch('/api/calendar/upcoming')
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok) {
          throw new Error(data?.error || 'Failed to load calendar events');
        }
        return data;
      })
      .then((data) => {
        setUpcoming(Array.isArray(data) ? data : []);
        setCalendarError(null);
      })
      .catch((error) => {
        console.error(error);
        setUpcoming([]);
        setCalendarError(error.message || 'Failed to load calendar events');
      });

    fetch('/api/meetings?limit=5')
      .then((r) => r.json())
      .then((data) => {
        setRecent(data.meetings || []);
        setStats({
          total: data.total || 0,
          pending: (data.meetings || []).filter(
            (m: RecentMeeting) => !['completed', 'failed'].includes(m.status)
          ).length,
        });
      })
      .catch(console.error);
  }, [session]);

  if (!session) {
    return (
      <div className="flex items-center justify-center h-[60vh]">
        <div className="text-center">
          <h2 className="text-2xl font-bold mb-2">Welcome to Meet Assistant</h2>
          <p className="text-muted-foreground">Sign in with Google to get started</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">Dashboard</h2>
        <p className="text-muted-foreground">
          Overview of your meetings and assistant activity
        </p>
      </div>

      {/* Stats cards */}
      <div className="grid gap-4 md:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Upcoming Today</CardTitle>
            <CalendarDays className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{upcoming.length}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total Recorded</CardTitle>
            <MessageSquare className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.total}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">In Progress</CardTitle>
            <Clock className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.pending}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Bot Status</CardTitle>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              <div className="h-2 w-2 rounded-full bg-green-500" />
              <span className="text-sm">Online</span>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Upcoming meetings */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Upcoming Meetings</CardTitle>
          </CardHeader>
          <CardContent>
            {upcoming.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {calendarError || 'No upcoming meetings today'}
              </p>
            ) : (
              <div className="space-y-3">
                {upcoming.map((meeting) => (
                  <div
                    key={meeting.id}
                    className="flex items-center justify-between rounded-md border p-3"
                  >
                    <div>
                      <p className="font-medium text-sm">{meeting.title}</p>
                      <p className="text-xs text-muted-foreground">
                        {new Date(meeting.start).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        {' - '}
                        {new Date(meeting.end).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </p>
                    </div>
                    <Badge variant="secondary">
                      {meeting.attendees.length} attendees
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Recent meetings */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Recent Meetings</CardTitle>
          </CardHeader>
          <CardContent>
            {recent.length === 0 ? (
              <p className="text-sm text-muted-foreground">No meetings recorded yet</p>
            ) : (
              <div className="space-y-3">
                {recent.map((meeting) => (
                  <a
                    key={meeting._id}
                    href={`/meetings/${meeting._id}`}
                    className="flex items-center justify-between rounded-md border p-3 hover:bg-accent transition-colors"
                  >
                    <div>
                      <p className="font-medium text-sm">{meeting.title}</p>
                      <p className="text-xs text-muted-foreground">
                        {new Date(meeting.date).toLocaleDateString()}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {meeting.actionItems?.length > 0 && (
                        <span className="text-xs text-muted-foreground">
                          <CheckCircle2 className="inline h-3 w-3 mr-1" />
                          {meeting.actionItems.length}
                        </span>
                      )}
                      <Badge variant={statusVariant[meeting.status] || 'secondary'}>
                        {meeting.status}
                      </Badge>
                    </div>
                  </a>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

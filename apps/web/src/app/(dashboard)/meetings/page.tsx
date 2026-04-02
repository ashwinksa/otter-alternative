'use client';

import { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Search, ChevronLeft, ChevronRight, Video, CheckCircle } from 'lucide-react';

interface Meeting {
  _id: string;
  title: string;
  date: string;
  status: string;
  meetUrl?: string;
  participants: { name: string }[];
  actionItems: { description: string; completed: boolean }[];
  summary?: string;
}

interface UpcomingMeeting {
  id: string;
  title: string;
  start: string;
  end: string;
  meetUrl: string;
  attendees: { email: string; name: string }[];
}

const statusVariant: Record<string, 'default' | 'secondary' | 'destructive' | 'success' | 'warning'> = {
  scheduled: 'secondary',
  joining: 'warning',
  recording: 'warning',
  processing: 'warning',
  completed: 'success',
  failed: 'destructive',
};

export default function MeetingsPage() {
  const { data: session } = useSession();
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [upcoming, setUpcoming] = useState<UpcomingMeeting[]>([]);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState('');
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const markAsCompleted = async (meetingId: string) => {
    setUpdatingId(meetingId);
    try {
      const res = await fetch(`/api/meetings/${meetingId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed' }),
      });
      if (res.ok) {
        setMeetings((prev) =>
          prev.map((m) => (m._id === meetingId ? { ...m, status: 'completed' } : m))
        );
      }
    } catch (err) {
      console.error('Failed to update meeting status:', err);
    } finally {
      setUpdatingId(null);
    }
  };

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
  }, [session]);

  useEffect(() => {
    if (!session) return;

    const params = new URLSearchParams({
      page: String(page),
      limit: '10',
    });
    if (search) params.set('search', search);
    if (statusFilter) params.set('status', statusFilter);

    fetch(`/api/meetings?${params}`)
      .then((r) => r.json())
      .then((data) => {
        setMeetings(data.meetings || []);
        setTotalPages(data.totalPages || 1);
      })
      .catch(console.error);
  }, [session, page, search, statusFilter]);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">Meetings</h2>
        <p className="text-muted-foreground">Search and browse your meeting history</p>
      </div>

      <div className="flex gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search meetings..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="pl-9"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-md border border-input bg-background px-3 py-2 text-sm"
        >
          <option value="">All statuses</option>
          <option value="scheduled">Scheduled</option>
          <option value="recording">Recording</option>
          <option value="processing">Processing</option>
          <option value="completed">Completed</option>
          <option value="failed">Failed</option>
        </select>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Today&apos;s Upcoming Events</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {upcoming.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {calendarError || 'No upcoming meetings today'}
            </p>
          ) : (
            upcoming.map((meeting) => (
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
                    {meeting.attendees?.length > 0 && ` · ${meeting.attendees.length} attendees`}
                  </p>
                </div>
                {meeting.meetUrl ? (
                  <a
                    href={meeting.meetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/20 transition-colors"
                  >
                    <Video className="h-3 w-3" />
                    Join
                  </a>
                ) : (
                  <Badge variant="secondary">No call link</Badge>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <div className="space-y-3">
        {meetings.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-muted-foreground">
              No meetings found
            </CardContent>
          </Card>
        ) : (
          meetings.map((meeting) => (
            <Link key={meeting._id} href={`/meetings/${meeting._id}`}>
              <Card className="hover:bg-accent/50 transition-colors cursor-pointer">
                <CardContent className="flex items-center justify-between py-4">
                  <div className="space-y-1">
                    <p className="font-medium">{meeting.title}</p>
                    <p className="text-sm text-muted-foreground">
                      {new Date(meeting.date).toLocaleDateString(undefined, {
                        weekday: 'short',
                        year: 'numeric',
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                      {meeting.participants?.length > 0 &&
                        ` · ${meeting.participants.length} participants`}
                    </p>
                    {meeting.summary && (
                      <p className="text-sm text-muted-foreground line-clamp-1">
                        {meeting.summary}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    {meeting.actionItems?.length > 0 && (
                      <span className="text-xs text-muted-foreground">
                        {meeting.actionItems.length} action items
                      </span>
                    )}
                    {meeting.meetUrl && (
                      <a
                        href={meeting.meetUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/20 transition-colors"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Video className="h-3 w-3" />
                        Join
                      </a>
                    )}
                    <Badge variant={statusVariant[meeting.status] || 'secondary'}>
                      {meeting.status}
                    </Badge>
                    {['joining', 'recording', 'processing', 'scheduled'].includes(meeting.status) && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs gap-1"
                        disabled={updatingId === meeting._id}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          markAsCompleted(meeting._id);
                        }}
                      >
                        <CheckCircle className="h-3 w-3" />
                        {updatingId === meeting._id ? 'Updating...' : 'Mark Completed'}
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page === 1}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="text-sm text-muted-foreground">
            Page {page} of {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page === totalPages}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}
    </div>
  );
}

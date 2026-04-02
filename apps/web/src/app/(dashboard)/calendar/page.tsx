'use client';

import { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { CalendarDays, Clock, Users, Video } from 'lucide-react';

interface CalendarMeeting {
  id: string;
  title: string;
  start: string;
  end: string;
  meetUrl: string;
  attendees: { email: string; name: string }[];
}

interface RecordedMeeting {
  _id: string;
  title: string;
  date: string;
  status: string;
  calendarEventId: string;
}

export default function CalendarPage() {
  const { data: session } = useSession();
  const [upcoming, setUpcoming] = useState<CalendarMeeting[]>([]);
  const [recorded, setRecorded] = useState<RecordedMeeting[]>([]);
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

    fetch('/api/meetings?limit=50')
      .then((r) => r.json())
      .then((data) => setRecorded(data.meetings || []))
      .catch(console.error);
  }, [session]);

  const getStatusForEvent = (eventId: string) => {
    const match = recorded.find((m) => m.calendarEventId === eventId);
    return match?.status || null;
  };

  const statusVariant: Record<string, 'default' | 'secondary' | 'destructive' | 'success' | 'warning'> = {
    scheduled: 'secondary',
    joining: 'warning',
    recording: 'warning',
    processing: 'warning',
    completed: 'success',
    failed: 'destructive',
  };

  const now = new Date();

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">Calendar</h2>
        <p className="text-muted-foreground">
          Your upcoming Google Meet meetings
        </p>
      </div>

      {upcoming.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <CalendarDays className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
            <p className="text-muted-foreground">
              {calendarError || 'No upcoming meetings with Google Meet today'}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {upcoming.map((meeting) => {
            const start = new Date(meeting.start);
            const end = new Date(meeting.end);
            const isNow = start <= now && end >= now;
            const status = getStatusForEvent(meeting.id);

            return (
              <Card
                key={meeting.id}
                className={isNow ? 'border-primary/50 bg-primary/5' : ''}
              >
                <CardContent className="flex items-center gap-4 py-4">
                  <div className="flex flex-col items-center min-w-[60px] text-center">
                    <span className="text-2xl font-bold">
                      {start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>

                  <div className="h-12 w-px bg-border" />

                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate">{meeting.title}</p>
                    <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <Users className="h-3 w-3" />
                        {meeting.attendees.length} attendees
                      </span>
                      <span className="flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {Math.round((end.getTime() - start.getTime()) / 60000)} min
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {isNow && (
                      <Badge variant="default" className="animate-pulse">
                        Live Now
                      </Badge>
                    )}
                    {status && (
                      <Badge variant={statusVariant[status] || 'secondary'}>
                        {status}
                      </Badge>
                    )}
                    {meeting.meetUrl && (
                      <a
                        href={meeting.meetUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/20 transition-colors"
                      >
                        <Video className="h-3 w-3" />
                        Join
                      </a>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

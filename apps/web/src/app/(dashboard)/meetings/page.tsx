'use client';

import { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Search, ChevronLeft, ChevronRight } from 'lucide-react';

interface Meeting {
  _id: string;
  title: string;
  date: string;
  status: string;
  participants: { name: string }[];
  actionItems: { description: string; completed: boolean }[];
  summary?: string;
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
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState('');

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
                    <Badge variant={statusVariant[meeting.status] || 'secondary'}>
                      {meeting.status}
                    </Badge>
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

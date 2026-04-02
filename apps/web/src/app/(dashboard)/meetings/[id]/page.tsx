'use client';

import { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useParams } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Users,
  Clock,
  CheckCircle2,
  Circle,
  ArrowLeft,
  ListChecks,
  FileText,
  Lightbulb,
  MessageCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import Link from 'next/link';

interface Meeting {
  _id: string;
  title: string;
  date: string;
  duration?: number;
  status: string;
  meetUrl: string;
  participants: { name: string; email?: string }[];
  transcriptChunks: { text: string; speaker: string; startTime: number }[];
  fullTranscript?: string;
  summary?: string;
  agenda?: string[];
  actionItems: { description: string; assignee?: string; deadline?: string; priority: string; completed: boolean }[];
  keyDecisions?: string[];
  followUps?: string[];
}

const priorityColors: Record<string, string> = {
  high: 'text-red-600 bg-red-50',
  medium: 'text-yellow-600 bg-yellow-50',
  low: 'text-green-600 bg-green-50',
};

export default function MeetingDetailPage() {
  const { data: session } = useSession();
  const params = useParams();
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [activeTab, setActiveTab] = useState<'summary' | 'transcript' | 'actions'>('summary');

  useEffect(() => {
    if (!session || !params.id) return;

    fetch(`/api/meetings/${params.id}`)
      .then((r) => r.json())
      .then(setMeeting)
      .catch(console.error);
  }, [session, params.id]);

  if (!meeting) {
    return (
      <div className="flex items-center justify-center h-[60vh]">
        <p className="text-muted-foreground">Loading...</p>
      </div>
    );
  }

  const orderedTranscriptChunks = [...meeting.transcriptChunks].sort((a, b) => {
    if (a.startTime !== b.startTime) return a.startTime - b.startTime;
    return a.speaker.localeCompare(b.speaker);
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Link href="/meetings">
          <Button variant="ghost" size="icon">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div className="flex-1">
          <h2 className="text-2xl font-bold tracking-tight">{meeting.title}</h2>
          <div className="flex items-center gap-3 text-sm text-muted-foreground mt-1">
            <span className="flex items-center gap-1">
              <Clock className="h-3 w-3" />
              {new Date(meeting.date).toLocaleDateString(undefined, {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
            <span className="flex items-center gap-1">
              <Users className="h-3 w-3" />
              {meeting.participants.length} participants
            </span>
          </div>
        </div>
        <Badge
          variant={meeting.status === 'completed' ? 'success' : meeting.status === 'failed' ? 'destructive' : 'warning'}
        >
          {meeting.status}
        </Badge>
      </div>

      {/* Participants */}
      <div className="flex flex-wrap gap-2">
        {meeting.participants.map((p, i) => (
          <Badge key={i} variant="outline">
            {p.name}
          </Badge>
        ))}
      </div>

      {/* Tab navigation */}
      <div className="flex gap-1 border-b">
        {[
          { key: 'summary', label: 'Summary', icon: FileText },
          { key: 'transcript', label: 'Transcript', icon: MessageCircle },
          { key: 'actions', label: 'Action Items', icon: ListChecks },
        ].map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key as any)}
            className={`flex items-center gap-2 px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              activeTab === tab.key
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            <tab.icon className="h-4 w-4" />
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      {activeTab === 'summary' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle className="text-lg">Meeting Summary</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="whitespace-pre-wrap leading-relaxed">
                {meeting.summary || 'No summary available yet.'}
              </p>
            </CardContent>
          </Card>

          {meeting.agenda && meeting.agenda.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-lg flex items-center gap-2">
                  <ListChecks className="h-5 w-5" />
                  Agenda
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ol className="space-y-2 list-decimal list-inside">
                  {meeting.agenda.map((item, i) => (
                    <li key={i} className="text-sm">{item}</li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          )}

          {meeting.keyDecisions && meeting.keyDecisions.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-lg flex items-center gap-2">
                  <Lightbulb className="h-5 w-5" />
                  Key Decisions
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2">
                  {meeting.keyDecisions.map((decision, i) => (
                    <li key={i} className="flex items-start gap-2 text-sm">
                      <CheckCircle2 className="h-4 w-4 mt-0.5 text-green-600 shrink-0" />
                      {decision}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          {meeting.followUps && meeting.followUps.length > 0 && (
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle className="text-lg">Follow-ups</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2">
                  {meeting.followUps.map((item, i) => (
                    <li key={i} className="flex items-start gap-2 text-sm">
                      <Circle className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                      {item}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {activeTab === 'transcript' && (
        <Card>
          <CardContent className="pt-6">
            {meeting.transcriptChunks.length > 0 ? (
              <div className="space-y-3">
                {orderedTranscriptChunks.map((chunk, i) => (
                  <div key={i} className="flex gap-3">
                    <div className="min-w-[100px]">
                      <span className="text-xs font-medium text-primary">{chunk.speaker}</span>
                      <span className="text-xs text-muted-foreground block">
                        {Math.floor(chunk.startTime / 60)}:{String(Math.floor(chunk.startTime % 60)).padStart(2, '0')}
                      </span>
                    </div>
                    <p className="text-sm flex-1">{chunk.text}</p>
                  </div>
                ))}
              </div>
            ) : meeting.fullTranscript ? (
              <p className="whitespace-pre-wrap text-sm">{meeting.fullTranscript}</p>
            ) : (
              <p className="text-muted-foreground text-sm">No transcript available yet.</p>
            )}
          </CardContent>
        </Card>
      )}

      {activeTab === 'actions' && (
        <Card>
          <CardContent className="pt-6">
            {meeting.actionItems.length > 0 ? (
              <div className="space-y-3">
                {meeting.actionItems.map((item, i) => (
                  <div
                    key={i}
                    className="flex items-start gap-3 rounded-md border p-3"
                  >
                    <div className="flex-1">
                      <p className="text-sm font-medium">{item.description}</p>
                      <div className="flex items-center gap-3 mt-1">
                        {item.assignee && (
                          <span className="text-xs text-muted-foreground">
                            Assigned to: {item.assignee}
                          </span>
                        )}
                        {item.deadline && (
                          <span className="text-xs text-muted-foreground">
                            Due: {item.deadline}
                          </span>
                        )}
                      </div>
                    </div>
                    <Badge
                      className={priorityColors[item.priority] || ''}
                      variant="outline"
                    >
                      {item.priority}
                    </Badge>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-muted-foreground text-sm">No action items found.</p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

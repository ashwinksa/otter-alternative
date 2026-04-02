import { calendar_v3, google } from 'googleapis';

const URL_REGEX = /https?:\/\/[^\s<>"')\]]+/gi;
const PREFERRED_MEETING_HOSTS = [
  'meet.google.com',
  'zoom.us',
  'teams.microsoft.com',
  'meetings.teams.microsoft.com',
  'webex.com',
  'gotomeeting.com',
  'whereby.com',
  'jitsi',
];

const normalizeUrl = (value: string) => value.replace(/[),.;]+$/g, '');

const extractUrls = (text?: string | null): string[] => {
  if (!text) return [];
  const matches = text.match(URL_REGEX) || [];
  return matches.map(normalizeUrl).filter(Boolean);
};

const pickMeetingUrl = (urls: string[]): string => {
  if (urls.length === 0) return '';

  const preferred = urls.find((url) =>
    PREFERRED_MEETING_HOSTS.some((host) => url.toLowerCase().includes(host))
  );

  return preferred || urls[0];
};

const extractMeetingLink = (event: calendar_v3.Schema$Event): string => {
  const conferenceUrls =
    event.conferenceData?.entryPoints
      ?.map((ep) => ep.uri || '')
      .filter(Boolean) || [];

  const candidateUrls = [
    ...conferenceUrls,
    event.hangoutLink || '',
    ...extractUrls(event.location),
    ...extractUrls(event.description),
  ].filter(Boolean);

  return pickMeetingUrl(candidateUrls);
};

export function getCalendarClient(accessToken: string) {
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  return google.calendar({ version: 'v3', auth });
}

export async function getUpcomingMeetings(accessToken: string) {
  const calendar = getCalendarClient(accessToken);

  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const response = await calendar.events.list({
    calendarId: 'primary',
    timeMin: now.toISOString(),
    timeMax: tomorrow.toISOString(),
    singleEvents: true,
    orderBy: 'startTime',
  });

  const events = response.data.items || [];

  return events
    .map((event: calendar_v3.Schema$Event) => ({
      id: event.id!,
      title: event.summary || 'Untitled Meeting',
      start: event.start?.dateTime || event.start?.date || '',
      end: event.end?.dateTime || event.end?.date || '',
      meetUrl: extractMeetingLink(event),
      attendees: (event.attendees || []).map((a: calendar_v3.Schema$EventAttendee) => ({
        email: a.email || '',
        name: a.displayName || a.email || '',
        responseStatus: a.responseStatus || 'needsAction',
      })),
    }));
}

export async function watchCalendar(accessToken: string, webhookUrl: string) {
  const calendar = getCalendarClient(accessToken);

  const response = await calendar.events.watch({
    calendarId: 'primary',
    requestBody: {
      id: `meet-assistant-${Date.now()}`,
      type: 'web_hook',
      address: webhookUrl,
      expiration: String(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
    },
  });

  return response.data;
}

import { google } from 'googleapis';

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
    .filter((event) => event.conferenceData?.conferenceSolution?.name === 'Google Meet')
    .map((event) => ({
      id: event.id!,
      title: event.summary || 'Untitled Meeting',
      start: event.start?.dateTime || event.start?.date || '',
      end: event.end?.dateTime || event.end?.date || '',
      meetUrl: event.conferenceData?.entryPoints?.find(
        (ep) => ep.entryPointType === 'video'
      )?.uri || event.hangoutLink || '',
      attendees: (event.attendees || []).map((a) => ({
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

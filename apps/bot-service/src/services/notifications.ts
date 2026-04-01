export class NotificationService {
  async sendSlack(webhookUrl: string, meeting: {
    title: string;
    summary: string;
    actionItems: { description: string; assignee?: string; deadline?: string }[];
    meetingUrl?: string;
  }): Promise<void> {
    const actionItemsText = meeting.actionItems
      .map((item, i) => {
        let text = `${i + 1}. ${item.description}`;
        if (item.assignee) text += ` _(${item.assignee})_`;
        if (item.deadline) text += ` — due ${item.deadline}`;
        return text;
      })
      .join('\n');

    const blocks = [
      {
        type: 'header',
        text: { type: 'plain_text', text: `Meeting Summary: ${meeting.title}` },
      },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: meeting.summary.substring(0, 2900) },
      },
    ];

    if (meeting.actionItems.length > 0) {
      blocks.push({
        type: 'header',
        text: { type: 'plain_text', text: 'Action Items' },
      });
      blocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: actionItemsText.substring(0, 2900) },
      });
    }

    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blocks }),
    });
  }

  async sendEmail(sendgridApiKey: string, to: string[], meeting: {
    title: string;
    summary: string;
    actionItems: { description: string; assignee?: string; deadline?: string }[];
    dashboardUrl?: string;
  }): Promise<void> {
    const actionItemsHtml = meeting.actionItems
      .map((item) => {
        let row = `<tr><td style="padding:8px;border:1px solid #ddd">${item.description}</td>`;
        row += `<td style="padding:8px;border:1px solid #ddd">${item.assignee || '—'}</td>`;
        row += `<td style="padding:8px;border:1px solid #ddd">${item.deadline || '—'}</td></tr>`;
        return row;
      })
      .join('');

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <h2 style="color:#1a73e8">Meeting Summary: ${meeting.title}</h2>
        <div style="margin:16px 0;line-height:1.6">${meeting.summary.replace(/\n/g, '<br>')}</div>
        ${meeting.actionItems.length > 0 ? `
          <h3>Action Items</h3>
          <table style="border-collapse:collapse;width:100%">
            <tr style="background:#f5f5f5">
              <th style="padding:8px;border:1px solid #ddd;text-align:left">Task</th>
              <th style="padding:8px;border:1px solid #ddd;text-align:left">Assignee</th>
              <th style="padding:8px;border:1px solid #ddd;text-align:left">Deadline</th>
            </tr>
            ${actionItemsHtml}
          </table>
        ` : ''}
        ${meeting.dashboardUrl ? `<p style="margin-top:16px"><a href="${meeting.dashboardUrl}" style="color:#1a73e8">View full transcript in dashboard</a></p>` : ''}
      </div>
    `;

    await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sendgridApiKey}`,
      },
      body: JSON.stringify({
        personalizations: [{ to: to.map((email) => ({ email })) }],
        from: { email: 'noreply@meet-assistant.local', name: 'Meeting Assistant' },
        subject: `Meeting Summary: ${meeting.title}`,
        content: [{ type: 'text/html', value: html }],
      }),
    });
  }
}

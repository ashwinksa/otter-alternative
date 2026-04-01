import type { Meeting, ActionItem } from '@google-meet-assistant/types';

const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions';

export class AIProcessor {
  private apiKey: string;
  private model: string;

  constructor(apiKey: string, model: string = 'anthropic/claude-sonnet-4') {
    this.apiKey = apiKey;
    this.model = model;
  }

  private async chat(systemPrompt: string, userPrompt: string): Promise<string> {
    const response = await fetch(OPENROUTER_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
        'HTTP-Referer': 'https://google-meet-assistant.local',
        'X-Title': 'Google Meet Assistant',
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.3,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`OpenRouter API error: ${response.status} - ${error}`);
    }

    const result = await response.json();
    return result.choices[0]?.message?.content || '';
  }

  async generateSummary(transcript: string, title: string): Promise<string> {
    const systemPrompt = `You are a meeting summary assistant. Generate a clear, concise summary of the meeting in 3-5 paragraphs. Focus on the key topics discussed, decisions made, and outcomes.`;

    const userPrompt = `Meeting: "${title}"\n\nTranscript:\n${transcript}`;

    return this.chat(systemPrompt, userPrompt);
  }

  async extractAgenda(transcript: string, title: string): Promise<string[]> {
    const systemPrompt = `You are a meeting analysis assistant. Extract the agenda/topics discussed in the meeting. Return a JSON array of strings, each being a topic that was discussed. Order them chronologically as they appeared in the meeting. Return ONLY the JSON array, no other text.`;

    const userPrompt = `Meeting: "${title}"\n\nTranscript:\n${transcript}`;

    const result = await this.chat(systemPrompt, userPrompt);
    try {
      return JSON.parse(result);
    } catch {
      // Try to extract JSON from markdown code block
      const match = result.match(/\[[\s\S]*?\]/);
      return match ? JSON.parse(match[0]) : [result];
    }
  }

  async extractActionItems(
    transcript: string,
    title: string,
    participants: string[]
  ): Promise<ActionItem[]> {
    const systemPrompt = `You are a meeting analysis assistant. Extract action items from the meeting transcript. For each action item, identify:
- description: what needs to be done
- assignee: who is responsible (match to participant names if possible: ${participants.join(', ')})
- deadline: when it's due (if mentioned, otherwise null)
- priority: "high", "medium", or "low" based on urgency/importance discussed

Return a JSON array of objects with these fields. Return ONLY the JSON array, no other text.`;

    const userPrompt = `Meeting: "${title}"\n\nTranscript:\n${transcript}`;

    const result = await this.chat(systemPrompt, userPrompt);
    try {
      const items = JSON.parse(result);
      return items.map((item: any) => ({
        description: item.description || '',
        assignee: item.assignee || undefined,
        deadline: item.deadline || undefined,
        priority: item.priority || 'medium',
        completed: false,
      }));
    } catch {
      const match = result.match(/\[[\s\S]*?\]/);
      if (match) {
        const items = JSON.parse(match[0]);
        return items.map((item: any) => ({
          description: item.description || '',
          assignee: item.assignee || undefined,
          deadline: item.deadline || undefined,
          priority: item.priority || 'medium',
          completed: false,
        }));
      }
      return [];
    }
  }

  async extractKeyDecisions(transcript: string, title: string): Promise<string[]> {
    const systemPrompt = `You are a meeting analysis assistant. Extract key decisions that were made during the meeting. Return a JSON array of strings, each being a decision. Return ONLY the JSON array, no other text.`;

    const userPrompt = `Meeting: "${title}"\n\nTranscript:\n${transcript}`;

    const result = await this.chat(systemPrompt, userPrompt);
    try {
      return JSON.parse(result);
    } catch {
      const match = result.match(/\[[\s\S]*?\]/);
      return match ? JSON.parse(match[0]) : [];
    }
  }

  async extractFollowUps(transcript: string, title: string): Promise<string[]> {
    const systemPrompt = `You are a meeting analysis assistant. Extract follow-up items — questions left unanswered, topics deferred to future meetings, or items that need further discussion. Return a JSON array of strings. Return ONLY the JSON array, no other text.`;

    const userPrompt = `Meeting: "${title}"\n\nTranscript:\n${transcript}`;

    const result = await this.chat(systemPrompt, userPrompt);
    try {
      return JSON.parse(result);
    } catch {
      const match = result.match(/\[[\s\S]*?\]/);
      return match ? JSON.parse(match[0]) : [];
    }
  }

  async processFullMeeting(
    transcript: string,
    title: string,
    participants: string[]
  ): Promise<{
    summary: string;
    agenda: string[];
    actionItems: ActionItem[];
    keyDecisions: string[];
    followUps: string[];
  }> {
    // Run all extractions in parallel for speed
    const [summary, agenda, actionItems, keyDecisions, followUps] = await Promise.all([
      this.generateSummary(transcript, title),
      this.extractAgenda(transcript, title),
      this.extractActionItems(transcript, title, participants),
      this.extractKeyDecisions(transcript, title),
      this.extractFollowUps(transcript, title),
    ]);

    return { summary, agenda, actionItems, keyDecisions, followUps };
  }
}

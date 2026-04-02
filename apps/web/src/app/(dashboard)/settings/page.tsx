'use client';

import { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Select } from '@/components/ui/select';
import { Save, Bot, Brain, Bell, Key } from 'lucide-react';

type KeySource = 'db' | 'env' | 'none';

interface KeySources {
  openRouterApiKey: KeySource;
  recallApiKey: KeySource;
  whisperApiKey: KeySource;
  sendgridApiKey: KeySource;
}

interface Settings {
  botMode: 'puppeteer' | 'recall';
  botName: string;
  openRouterApiKey: string;
  openRouterModel: string;
  recallApiKey: string;
  whisperApiKey: string;
  slackWebhookUrl: string;
  sendgridApiKey: string;
  notifySlack: boolean;
  notifyEmail: boolean;
  keySources?: KeySources;
}

const defaultSettings: Settings = {
  botMode: 'puppeteer',
  botName: 'Meeting Assistant',
  openRouterApiKey: '',
  openRouterModel: 'anthropic/claude-sonnet-4',
  recallApiKey: '',
  whisperApiKey: '',
  slackWebhookUrl: '',
  sendgridApiKey: '',
  notifySlack: false,
  notifyEmail: false,
};

const modelOptions = [
  { label: 'Claude Sonnet 4', value: 'anthropic/claude-sonnet-4' },
  { label: 'Claude Haiku 4.5', value: 'anthropic/claude-haiku-4-5-20251001' },
  { label: 'Claude Opus 4.6', value: 'anthropic/claude-opus-4-6' },
  { label: 'GPT-4o', value: 'openai/gpt-4o' },
  { label: 'GPT-4o Mini', value: 'openai/gpt-4o-mini' },
  { label: 'Llama 3.1 70B', value: 'meta-llama/llama-3.1-70b-instruct' },
  { label: 'Mistral Large', value: 'mistralai/mistral-large-latest' },
];

function EnvBadge({ source }: { source?: KeySource }) {
  if (source !== 'env') return null;
  return (
    <span className="ml-2 inline-flex items-center rounded-md bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700 ring-1 ring-inset ring-blue-600/20 dark:bg-blue-900/30 dark:text-blue-300 dark:ring-blue-500/30">
      from .env
    </span>
  );
}

export default function SettingsPage() {
  const { data: session } = useSession();
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!session) return;
    fetch('/api/settings')
      .then((r) => r.json())
      .then((data) => {
        if (data && !data.error) {
          setSettings({ ...defaultSettings, ...data });
        }
      })
      .catch(console.error);
  }, [session]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const { keySources, ...payload } = settings;
      await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      console.error('Failed to save settings:', err);
    }
    setSaving(false);
  };

  const update = (key: keyof Settings, value: any) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Settings</h2>
          <p className="text-muted-foreground">
            Configure your meeting assistant
          </p>
        </div>
        <Button onClick={handleSave} disabled={saving}>
          <Save className="mr-2 h-4 w-4" />
          {saved ? 'Saved!' : saving ? 'Saving...' : 'Save Changes'}
        </Button>
      </div>

      {/* Bot Configuration */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bot className="h-5 w-5" />
            Bot Configuration
          </CardTitle>
          <CardDescription>
            Choose how the bot joins your meetings
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label>Bot Mode</Label>
            <div className="flex gap-3">
              <button
                onClick={() => update('botMode', 'puppeteer')}
                className={`flex-1 rounded-md border p-4 text-left transition-colors ${
                  settings.botMode === 'puppeteer'
                    ? 'border-primary bg-primary/5'
                    : 'hover:bg-accent'
                }`}
              >
                <p className="font-medium text-sm">Puppeteer (Self-hosted)</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Headless browser joins meetings. Free but may break with Google UI updates.
                </p>
              </button>
              <button
                onClick={() => update('botMode', 'recall')}
                className={`flex-1 rounded-md border p-4 text-left transition-colors ${
                  settings.botMode === 'recall'
                    ? 'border-primary bg-primary/5'
                    : 'hover:bg-accent'
                }`}
              >
                <p className="font-medium text-sm">Recall.ai (Managed)</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Reliable managed service. ~$0.50/hour per meeting.
                </p>
              </button>
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="botName">Bot Display Name</Label>
            <Input
              id="botName"
              value={settings.botName}
              onChange={(e) => update('botName', e.target.value)}
              placeholder="Meeting Assistant"
            />
          </div>
        </CardContent>
      </Card>

      {/* AI Configuration */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Brain className="h-5 w-5" />
            AI Configuration
          </CardTitle>
          <CardDescription>
            Configure AI model and API keys for transcription and analysis
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="model">AI Model (via OpenRouter)</Label>
            <Select
              id="model"
              value={settings.openRouterModel}
              onChange={(e) => update('openRouterModel', e.target.value)}
              options={modelOptions}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="openRouterKey">OpenRouter API Key<EnvBadge source={settings.keySources?.openRouterApiKey} /></Label>
            <Input
              id="openRouterKey"
              type="password"
              value={settings.openRouterApiKey}
              onChange={(e) => update('openRouterApiKey', e.target.value)}
              placeholder="sk-or-..."
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="whisperKey">OpenAI API Key (for Whisper)<EnvBadge source={settings.keySources?.whisperApiKey} /></Label>
            <Input
              id="whisperKey"
              type="password"
              value={settings.whisperApiKey}
              onChange={(e) => update('whisperApiKey', e.target.value)}
              placeholder="sk-..."
            />
          </div>
          {settings.botMode === 'recall' && (
            <div className="space-y-2">
              <Label htmlFor="recallKey">Recall.ai API Key<EnvBadge source={settings.keySources?.recallApiKey} /></Label>
              <Input
                id="recallKey"
                type="password"
                value={settings.recallApiKey}
                onChange={(e) => update('recallApiKey', e.target.value)}
                placeholder="recall-..."
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Notifications */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bell className="h-5 w-5" />
            Notifications
          </CardTitle>
          <CardDescription>
            Configure how you receive meeting summaries
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <Label>Slack Notifications</Label>
              <p className="text-xs text-muted-foreground">
                Post meeting summaries to a Slack channel
              </p>
            </div>
            <Switch
              checked={settings.notifySlack}
              onCheckedChange={(v) => update('notifySlack', v)}
            />
          </div>
          {settings.notifySlack && (
            <div className="space-y-2">
              <Label htmlFor="slackUrl">Slack Webhook URL</Label>
              <Input
                id="slackUrl"
                value={settings.slackWebhookUrl}
                onChange={(e) => update('slackWebhookUrl', e.target.value)}
                placeholder="https://hooks.slack.com/services/..."
              />
            </div>
          )}
          <div className="flex items-center justify-between">
            <div>
              <Label>Email Notifications</Label>
              <p className="text-xs text-muted-foreground">
                Email meeting summaries to participants
              </p>
            </div>
            <Switch
              checked={settings.notifyEmail}
              onCheckedChange={(v) => update('notifyEmail', v)}
            />
          </div>
          {settings.notifyEmail && (
            <div className="space-y-2">
              <Label htmlFor="sendgridKey">SendGrid API Key<EnvBadge source={settings.keySources?.sendgridApiKey} /></Label>
              <Input
                id="sendgridKey"
                type="password"
                value={settings.sendgridApiKey}
                onChange={(e) => update('sendgridApiKey', e.target.value)}
                placeholder="SG...."
              />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

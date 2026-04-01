import type { AudioChunk, TranscriptChunk } from '@google-meet-assistant/types';

const WHISPER_API_URL = 'https://api.openai.com/v1/audio/transcriptions';

export class TranscriptionService {
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  async transcribeChunk(chunk: AudioChunk): Promise<TranscriptChunk[]> {
    const formData = new FormData();

    // Create a Blob from the audio buffer
    const blob = new Blob([new Uint8Array(chunk.data)], { type: 'audio/wav' });
    formData.append('file', blob, 'audio.wav');
    formData.append('model', 'whisper-1');
    formData.append('response_format', 'verbose_json');
    formData.append('timestamp_granularities[]', 'word');
    formData.append('timestamp_granularities[]', 'segment');

    const response = await fetch(WHISPER_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: formData,
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Whisper API error: ${response.status} - ${error}`);
    }

    const result = await response.json();

    // Map Whisper segments to our TranscriptChunk format
    const segments = result.segments || [];
    return segments.map((segment: any) => ({
      text: segment.text.trim(),
      speaker: 'Unknown', // Whisper doesn't do diarization by default
      startTime: chunk.startTime + (segment.start || 0),
      endTime: chunk.startTime + (segment.end || 0),
      confidence: segment.avg_logprob ? Math.exp(segment.avg_logprob) : 0.8,
    }));
  }

  async transcribeFullAudio(audioBuffer: Buffer): Promise<TranscriptChunk[]> {
    const chunk: AudioChunk = {
      data: audioBuffer,
      startTime: 0,
      endTime: 0,
      format: 'wav',
    };
    return this.transcribeChunk(chunk);
  }
}

export const config = {
  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
  },
  mongodb: {
    uri: process.env.MONGODB_URI || 'mongodb://localhost:27017/google-meet-assistant',
  },
  whisper: {
    apiKey: process.env.WHISPER_API_KEY || '',
  },
  openRouter: {
    apiKey: process.env.OPENROUTER_API_KEY || '',
    model: process.env.OPENROUTER_MODEL || 'anthropic/claude-sonnet-4',
  },
  recall: {
    apiKey: process.env.RECALL_API_KEY || '',
  },
};

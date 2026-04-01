import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@google-meet-assistant/db', '@google-meet-assistant/types'],
};

export default nextConfig;

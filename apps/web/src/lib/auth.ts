import type { NextAuthOptions } from 'next-auth';
import GoogleProvider from 'next-auth/providers/google';
import fs from 'node:fs';
import path from 'node:path';
import { connectDB, UserModel } from '@google-meet-assistant/db';

const loadEnvFile = (filePath: string) => {
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, 'utf8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const separatorIndex = trimmed.indexOf('=');
    if (separatorIndex === -1) continue;

    const key = trimmed.slice(0, separatorIndex).trim();
    const rawValue = trimmed.slice(separatorIndex + 1).trim();
    const value = rawValue.replace(/^['"]|['"]$/g, '');

    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
};

loadEnvFile(path.resolve(process.cwd(), '.env.local'));
loadEnvFile(path.resolve(process.cwd(), '.env'));
loadEnvFile(path.resolve(process.cwd(), '../../.env.local'));
loadEnvFile(path.resolve(process.cwd(), '../../.env'));

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET;

if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !NEXTAUTH_SECRET) {
  throw new Error(
    'Missing required auth env vars: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, NEXTAUTH_SECRET'
  );
}

type AppToken = {
  accessToken?: string;
  refreshToken?: string;
  accessTokenExpires?: number;
  error?: 'RefreshAccessTokenError';
  sub?: string;
};

const refreshGoogleAccessToken = async (token: AppToken): Promise<AppToken> => {
  if (!token.refreshToken) {
    return { ...token, error: 'RefreshAccessTokenError' };
  }

  try {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        grant_type: 'refresh_token',
        refresh_token: token.refreshToken,
      }),
    });

    const refreshedTokens = await response.json();

    if (!response.ok || !refreshedTokens.access_token) {
      throw new Error('Failed to refresh access token');
    }

    return {
      ...token,
      accessToken: refreshedTokens.access_token,
      accessTokenExpires: Date.now() + refreshedTokens.expires_in * 1000,
      refreshToken: refreshedTokens.refresh_token ?? token.refreshToken,
      error: undefined,
    };
  } catch (error) {
    console.error('Failed to refresh Google access token', error);
    return {
      ...token,
      error: 'RefreshAccessTokenError',
    };
  }
};

export const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({
      clientId: GOOGLE_CLIENT_ID,
      clientSecret: GOOGLE_CLIENT_SECRET,
      authorization: {
        params: {
          scope:
            'openid email profile https://www.googleapis.com/auth/calendar.readonly',
          access_type: 'offline',
          prompt: 'consent',
        },
      },
    }),
  ],
  callbacks: {
    async signIn({ user, account }) {
      if (!account) return false;

      await connectDB();

      const updatePayload: Record<string, string | null | undefined> = {
        email: user.email,
        name: user.name,
        avatar: user.image,
        googleAccessToken: account.access_token,
      };

      if (account.refresh_token) {
        updatePayload.googleRefreshToken = account.refresh_token;
      }

      await UserModel.findOneAndUpdate({ email: user.email }, updatePayload, {
        upsert: true,
        new: true,
      });

      return true;
    },
    async jwt({ token, account }) {
      const appToken = token as AppToken;

      if (account) {
        appToken.accessToken = account.access_token;
        appToken.refreshToken = account.refresh_token ?? appToken.refreshToken;

        // `expires_at` from Google is in seconds.
        appToken.accessTokenExpires = account.expires_at
          ? account.expires_at * 1000
          : Date.now() + 50 * 60 * 1000;

        return appToken;
      }

      if (appToken.accessToken && appToken.accessTokenExpires && Date.now() < appToken.accessTokenExpires) {
        return appToken;
      }

      return refreshGoogleAccessToken(appToken);
    },
    async session({ session, token }) {
      const appToken = token as AppToken;

      (session as any).accessToken = appToken.accessToken;
      (session as any).userId = appToken.sub;
      (session as any).error = appToken.error;
      return session;
    },
  },
  secret: NEXTAUTH_SECRET,
};

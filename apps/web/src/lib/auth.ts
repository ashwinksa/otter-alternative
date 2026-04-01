import type { NextAuthOptions } from 'next-auth';
import GoogleProvider from 'next-auth/providers/google';
import { connectDB, UserModel } from '@google-meet-assistant/db';

export const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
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

      await UserModel.findOneAndUpdate(
        { email: user.email },
        {
          email: user.email,
          name: user.name,
          avatar: user.image,
          googleAccessToken: account.access_token,
          googleRefreshToken: account.refresh_token,
        },
        { upsert: true, new: true }
      );

      return true;
    },
    async jwt({ token, account }) {
      if (account) {
        token.accessToken = account.access_token;
        token.refreshToken = account.refresh_token;
      }
      return token;
    },
    async session({ session, token }) {
      (session as any).accessToken = token.accessToken;
      (session as any).userId = token.sub;
      return session;
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
};

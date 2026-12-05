'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { isSupabaseClientConfigured, supabase } from '../lib/supabaseClient';
import { authService, type AuthUserProfile, type UserRole } from '../services/authService';
import {
  disablePushOnCurrentDevice,
  getCurrentBrowserPushSubscription,
} from '../services/pushNotifications';

interface AuthContextValue {
  isConfigured: boolean;
  isLoading: boolean;
  isAuthenticated: boolean;
  session: Session | null;
  profile: AuthUserProfile | null;
  role: UserRole;
  accessToken: string | null;
  refreshAuth: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<AuthUserProfile | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(isSupabaseClientConfigured);
  const activeUserIdRef = useRef<string | null>(null);

  const loadSessionProfile = useCallback(async () => {
    if (!supabase) {
      setSession(null);
      setProfile(null);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    try {
      const { session: activeSession, user } = await authService.getSession();
      setSession(activeSession);
      if (user) {
        activeUserIdRef.current = user.id;
        const userProfile = await authService.getUserProfile(user);
        setProfile(userProfile);
      } else {
        activeUserIdRef.current = null;
        setProfile(null);
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSessionProfile();

    if (!supabase) return;
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      const nextUserId = nextSession?.user?.id || null;
      if (
        activeUserIdRef.current &&
        nextUserId &&
        activeUserIdRef.current !== nextUserId
      ) {
        // Account changed in same browser: clear prior user's browser PushSubscription cleanly
        getCurrentBrowserPushSubscription()
          .then((sub) => (sub ? sub.unsubscribe() : false))
          .catch(() => false);
      }
      activeUserIdRef.current = nextUserId;
      setSession(nextSession);
      if (nextSession?.user) {
        authService.getUserProfile(nextSession.user).then(setProfile).catch(() => setProfile(null));
      } else {
        setProfile(null);
      }
      setIsLoading(false);
    });

    return () => {
      listener.subscription.unsubscribe();
    };
  }, [loadSessionProfile]);

  const signOut = useCallback(async () => {
    const token = session?.access_token || null;
    if (token) {
      await Promise.allSettled([
        disablePushOnCurrentDevice({ accessToken: token, roleScope: 'customer' }),
        disablePushOnCurrentDevice({ accessToken: token, roleScope: 'admin' }),
      ]);
    } else {
      await getCurrentBrowserPushSubscription()
        .then((sub) => (sub ? sub.unsubscribe() : false))
        .catch(() => false);
    }
    await authService.logout();
    activeUserIdRef.current = null;
    setSession(null);
    setProfile(null);
  }, [session]);

  const value = useMemo<AuthContextValue>(
    () => ({
      isConfigured: isSupabaseClientConfigured,
      isLoading,
      isAuthenticated: Boolean(session && profile),
      session,
      profile,
      role: profile?.role || 'guest',
      accessToken: session?.access_token || null,
      refreshAuth: loadSessionProfile,
      signOut,
    }),
    [isLoading, session, profile, loadSessionProfile, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}

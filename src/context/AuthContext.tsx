'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { isSupabaseClientConfigured, supabase } from '../lib/supabaseClient';
import { authService, type AuthUserProfile, type UserRole } from '../services/authService';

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
        const userProfile = await authService.getUserProfile(user);
        setProfile(userProfile);
      } else {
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
    await authService.logout();
    setSession(null);
    setProfile(null);
  }, []);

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

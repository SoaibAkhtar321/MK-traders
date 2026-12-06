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
  const activeRoleRef = useRef<UserRole>('guest');

  const clearLocalBrowserPushSubscription = useCallback(() => {
    return getCurrentBrowserPushSubscription()
      .then((sub) => (sub ? sub.unsubscribe() : false))
      .catch(() => false);
  }, []);

  const syncProfileWithRoleTransition = useCallback(
    async (user: NonNullable<Session['user']>, accessToken?: string | null) => {
      const userProfile = await authService.getUserProfile(user);
      const prevRole = activeRoleRef.current;
      const nextRole: UserRole = userProfile?.role || 'customer';
      activeRoleRef.current = nextRole;
      setProfile(userProfile);

      // F8: If the same signed-in user lost admin privileges, deactivate their admin-scoped
      // server push subscription without destroying their customer browser subscription.
      const wasAdmin = prevRole === 'admin' || prevRole === 'super_admin';
      const isNowAdmin = nextRole === 'admin' || nextRole === 'super_admin';
      if (wasAdmin && !isNowAdmin && accessToken) {
        const currentSub = await getCurrentBrowserPushSubscription().catch(() => null);
        if (currentSub?.endpoint) {
          await disablePushOnCurrentDevice({
            accessToken,
            roleScope: 'admin',
            fallbackEndpoint: currentSub.endpoint,
            skipLocalUnsubscribe: true,
          }).catch(() => null);
        }
      }
      return userProfile;
    },
    [],
  );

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
        if (activeUserIdRef.current && activeUserIdRef.current !== user.id) {
          await clearLocalBrowserPushSubscription();
        }
        activeUserIdRef.current = user.id;
        await syncProfileWithRoleTransition(user, activeSession?.access_token);
      } else {
        // F8: No active authenticated session (including after session expiry while tab was closed)
        // — clear any orphaned browser PushSubscription so prior account notifications cannot persist.
        await clearLocalBrowserPushSubscription();
        activeUserIdRef.current = null;
        activeRoleRef.current = 'guest';
        setProfile(null);
      }
    } finally {
      setIsLoading(false);
    }
  }, [clearLocalBrowserPushSubscription, syncProfileWithRoleTransition]);

  useEffect(() => {
    loadSessionProfile();

    if (!supabase) return;
    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      const nextUserId = nextSession?.user?.id || null;
      const prevUserId = activeUserIdRef.current;
      const isSignedOutOrExpired =
        event === 'SIGNED_OUT' || (Boolean(prevUserId) && !nextUserId);
      const isAccountSwitched =
        Boolean(prevUserId) && Boolean(nextUserId) && prevUserId !== nextUserId;

      if (isSignedOutOrExpired || isAccountSwitched) {
        // F8: Forced logout, session expiry, or account switch in same browser —
        // always clear the browser PushSubscription immediately.
        void clearLocalBrowserPushSubscription();
      }

      if (isSignedOutOrExpired || isAccountSwitched) {
        activeRoleRef.current = 'guest';
      }
      activeUserIdRef.current = nextUserId;
      setSession(nextSession);
      if (nextSession?.user) {
        syncProfileWithRoleTransition(nextSession.user, nextSession.access_token).catch(() => {
          activeRoleRef.current = 'guest';
          setProfile(null);
        });
      } else {
        activeRoleRef.current = 'guest';
        setProfile(null);
      }
      setIsLoading(false);
    });

    return () => {
      listener.subscription.unsubscribe();
    };
  }, [clearLocalBrowserPushSubscription, loadSessionProfile, syncProfileWithRoleTransition]);

  const signOut = useCallback(async () => {
    const token = session?.access_token || null;
    const currentSub = await getCurrentBrowserPushSubscription().catch(() => null);
    const currentEndpoint = currentSub?.endpoint || null;

    if (token && currentEndpoint) {
      // Read endpoint once before unsubscribing so BOTH customer and admin server DELETEs receive it.
      await Promise.allSettled([
        disablePushOnCurrentDevice({
          accessToken: token,
          roleScope: 'customer',
          fallbackEndpoint: currentEndpoint,
          skipLocalUnsubscribe: true,
        }),
        disablePushOnCurrentDevice({
          accessToken: token,
          roleScope: 'admin',
          fallbackEndpoint: currentEndpoint,
          skipLocalUnsubscribe: true,
        }),
      ]);
    }
    if (currentSub) {
      await currentSub.unsubscribe().catch(() => false);
    }

    await authService.logout();
    activeUserIdRef.current = null;
    activeRoleRef.current = 'guest';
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

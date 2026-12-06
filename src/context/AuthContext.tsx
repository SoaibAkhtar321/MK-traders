'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { isSupabaseClientConfigured, supabase } from '../lib/supabaseClient';
import { authService, type AuthUserProfile, type UserRole } from '../services/authService';
import {
  cleanupPushOnAccountSwitch,
  clearStoredPushOwnerUserId,
  disablePushOnCurrentDevice,
  getCurrentBrowserPushSubscription,
  getStoredPushOwnerUserId,
  relinquishForeignBrowserPushEndpoint,
  setStoredPushOwnerUserId,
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
  const pushSyncChainRef = useRef<Promise<void>>(Promise.resolve());

  const enqueuePushSync = useCallback((task: () => Promise<void>): Promise<void> => {
    const next = pushSyncChainRef.current.then(task, task);
    pushSyncChainRef.current = next.catch((err) => {
      console.error('[push] Auth push cleanup task failed:', err);
    });
    return next;
  }, []);

  const clearLocalBrowserPushSubscription = useCallback(async () => {
    try {
      const sub = await getCurrentBrowserPushSubscription();
      if (sub) {
        const unsubscribed = await sub.unsubscribe();
        if (!unsubscribed) {
          console.error('[push] Failed to unsubscribe orphaned browser push subscription.');
          return false;
        }
      }
      clearStoredPushOwnerUserId();
      return true;
    } catch (err) {
      console.error('[push] Error clearing local browser push subscription:', err);
      return false;
    }
  }, []);

  const reconcilePushIdentity = useCallback(
    async (
      nextUserId: string | null,
      accessToken?: string | null,
      forceClear = false,
    ): Promise<void> => {
      await enqueuePushSync(async () => {
        const prevMemUserId = activeUserIdRef.current;
        const storedOwnerId = getStoredPushOwnerUserId();
        const priorOwnerId = prevMemUserId || storedOwnerId;

        if (!nextUserId || forceClear) {
          await clearLocalBrowserPushSubscription();
          activeUserIdRef.current = null;
          activeRoleRef.current = 'guest';
          return;
        }

        // D3: Detect account switch both in-memory AND across hard reloads / OAuth callbacks.
        if (priorOwnerId && priorOwnerId !== nextUserId) {
          const cleanupRes = await cleanupPushOnAccountSwitch({ accessToken });
          if (!cleanupRes.ok) {
            console.error('[push] Account-switch push cleanup completed with errors:', cleanupRes.error);
          }
          activeRoleRef.current = 'guest';
          activeUserIdRef.current = nextUserId;
          return;
        }

        // Same-account reload OR first load on a browser with an existing PushSubscription:
        // Never unsubscribe unnecessarily for the same user, but verify ownership if no stored
        // owner ID existed yet (e.g. legacy browser before persistent owner tracking).
        const currentSub = await getCurrentBrowserPushSubscription();
        if (currentSub) {
          if (!priorOwnerId && accessToken) {
            const relRes = await relinquishForeignBrowserPushEndpoint({
              accessToken,
              endpoint: currentSub.endpoint,
            });
            if (relRes.ok && relRes.relinquished) {
              // Endpoint belonged to a different account before persistent tracking existed —
              // clear locally and never auto-subscribe the new account.
              const unsubOk = await currentSub.unsubscribe().catch(() => false);
              if (unsubOk) {
                clearStoredPushOwnerUserId();
              } else {
                console.error('[push] Failed to unsubscribe relinquished legacy push endpoint.');
              }
            } else if (relRes.ok) {
              setStoredPushOwnerUserId(nextUserId);
            }
          } else {
            setStoredPushOwnerUserId(nextUserId);
          }
        }

        activeUserIdRef.current = nextUserId;
      });
    },
    [clearLocalBrowserPushSubscription, enqueuePushSync],
  );

  const syncProfileWithRoleTransition = useCallback(
    async (user: NonNullable<Session['user']>, accessToken?: string | null) => {
      const userProfile = await authService.getUserProfile(user);
      const prevRole = activeRoleRef.current;
      const nextRole: UserRole = userProfile?.role || 'customer';
      activeRoleRef.current = nextRole;
      setProfile(userProfile);

      // F8 + D4: If the same signed-in user lost admin privileges, deactivate their admin-scoped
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
        await reconcilePushIdentity(user.id, activeSession?.access_token);
        await syncProfileWithRoleTransition(user, activeSession?.access_token);
      } else {
        // F8 + D3: No active authenticated session (including after session expiry while tab was closed)
        // — clear any orphaned browser PushSubscription so prior account notifications cannot persist.
        await reconcilePushIdentity(null, null, true);
        setProfile(null);
      }
    } finally {
      setIsLoading(false);
    }
  }, [reconcilePushIdentity, syncProfileWithRoleTransition]);

  useEffect(() => {
    void loadSessionProfile();

    if (!supabase) return;
    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      const nextUserId = nextSession?.user?.id || null;
      const isSignedOutOrExpired =
        event === 'SIGNED_OUT' || !nextUserId;

      setSession(nextSession);

      void reconcilePushIdentity(
        nextUserId,
        nextSession?.access_token,
        isSignedOutOrExpired,
      ).then(() => {
        if (nextSession?.user) {
          return syncProfileWithRoleTransition(nextSession.user, nextSession.access_token).catch(() => {
            activeRoleRef.current = 'guest';
            setProfile(null);
          });
        }
        activeRoleRef.current = 'guest';
        setProfile(null);
        return undefined;
      });
      setIsLoading(false);
    });

    return () => {
      listener.subscription.unsubscribe();
    };
  }, [loadSessionProfile, reconcilePushIdentity, syncProfileWithRoleTransition]);

  const signOut = useCallback(async () => {
    await enqueuePushSync(async () => {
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
        const unsubOk = await currentSub.unsubscribe().catch(() => false);
        if (!unsubOk) {
          console.error('[push] Failed to unsubscribe local browser push during sign-out.');
        }
      }
      clearStoredPushOwnerUserId();
    });

    await authService.logout();
    activeUserIdRef.current = null;
    activeRoleRef.current = 'guest';
    setSession(null);
    setProfile(null);
  }, [enqueuePushSync, session]);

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

export function useOptionalAuth(): AuthContextValue | undefined {
  return useContext(AuthContext);
}

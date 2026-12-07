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
  getPendingPushRelinquishment,
  getStoredPushOwnerUserId,
  relinquishForeignBrowserPushEndpoint,
  retryPendingPushRelinquishment,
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
  pushCleanupError: string | null;
  retryPushCleanup: () => Promise<boolean>;
  refreshAuth: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function isOAuthCallbackInProgress(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const pathname = window.location.pathname || '';
    if (pathname.startsWith('/auth/callback')) return true;
    const search = window.location.search || '';
    if (search && new URLSearchParams(search).has('code')) return true;
    const hash = window.location.hash || '';
    if (hash.includes('access_token=') || hash.includes('refresh_token=')) return true;
    return false;
  } catch {
    return false;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<AuthUserProfile | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(isSupabaseClientConfigured);
  const [pushCleanupError, setPushCleanupError] = useState<string | null>(() => {
    const pending = getPendingPushRelinquishment();
    return pending
      ? pending.lastError ||
          'Previous account push notification cleanup did not complete on the server. Retry cleanup to ensure notifications from the prior account are detached.'
      : null;
  });
  const activeUserIdRef = useRef<string | null>(null);
  const activeRoleRef = useRef<UserRole>('guest');
  const hasConfirmedAuthenticatedUserRef = useRef<boolean>(false);
  const authTransitionSeqRef = useRef<number>(0);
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

        // D3 + N5: Detect account switch both in-memory AND across hard reloads / OAuth callbacks.
        if (priorOwnerId && priorOwnerId !== nextUserId) {
          const cleanupRes = await cleanupPushOnAccountSwitch({ accessToken });
          if (!cleanupRes.ok) {
            const msg =
              cleanupRes.error ||
              'Could not complete server push cleanup for the previous account. Retry cleanup to ensure the prior account is detached.';
            console.error('[push] Account-switch push cleanup completed with errors:', msg);
            setPushCleanupError(msg);
          } else {
            setPushCleanupError(null);
          }
          activeRoleRef.current = 'guest';
          activeUserIdRef.current = nextUserId;
          return;
        }

        // N5: Automatically retry any previously failed account-switch server relinquishment
        // once an authenticated session is available, without auto-subscribing the new account.
        if (accessToken && getPendingPushRelinquishment()) {
          const retryRes = await retryPendingPushRelinquishment({ accessToken });
          if (retryRes.ok) {
            setPushCleanupError(null);
          } else if (retryRes.pending) {
            setPushCleanupError(
              retryRes.error ||
                'Previous account push notification cleanup is still pending. Please retry cleanup.',
            );
          }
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

  const retryPushCleanup = useCallback(async (): Promise<boolean> => {
    const token = session?.access_token || null;
    if (!token) {
      setPushCleanupError('Sign in to retry server push cleanup for the previous account.');
      return false;
    }

    let succeeded = false;
    await enqueuePushSync(async () => {
      const retryRes = await retryPendingPushRelinquishment({ accessToken: token });
      if (retryRes.ok) {
        setPushCleanupError(null);
        succeeded = true;
      } else {
        setPushCleanupError(
          retryRes.error ||
            'Could not complete server push cleanup for the previous account. Please try again.',
        );
        succeeded = false;
      }
    });
    return succeeded;
  }, [enqueuePushSync, session]);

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

    const loadSeq = ++authTransitionSeqRef.current;
    setIsLoading(true);
    try {
      const { session: activeSession, user } = await authService.getSession();
      // N4: Ignore stale getSession() completion if a newer authoritative auth state change arrived.
      if (authTransitionSeqRef.current !== loadSeq) {
        return;
      }

      setSession(activeSession);
      if (user) {
        hasConfirmedAuthenticatedUserRef.current = true;
        await reconcilePushIdentity(user.id, activeSession?.access_token, false);
        if (authTransitionSeqRef.current !== loadSeq) return;
        await syncProfileWithRoleTransition(user, activeSession?.access_token);
      } else if (isOAuthCallbackInProgress()) {
        // N4: Do not destroy browser push subscriptions while an OAuth code/token callback is still exchanging.
        setProfile(null);
      } else {
        // F8 + D3 + N4: Confirmed unauthenticated initial session (e.g. session expired while tab was closed)
        // — clear any orphaned browser PushSubscription so prior account notifications cannot persist.
        hasConfirmedAuthenticatedUserRef.current = false;
        await reconcilePushIdentity(null, null, true);
        setProfile(null);
      }
    } finally {
      if (authTransitionSeqRef.current === loadSeq) {
        setIsLoading(false);
      }
    }
  }, [reconcilePushIdentity, syncProfileWithRoleTransition]);

  useEffect(() => {
    void loadSessionProfile();

    if (!supabase) return;
    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      const nextUserId = nextSession?.user?.id || null;

      if (nextUserId) {
        authTransitionSeqRef.current += 1;
        hasConfirmedAuthenticatedUserRef.current = true;
        setSession(nextSession);

        void reconcilePushIdentity(
          nextUserId,
          nextSession?.access_token,
          false,
        ).then(() => {
          if (nextSession?.user) {
            return syncProfileWithRoleTransition(nextSession.user, nextSession.access_token).catch(() => {
              activeRoleRef.current = 'guest';
              setProfile(null);
            });
          }
          return undefined;
        });
        setIsLoading(false);
        return;
      }

      // N4: Distinguish confirmed sign-out / confirmed session expiry from transient null sessions
      // (such as INITIAL_SESSION(null) before storage hydration or OAuth exchange).
      const isConfirmedSignOutOrExpiry =
        event === 'SIGNED_OUT' ||
        (event === 'TOKEN_REFRESHED' && hasConfirmedAuthenticatedUserRef.current);

      if (!isConfirmedSignOutOrExpiry) {
        // Transient null event: never destroy the browser PushSubscription or owner marker.
        // Authoritative loadSessionProfile() or a subsequent auth event will settle state cleanly.
        return;
      }

      authTransitionSeqRef.current += 1;
      hasConfirmedAuthenticatedUserRef.current = false;
      setSession(null);

      void reconcilePushIdentity(null, null, true).then(() => {
        activeRoleRef.current = 'guest';
        setProfile(null);
      });
      setIsLoading(false);
    });

    return () => {
      listener.subscription.unsubscribe();
    };
  }, [loadSessionProfile, reconcilePushIdentity, syncProfileWithRoleTransition]);

  const signOut = useCallback(async () => {
    authTransitionSeqRef.current += 1;
    hasConfirmedAuthenticatedUserRef.current = false;

    const token = session?.access_token || null;
    const wasAdmin = activeRoleRef.current === 'admin' || activeRoleRef.current === 'super_admin';

    await enqueuePushSync(async () => {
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

    await authService.logout({ revokeAdminToken: wasAdmin ? token : null });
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
      pushCleanupError,
      retryPushCleanup,
      refreshAuth: loadSessionProfile,
      signOut,
    }),
    [isLoading, session, profile, pushCleanupError, retryPushCleanup, loadSessionProfile, signOut],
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

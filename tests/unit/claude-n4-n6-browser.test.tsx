// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';

type AuthCallback = (event: string, session: Session | null) => void;

const mocks = vi.hoisted(() => ({
  authCallback: null as AuthCallback | null,
  getSession: vi.fn(),
  getUserProfile: vi.fn(),
  logout: vi.fn(),
}));

vi.mock('../../src/lib/supabaseClient', () => ({
  isSupabaseClientConfigured: true,
  supabase: {
    auth: {
      onAuthStateChange: vi.fn((cb: AuthCallback) => {
        mocks.authCallback = cb;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
    },
  },
}));

vi.mock('../../src/services/authService', () => ({
  authService: {
    getSession: (...args: unknown[]) => mocks.getSession(...args),
    getUserProfile: (...args: unknown[]) => mocks.getUserProfile(...args),
    logout: (...args: unknown[]) => mocks.logout(...args),
  },
}));

import { AuthProvider, useAuth } from '../../src/context/AuthContext';
import { PushNotificationsCard } from '../../src/components/PushNotificationsCard';
import {
  PUSH_OWNER_STORAGE_KEY,
  PUSH_PENDING_RELINQUISH_STORAGE_KEY,
  cleanupPushOnAccountSwitch,
  disablePushOnCurrentDevice,
  getPendingPushRelinquishment,
  getStoredPushOwnerUserId,
  retryPendingPushRelinquishment,
  setStoredPushOwnerUserId,
} from '../../src/services/pushNotifications';

function makeSession(userId: string, token: string): Session {
  return {
    access_token: token,
    refresh_token: `ref-${userId}`,
    token_type: 'bearer',
    expires_in: 3600,
    user: { id: userId, email: `${userId}@example.com` },
  } as unknown as Session;
}

function installBrowserPushMock(endpoint: string | null) {
  let activeEndpoint = endpoint;
  const unsubscribeSpy = vi.fn(async () => {
    activeEndpoint = null;
    return true;
  });

  const makeSub = () =>
    activeEndpoint
      ? ({
          endpoint: activeEndpoint,
          unsubscribe: unsubscribeSpy,
          toJSON: () => ({
            endpoint: activeEndpoint,
            keys: { p256dh: 'p256dh-test', auth: 'auth-test' },
          }),
        } as unknown as PushSubscription)
      : null;

  const registration = {
    pushManager: {
      getSubscription: vi.fn(async () => makeSub()),
      subscribe: vi.fn(async () => makeSub()),
    },
  };

  Object.defineProperty(window, 'isSecureContext', {
    configurable: true,
    value: true,
  });
  Object.defineProperty(window, 'PushManager', {
    configurable: true,
    value: function PushManager() {},
  });
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: {
      permission: 'granted',
      requestPermission: vi.fn(async () => 'granted'),
    },
  });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: vi.fn(async () => registration),
      register: vi.fn(async () => registration),
      ready: Promise.resolve(registration),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });

  return {
    unsubscribeSpy,
    getActiveEndpoint: () => activeEndpoint,
  };
}

describe('N4, N5, N6 — Browser Auth & Push Cleanup Remediation', () => {
  let latestAuth: ReturnType<typeof useAuth> | null = null;

  function AuthHarness() {
    latestAuth = useAuth();
    return null;
  }

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', '/account');
    mocks.authCallback = null;
    latestAuth = null;
    mocks.logout.mockResolvedValue(undefined);
    mocks.getUserProfile.mockImplementation(async (user: { id: string; email?: string }) => ({
      id: user.id,
      email: user.email || `${user.id}@example.com`,
      fullName: `User ${user.id}`,
      role: 'customer',
    }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  describe('N4 — Transient null-session protection in AuthContext', () => {
    it('does NOT destroy browser push subscription on transient INITIAL_SESSION(null) before Account A restores', async () => {
      const endpoint = 'https://fcm.googleapis.com/fcm/send/n4-transient-sub';
      const { unsubscribeSpy, getActiveEndpoint } = installBrowserPushMock(endpoint);
      setStoredPushOwnerUserId('user-a');

      let resolveSession!: (val: { session: Session | null; user: Session['user'] | null }) => void;
      mocks.getSession.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveSession = resolve;
          }),
      );

      render(
        <AuthProvider>
          <AuthHarness />
        </AuthProvider>,
      );

      // Supabase emits transient INITIAL_SESSION(null) before storage/session hydration finishes
      await act(async () => {
        mocks.authCallback?.('INITIAL_SESSION', null);
      });

      expect(unsubscribeSpy).not.toHaveBeenCalled();
      expect(getActiveEndpoint()).toBe(endpoint);
      expect(getStoredPushOwnerUserId()).toBe('user-a');

      // Now authoritative getSession() resolves for the same Account A
      const sessionA = makeSession('user-a', 'tok-a');
      await act(async () => {
        resolveSession({ session: sessionA, user: sessionA.user });
      });

      await waitFor(() => expect(latestAuth?.profile?.id).toBe('user-a'));
      expect(unsubscribeSpy).not.toHaveBeenCalled();
      expect(getActiveEndpoint()).toBe(endpoint);
      expect(getStoredPushOwnerUserId()).toBe('user-a');
    });

    it('preserves push subscription during OAuth callback exchange and prevents stale getSession(null) from wiping SIGNED_IN(user-a)', async () => {
      const endpoint = 'https://fcm.googleapis.com/fcm/send/n4-oauth-race';
      const { unsubscribeSpy, getActiveEndpoint } = installBrowserPushMock(endpoint);
      setStoredPushOwnerUserId('user-a');
      window.history.replaceState({}, '', '/auth/callback?code=pkce_123');

      let resolveStaleGetSession!: (val: { session: null; user: null }) => void;
      mocks.getSession.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveStaleGetSession = resolve;
          }),
      );

      render(
        <AuthProvider>
          <AuthHarness />
        </AuthProvider>,
      );

      // SIGNED_IN arrives before stale getSession() resolves null
      await act(async () => {
        mocks.authCallback?.('SIGNED_IN', makeSession('user-a', 'tok-a-oauth'));
      });
      await waitFor(() => expect(latestAuth?.profile?.id).toBe('user-a'));

      // Stale initial getSession resolves null late — must NOT wipe user-a's push!
      await act(async () => {
        resolveStaleGetSession({ session: null, user: null });
      });

      expect(unsubscribeSpy).not.toHaveBeenCalled();
      expect(getActiveEndpoint()).toBe(endpoint);
      expect(getStoredPushOwnerUserId()).toBe('user-a');
    });

    it('still cleans up on confirmed sign-out (SIGNED_OUT) and on Account A -> Account B switch after transient INITIAL_SESSION(null)', async () => {
      const endpoint = 'https://fcm.googleapis.com/fcm/send/n4-switch-after-transient';
      const { unsubscribeSpy, getActiveEndpoint } = installBrowserPushMock(endpoint);
      setStoredPushOwnerUserId('user-a');

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ ok: true, relinquished: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      let resolveSession!: (val: { session: Session | null; user: Session['user'] | null }) => void;
      mocks.getSession.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveSession = resolve;
          }),
      );

      render(
        <AuthProvider>
          <AuthHarness />
        </AuthProvider>,
      );

      // Transient null arrives first -> MUST preserve owner marker so switch to B is still detected!
      await act(async () => {
        mocks.authCallback?.('INITIAL_SESSION', null);
      });
      expect(getStoredPushOwnerUserId()).toBe('user-a');
      expect(unsubscribeSpy).not.toHaveBeenCalled();

      // Account B signs in -> detects prior owner user-a and relinquishes on server + unsubscribes locally
      const sessionB = makeSession('user-b', 'tok-b');
      await act(async () => {
        mocks.authCallback?.('SIGNED_IN', sessionB);
        resolveSession({ session: sessionB, user: sessionB.user });
      });

      await waitFor(() => expect(unsubscribeSpy).toHaveBeenCalledTimes(1));
      expect(getActiveEndpoint()).toBeNull();
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/push/relinquish-device',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ endpoint }),
        }),
      );
    });
  });

  describe('N5 — Account-switch cleanup failure persistence, safe retry & UI feedback', () => {
    it('persists minimal pending endpoint on relinquishment failure (no tokens/secrets), does not claim success, retries on next auth, and clears once confirmed', async () => {
      const oldEndpoint = 'https://fcm.googleapis.com/fcm/send/n5-failed-relinquish';
      const { unsubscribeSpy } = installBrowserPushMock(oldEndpoint);
      setStoredPushOwnerUserId('user-a');

      // 1. Server fails with 503 during Account A -> Account B switch
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Temporary database outage' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const res = await cleanupPushOnAccountSwitch({ accessToken: 'tok-b-secret-jwt' });
      expect(res.ok).toBe(false);
      expect(res.relinquished).toBe(false);
      expect(res.pendingRetry).toBe(true);
      expect(res.unsubscribed).toBe(true);
      expect(unsubscribeSpy).toHaveBeenCalledTimes(1);

      // Verify minimal pending record stored with ZERO tokens or secrets
      const rawStored = window.localStorage.getItem(PUSH_PENDING_RELINQUISH_STORAGE_KEY);
      expect(rawStored).toBeTruthy();
      expect(rawStored).not.toContain('tok-b-secret-jwt');
      expect(rawStored).not.toContain('p256dh');
      const parsed = getPendingPushRelinquishment();
      expect(parsed).toMatchObject({
        endpoint: oldEndpoint,
        attempts: 1,
      });

      // 2. Retry fails again -> remains pending with incremented attempts
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Still unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const retryFail = await retryPendingPushRelinquishment({ accessToken: 'tok-b-2' });
      expect(retryFail.ok).toBe(false);
      expect(retryFail.pending).toBe(true);
      expect(getPendingPushRelinquishment()?.attempts).toBe(2);

      // 3. Retry succeeds on next authenticated session -> sends exact old endpoint and clears storage
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, relinquished: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const retryOk = await retryPendingPushRelinquishment({ accessToken: 'tok-b-3' });
      expect(retryOk.ok).toBe(true);
      expect(retryOk.pending).toBe(false);
      expect(retryOk.relinquished).toBe(true);
      expect(getPendingPushRelinquishment()).toBeNull();
      // Account B is NOT auto-subscribed
      expect(getStoredPushOwnerUserId()).toBeNull();

      // 4. Subsequent retry is an idempotent no-op
      const callsBefore = fetchSpy.mock.calls.length;
      const retryNoop = await retryPendingPushRelinquishment({ accessToken: 'tok-b-3' });
      expect(retryNoop).toEqual({ ok: true, pending: false, relinquished: false });
      expect(fetchSpy.mock.calls.length).toBe(callsBefore);
    });

    it('surfaces persistent account-switch cleanup failure in PushNotificationsCard with an actionable Retry Cleanup button', async () => {
      const oldEndpoint = 'https://fcm.googleapis.com/fcm/send/n5-ui-retry';
      installBrowserPushMock(oldEndpoint);
      setStoredPushOwnerUserId('user-a');

      let relinquishAttempt = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
        if (url === '/api/push/relinquish-device') {
          relinquishAttempt += 1;
          if (relinquishAttempt === 1) {
            return new Response(JSON.stringify({ error: 'Server cleanup temporarily unavailable' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ ok: true, relinquished: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url === '/api/push/config') {
          return new Response(JSON.stringify({ enabled: true, publicKey: 'pub-key' }), { status: 200 });
        }
        if (url === '/api/customer/push/subscriptions') {
          return new Response(JSON.stringify({ ok: true, enabled: true, subscriptions: [] }), { status: 200 });
        }
        if (url === '/api/customer/push/preferences') {
          return new Response(
            JSON.stringify({
              ok: true,
              preferences: { orderUpdates: true, paymentAlerts: true, shippingUpdates: true },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

      // Account B mounts after Account A owned the browser push endpoint
      const sessionB = makeSession('user-b', 'tok-b-ui');
      mocks.getSession.mockResolvedValue({ session: sessionB, user: sessionB.user });

      render(
        <AuthProvider>
          <AuthHarness />
          <PushNotificationsCard roleScope="customer" accessToken="tok-b-ui" userId="user-b" />
        </AuthProvider>,
      );

      // Alert banner and Retry Cleanup button become visible when initial relinquishment fails
      const alertBanner = await screen.findByTestId('push-cleanup-alert');
      expect(alertBanner.textContent).toContain('Server cleanup temporarily unavailable');
      expect(getPendingPushRelinquishment()?.endpoint).toBe(oldEndpoint);

      const retryBtn = screen.getByRole('button', { name: /retry cleanup/i });
      await act(async () => {
        fireEvent.click(retryBtn);
      });

      // After retry succeeds, alert disappears and pending storage is cleared
      await waitFor(() => {
        expect(screen.queryByTestId('push-cleanup-alert')).toBeNull();
      });
      expect(getPendingPushRelinquishment()).toBeNull();
      expect(relinquishAttempt).toBe(2);
    });
  });

  describe('N6 — Concurrent customer + admin scope-disable race safety', () => {
    it('unsubscribes locally cleanly when customer and admin disables overlap concurrently even if both DELETEs return stale remainingActiveScopes', async () => {
      const sharedEndpoint = 'https://fcm.googleapis.com/fcm/send/n6-concurrent-race';
      const { unsubscribeSpy, getActiveEndpoint } = installBrowserPushMock(sharedEndpoint);
      setStoredPushOwnerUserId('user-dual');

      let endpointScopesRechecks = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
        if (url.startsWith('/api/customer/push/subscriptions')) {
          // Simulate stale concurrent snapshot saying admin is still active
          return new Response(
            JSON.stringify({ ok: true, deletedCount: 1, remainingActiveScopes: ['admin'] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.startsWith('/api/admin/push/subscriptions')) {
          // Simulate stale concurrent snapshot saying customer is still active
          return new Response(
            JSON.stringify({ ok: true, deletedCount: 1, remainingActiveScopes: ['customer'] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.startsWith('/api/push/endpoint-scopes')) {
          endpointScopesRechecks += 1;
          // Authoritative post-quiesce server check confirms zero active scopes remain
          return new Response(
            JSON.stringify({ ok: true, remainingActiveScopes: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
      });

      const [custRes, adminRes] = await Promise.all([
        disablePushOnCurrentDevice({
          accessToken: 'tok-dual',
          roleScope: 'customer',
        }),
        disablePushOnCurrentDevice({
          accessToken: 'tok-dual',
          roleScope: 'admin',
        }),
      ]);

      expect(custRes.ok).toBe(true);
      expect(adminRes.ok).toBe(true);
      expect(endpointScopesRechecks).toBe(1);
      expect(unsubscribeSpy).toHaveBeenCalledTimes(1);
      expect(getActiveEndpoint()).toBeNull();
      expect(window.localStorage.getItem(PUSH_OWNER_STORAGE_KEY)).toBeNull();
      expect(custRes.localUnsubscribed || adminRes.localUnsubscribed).toBe(true);
    });

    it('does NOT unsubscribe locally when one concurrent disable fails and another valid scope remains active', async () => {
      const sharedEndpoint = 'https://fcm.googleapis.com/fcm/send/n6-partial-failure';
      const { unsubscribeSpy, getActiveEndpoint } = installBrowserPushMock(sharedEndpoint);
      setStoredPushOwnerUserId('user-dual');

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
        if (url.startsWith('/api/customer/push/subscriptions')) {
          return new Response(
            JSON.stringify({ ok: true, deletedCount: 1, remainingActiveScopes: ['admin'] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.startsWith('/api/admin/push/subscriptions')) {
          return new Response(
            JSON.stringify({ error: 'Temporary server error' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.startsWith('/api/push/endpoint-scopes')) {
          return new Response(
            JSON.stringify({ ok: true, remainingActiveScopes: ['admin'] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
      });

      const [custRes, adminRes] = await Promise.all([
        disablePushOnCurrentDevice({
          accessToken: 'tok-dual',
          roleScope: 'customer',
        }),
        disablePushOnCurrentDevice({
          accessToken: 'tok-dual',
          roleScope: 'admin',
        }),
      ]);

      expect(custRes.ok).toBe(true);
      expect(adminRes.ok).toBe(false);
      expect(unsubscribeSpy).not.toHaveBeenCalled();
      expect(getActiveEndpoint()).toBe(sharedEndpoint);
      expect(getStoredPushOwnerUserId()).toBe('user-dual');
    });
  });
});

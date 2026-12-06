// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';

type AuthCallback = (event: string, session: Session | null) => void;

const authMocks = vi.hoisted(() => ({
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
        authMocks.authCallback = cb;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
    },
  },
}));

vi.mock('../../src/services/authService', () => ({
  authService: {
    getSession: (...args: unknown[]) => authMocks.getSession(...args),
    getUserProfile: (...args: unknown[]) => authMocks.getUserProfile(...args),
    logout: (...args: unknown[]) => authMocks.logout(...args),
  },
}));

import { AuthProvider, useAuth } from '../../src/context/AuthContext';
import { PushNotificationsCard } from '../../src/components/PushNotificationsCard';
import {
  PUSH_OWNER_STORAGE_KEY,
  cleanupPushOnAccountSwitch,
  disableAllPushDevices,
  disablePushOnCurrentDevice,
  getStoredPushOwnerUserId,
  removePushSubscriptionById,
  setStoredPushOwnerUserId,
} from '../../src/services/pushNotifications';

function makeSession(userId: string, token = `tok-${userId}`): Session {
  return {
    access_token: token,
    refresh_token: `ref-${userId}`,
    token_type: 'bearer',
    expires_in: 3600,
    user: { id: userId, email: `${userId}@example.com` },
  } as unknown as Session;
}

function setupBrowserPushMock(endpoint: string | null) {
  let activeEndpoint = endpoint;
  const unsubscribe = vi.fn(async () => {
    activeEndpoint = null;
    return true;
  });

  const getSubscription = vi.fn(async () => {
    if (!activeEndpoint) return null;
    return {
      endpoint: activeEndpoint,
      unsubscribe,
      toJSON: () => ({
        endpoint: activeEndpoint,
        keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
      }),
    };
  });

  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(window, 'PushManager', { value: function PushManager() {}, configurable: true });
  Object.defineProperty(window, 'Notification', {
    value: {
      permission: 'granted',
      requestPermission: vi.fn(async () => 'granted'),
    },
    configurable: true,
  });
  Object.defineProperty(navigator, 'serviceWorker', {
    value: {
      getRegistration: vi.fn(async () => ({
        pushManager: { getSubscription },
      })),
      register: vi.fn(async () => ({
        pushManager: { getSubscription },
      })),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      ready: Promise.resolve({}),
    },
    configurable: true,
  });

  return {
    unsubscribe,
    getSubscription,
    getActiveEndpoint: () => activeEndpoint,
  };
}

describe('D3 — Persistent push owner identity across hard reloads, OAuth callbacks, and account switches', () => {
  const browserEp = 'https://fcm.googleapis.com/fcm/send/shared-browser-d3-ui';
  let latestAuth: ReturnType<typeof useAuth> | null = null;

  function Harness() {
    latestAuth = useAuth();
    return null;
  }

  beforeEach(() => {
    window.localStorage.clear();
    authMocks.authCallback = null;
    authMocks.logout.mockResolvedValue(undefined);
    latestAuth = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('Scenario 1: cleans up browser push and calls relinquish-device on A -> B switch without hard reload', async () => {
    const pushMock = setupBrowserPushMock(browserEp);
    setStoredPushOwnerUserId('user-a');

    const fetchCalls: Array<{ url: string; method: string; auth?: string; body?: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const headers = (init?.headers || {}) as Record<string, string>;
      fetchCalls.push({
        url,
        method: (init?.method || 'GET').toUpperCase(),
        auth: headers.Authorization,
        body: init?.body ? String(init.body) : undefined,
      });
      return new Response(JSON.stringify({ ok: true, relinquished: true }), { status: 200 });
    });

    authMocks.getSession.mockResolvedValue({
      session: makeSession('user-a', 'tok-a'),
      user: { id: 'user-a', email: 'a@example.com' },
    });
    authMocks.getUserProfile.mockResolvedValue({
      id: 'user-a',
      email: 'a@example.com',
      fullName: 'User A',
      role: 'customer',
    });

    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );
    await waitFor(() => expect(latestAuth?.profile?.id).toBe('user-a'));
    expect(pushMock.unsubscribe).not.toHaveBeenCalled();

    authMocks.getUserProfile.mockResolvedValueOnce({
      id: 'user-b',
      email: 'b@example.com',
      fullName: 'User B',
      role: 'customer',
    });

    await act(async () => {
      authMocks.authCallback?.('SIGNED_IN', makeSession('user-b', 'tok-b'));
    });

    await waitFor(() => expect(pushMock.unsubscribe).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(latestAuth?.profile?.id).toBe('user-b'));
    expect(getStoredPushOwnerUserId()).toBeNull();
    expect(
      fetchCalls.some(
        (c) =>
          c.url === '/api/push/relinquish-device' &&
          c.method === 'POST' &&
          c.auth === 'Bearer tok-b' &&
          c.body?.includes(browserEp),
      ),
    ).toBe(true);
    // Account B must NEVER be auto-subscribed
    expect(fetchCalls.some((c) => c.url.includes('/push/subscriptions') && c.method === 'POST')).toBe(
      false,
    );
  });

  it('Scenario 2: detects Account A -> hard reload / OAuth callback -> Account B using minimal localStorage owner ID (no tokens stored)', async () => {
    const pushMock = setupBrowserPushMock(browserEp);
    // Simulate persisted owner ID from Account A before browser closed / hard reload
    setStoredPushOwnerUserId('user-a');
    expect(window.localStorage.getItem(PUSH_OWNER_STORAGE_KEY)).toBe('user-a');
    expect(window.localStorage.length).toBe(1);

    const relinquishCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === '/api/push/relinquish-device') {
        relinquishCalls.push(String(init?.body || ''));
        return new Response(JSON.stringify({ ok: true, relinquished: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    // Fresh mount after hard reload / OAuth callback as Account B
    authMocks.getSession.mockResolvedValue({
      session: makeSession('user-b', 'tok-b-oauth'),
      user: { id: 'user-b', email: 'b@example.com' },
    });
    authMocks.getUserProfile.mockResolvedValue({
      id: 'user-b',
      email: 'b@example.com',
      fullName: 'User B',
      role: 'customer',
    });

    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    await waitFor(() => expect(pushMock.unsubscribe).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(latestAuth?.profile?.id).toBe('user-b'));
    expect(relinquishCalls).toHaveLength(1);
    expect(relinquishCalls[0]).toContain(browserEp);
    expect(getStoredPushOwnerUserId()).toBeNull();
  });

  it('Scenario 3: clears browser push on expired session followed by Account B login', async () => {
    const pushMock = setupBrowserPushMock(browserEp);
    setStoredPushOwnerUserId('user-a');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, relinquished: true }), { status: 200 }),
    );

    // Mount with expired session (null)
    authMocks.getSession.mockResolvedValueOnce({ session: null, user: null });

    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    await waitFor(() => expect(pushMock.unsubscribe).toHaveBeenCalledTimes(1));
    expect(getStoredPushOwnerUserId()).toBeNull();

    // Subsequently Account B signs in -> no auto-subscription
    authMocks.getUserProfile.mockResolvedValueOnce({
      id: 'user-b',
      email: 'b@example.com',
      fullName: 'User B',
      role: 'customer',
    });
    await act(async () => {
      authMocks.authCallback?.('SIGNED_IN', makeSession('user-b', 'tok-b'));
    });
    await waitFor(() => expect(latestAuth?.profile?.id).toBe('user-b'));
    expect(getStoredPushOwnerUserId()).toBeNull();
  });

  it('Scenario 4: normal signOut removes both scopes on server, unsubscribes locally, and clears stored owner ID', async () => {
    const pushMock = setupBrowserPushMock(browserEp);
    setStoredPushOwnerUserId('user-a');

    const deleteUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if ((init?.method || 'GET').toUpperCase() === 'DELETE') {
        deleteUrls.push(url);
      }
      return new Response(JSON.stringify({ ok: true, remainingActiveScopes: [] }), { status: 200 });
    });

    authMocks.getSession.mockResolvedValue({
      session: makeSession('user-a', 'tok-a'),
      user: { id: 'user-a', email: 'a@example.com' },
    });
    authMocks.getUserProfile.mockResolvedValue({
      id: 'user-a',
      email: 'a@example.com',
      fullName: 'User A',
      role: 'admin',
    });

    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );
    await waitFor(() => expect(latestAuth?.isAuthenticated).toBe(true));

    await act(async () => {
      await latestAuth?.signOut();
    });

    expect(deleteUrls.some((u) => u.startsWith('/api/customer/push/subscriptions?endpoint='))).toBe(true);
    expect(deleteUrls.some((u) => u.startsWith('/api/admin/push/subscriptions?endpoint='))).toBe(true);
    expect(pushMock.unsubscribe).toHaveBeenCalledTimes(1);
    expect(getStoredPushOwnerUserId()).toBeNull();
  });

  it('Scenario 5: same-account hard reload does NOT unnecessarily unsubscribe browser push', async () => {
    const pushMock = setupBrowserPushMock(browserEp);
    setStoredPushOwnerUserId('user-a');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, relinquished: false }), { status: 200 }),
    );

    authMocks.getSession.mockResolvedValue({
      session: makeSession('user-a', 'tok-a'),
      user: { id: 'user-a', email: 'a@example.com' },
    });
    authMocks.getUserProfile.mockResolvedValue({
      id: 'user-a',
      email: 'a@example.com',
      fullName: 'User A',
      role: 'customer',
    });

    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    await waitFor(() => expect(latestAuth?.profile?.id).toBe('user-a'));
    // Give microtasks time to flush
    await act(async () => {
      await Promise.resolve();
    });
    expect(pushMock.unsubscribe).not.toHaveBeenCalled();
    expect(getStoredPushOwnerUserId()).toBe('user-a');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Scenario 6: Account B does not inherit Account A preferences in PushNotificationsCard and is not auto-subscribed', async () => {
    setupBrowserPushMock(null);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const auth = ((init?.headers || {}) as Record<string, string>).Authorization;
      if (url === '/api/push/config') {
        return new Response(JSON.stringify({ enabled: true, publicKey: 'B'.repeat(87) }), { status: 200 });
      }
      if (url === '/api/customer/push/subscriptions') {
        return new Response(JSON.stringify({ ok: true, enabled: true, subscriptions: [] }), { status: 200 });
      }
      if (url === '/api/customer/push/preferences') {
        // Account A disabled orderUpdates; Account B has default true
        const prefs =
          auth === 'Bearer tok-a'
            ? { orderUpdates: false, paymentAlerts: false, shippingUpdates: true }
            : { orderUpdates: true, paymentAlerts: true, shippingUpdates: true };
        return new Response(JSON.stringify({ ok: true, preferences: prefs }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const { rerender } = render(
      <PushNotificationsCard accessToken="tok-a" roleScope="customer" userId="user-a" />,
    );

    await waitFor(() => {
      const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
      expect(checkboxes[0]?.checked).toBe(false);
    });

    // Switch to Account B
    rerender(<PushNotificationsCard accessToken="tok-b" roleScope="customer" userId="user-b" />);

    await waitFor(() => {
      const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
      expect(checkboxes[0]?.checked).toBe(true);
      expect(checkboxes[1]?.checked).toBe(true);
    });
  });

  it('Scenario 7: logs explicit error and reports ok=false when relinquish-device fails instead of silently claiming success', async () => {
    setupBrowserPushMock(browserEp);
    setStoredPushOwnerUserId('user-a');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Database unavailable' }), { status: 503 }),
    );

    const res = await cleanupPushOnAccountSwitch({ accessToken: 'tok-b' });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Database unavailable');
    expect(errorSpy).toHaveBeenCalled();
  });
});

describe('D4 — Multi-scope browser PushSubscription preservation across customer & admin scopes', () => {
  const sharedEp = 'https://fcm.googleapis.com/fcm/send/shared-dual-d4';
  const otherDeviceEp = 'https://updates.push.services.mozilla.com/wpush/v2/other-phone-d4';

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('Scenario 1: disabling customer scope while admin scope remains active does NOT unsubscribe browser PushSubscription', async () => {
    const pushMock = setupBrowserPushMock(sharedEp);
    setStoredPushOwnerUserId('dual-user');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          deletedCount: 1,
          deletedEndpoint: sharedEp,
          remainingActiveScopes: ['admin'],
        }),
        { status: 200 },
      ),
    );

    const res = await disablePushOnCurrentDevice({
      accessToken: 'tok-dual',
      roleScope: 'customer',
    });

    expect(res.ok).toBe(true);
    expect(res.localUnsubscribed).toBe(false);
    expect(res.remainingActiveScopes).toEqual(['admin']);
    expect(pushMock.unsubscribe).not.toHaveBeenCalled();
    expect(getStoredPushOwnerUserId()).toBe('dual-user');
  });

  it('Scenario 2: disabling admin scope while customer scope remains active does NOT unsubscribe browser PushSubscription', async () => {
    const pushMock = setupBrowserPushMock(sharedEp);
    setStoredPushOwnerUserId('dual-user');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          deletedCount: 1,
          deletedEndpoint: sharedEp,
          remainingActiveScopes: ['customer'],
        }),
        { status: 200 },
      ),
    );

    const res = await disablePushOnCurrentDevice({
      accessToken: 'tok-dual',
      roleScope: 'admin',
    });

    expect(res.ok).toBe(true);
    expect(res.localUnsubscribed).toBe(false);
    expect(res.remainingActiveScopes).toEqual(['customer']);
    expect(pushMock.unsubscribe).not.toHaveBeenCalled();
    expect(getStoredPushOwnerUserId()).toBe('dual-user');
  });

  it('Scenario 3: disabling the ONLY remaining active scope unsubscribes browser PushSubscription locally and clears owner ID', async () => {
    const pushMock = setupBrowserPushMock(sharedEp);
    setStoredPushOwnerUserId('dual-user');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          deletedCount: 1,
          deletedEndpoint: sharedEp,
          remainingActiveScopes: [],
        }),
        { status: 200 },
      ),
    );

    const res = await disablePushOnCurrentDevice({
      accessToken: 'tok-dual',
      roleScope: 'customer',
    });

    expect(res.ok).toBe(true);
    expect(res.localUnsubscribed).toBe(true);
    expect(res.remainingActiveScopes).toEqual([]);
    expect(pushMock.unsubscribe).toHaveBeenCalledTimes(1);
    expect(getStoredPushOwnerUserId()).toBeNull();
  });

  it('Scenario 4: removing a different device by ID preserves the current browser PushSubscription', async () => {
    const pushMock = setupBrowserPushMock(sharedEp);
    setStoredPushOwnerUserId('dual-user');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          deletedCount: 1,
          deletedEndpoint: otherDeviceEp,
          remainingActiveScopes: [],
        }),
        { status: 200 },
      ),
    );

    const res = await removePushSubscriptionById({
      accessToken: 'tok-dual',
      roleScope: 'customer',
      subscriptionId: 'sub-other-phone',
      endpointToUnsubscribeLocally: otherDeviceEp,
    });

    expect(res.ok).toBe(true);
    expect(res.localUnsubscribed).toBe(false);
    expect(pushMock.unsubscribe).not.toHaveBeenCalled();
    expect(getStoredPushOwnerUserId()).toBe('dual-user');
  });

  it('Scenario 5: disableAllPushDevices sends checkEndpoint, preserves local browser when other scope remains, and fails safe on API error', async () => {
    const pushMock = setupBrowserPushMock(sharedEp);
    setStoredPushOwnerUserId('dual-user');
    const seenUrls: string[] = [];

    // 5a: Admin scope still active -> preserve local browser
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      seenUrls.push(url);
      return new Response(
        JSON.stringify({ ok: true, deletedCount: 2, remainingActiveScopes: ['admin'] }),
        { status: 200 },
      );
    });

    const keepRes = await disableAllPushDevices({
      accessToken: 'tok-dual',
      roleScope: 'customer',
    });
    expect(seenUrls[0]).toContain(`checkEndpoint=${encodeURIComponent(sharedEp)}`);
    expect(keepRes.ok).toBe(true);
    expect(keepRes.localUnsubscribed).toBe(false);
    expect(pushMock.unsubscribe).not.toHaveBeenCalled();

    // 5b: Server returns 503 error -> do NOT unsubscribe locally
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Temporary failure' }), { status: 503 }),
    );
    const errRes = await disableAllPushDevices({
      accessToken: 'tok-dual',
      roleScope: 'admin',
    });
    expect(errRes.ok).toBe(false);
    expect(pushMock.unsubscribe).not.toHaveBeenCalled();

    // 5c: Admin disableAll succeeds with remainingActiveScopes: [] -> unsubscribe locally
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ ok: true, deletedCount: 1, remainingActiveScopes: [] }),
        { status: 200 },
      ),
    );
    const finalRes = await disableAllPushDevices({
      accessToken: 'tok-dual',
      roleScope: 'admin',
    });
    expect(finalRes.ok).toBe(true);
    expect(finalRes.localUnsubscribed).toBe(true);
    expect(pushMock.unsubscribe).toHaveBeenCalledTimes(1);
    expect(getStoredPushOwnerUserId()).toBeNull();
  });

  it('Scenario 6: PushNotificationsCard keeps browser subscription active when disabling customer scope while admin scope remains active', async () => {
    const pushMock = setupBrowserPushMock(sharedEp);
    setStoredPushOwnerUserId('dual-user');
    let customerSubscriptions = [
      {
        id: 'sub-cust-1',
        roleScope: 'customer',
        endpoint: sharedEp,
        deviceLabel: 'Current Laptop',
        userAgent: 'Chrome',
        isActive: true,
        lastSuccessAt: null,
        createdAt: new Date().toISOString(),
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url === '/api/push/config') {
        return new Response(JSON.stringify({ enabled: true, publicKey: 'B'.repeat(87) }), { status: 200 });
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
      if (url === '/api/customer/push/subscriptions' && method === 'GET') {
        return new Response(
          JSON.stringify({ ok: true, enabled: true, subscriptions: customerSubscriptions }),
          { status: 200 },
        );
      }
      if (url.startsWith('/api/customer/push/subscriptions?endpoint=') && method === 'DELETE') {
        customerSubscriptions = [];
        return new Response(
          JSON.stringify({
            ok: true,
            deletedCount: 1,
            deletedEndpoint: sharedEp,
            remainingActiveScopes: ['admin'],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    render(
      <PushNotificationsCard accessToken="tok-dual" roleScope="customer" userId="dual-user" />,
    );

    const disableBtn = await screen.findByRole('button', { name: /Disable on This Device/i });
    fireEvent.click(disableBtn);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Enable Push Notifications/i })).toBeTruthy();
    });
    // Browser PushSubscription MUST still be intact because admin scope remained active!
    expect(pushMock.unsubscribe).not.toHaveBeenCalled();
    expect(pushMock.getActiveEndpoint()).toBe(sharedEp);
  });
});

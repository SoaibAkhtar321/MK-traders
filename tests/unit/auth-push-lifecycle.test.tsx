// @vitest-environment jsdom
import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';

type AuthCallback = (event: string, session: Session | null) => void;

const mocks = vi.hoisted(() => ({
  authCallback: null as AuthCallback | null,
  getSession: vi.fn(),
  getUserProfile: vi.fn(),
  logout: vi.fn(),
  getCurrentBrowserPushSubscription: vi.fn(),
  disablePushOnCurrentDevice: vi.fn(),
  relinquishForeignBrowserPushEndpoint: vi.fn(),
  cleanupPushOnAccountSwitch: vi.fn(),
  storedOwnerId: null as string | null,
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

vi.mock('../../src/services/pushNotifications', () => ({
  getCurrentBrowserPushSubscription: (...args: unknown[]) =>
    mocks.getCurrentBrowserPushSubscription(...args),
  disablePushOnCurrentDevice: (...args: unknown[]) => mocks.disablePushOnCurrentDevice(...args),
  relinquishForeignBrowserPushEndpoint: (...args: unknown[]) =>
    mocks.relinquishForeignBrowserPushEndpoint(...args),
  cleanupPushOnAccountSwitch: (...args: unknown[]) => mocks.cleanupPushOnAccountSwitch(...args),
  getPendingPushRelinquishment: () => null,
  retryPendingPushRelinquishment: async () => ({
    ok: true,
    pending: false,
    relinquished: false,
  }),
  getStoredPushOwnerUserId: () => mocks.storedOwnerId,
  setStoredPushOwnerUserId: (id: string | null | undefined) => {
    mocks.storedOwnerId = id ? id.trim() : null;
  },
  clearStoredPushOwnerUserId: () => {
    mocks.storedOwnerId = null;
  },
}));

import { AuthProvider, useAuth } from '../../src/context/AuthContext';

function makeSession(userId: string, token = 'tok-1'): Session {
  return {
    access_token: token,
    refresh_token: 'ref-1',
    token_type: 'bearer',
    expires_in: 3600,
    user: { id: userId, email: `${userId}@example.com` },
  } as unknown as Session;
}

describe('F8 — AuthContext push subscription lifecycle cleanup', () => {
  let unsubscribeSpy: ReturnType<typeof vi.fn>;
  let latestAuth: ReturnType<typeof useAuth> | null = null;

  function Harness() {
    latestAuth = useAuth();
    return null;
  }

  beforeEach(() => {
    mocks.authCallback = null;
    mocks.storedOwnerId = null;
    latestAuth = null;
    unsubscribeSpy = vi.fn(async () => true);
    mocks.getCurrentBrowserPushSubscription.mockResolvedValue({
      endpoint: 'https://fcm.googleapis.com/fcm/send/browser-sub-f8',
      unsubscribe: unsubscribeSpy,
    });
    mocks.disablePushOnCurrentDevice.mockResolvedValue({ ok: true, localUnsubscribed: false });
    mocks.relinquishForeignBrowserPushEndpoint.mockResolvedValue({ ok: true, relinquished: false });
    mocks.cleanupPushOnAccountSwitch.mockImplementation(async () => {
      const sub = await mocks.getCurrentBrowserPushSubscription();
      if (sub) await sub.unsubscribe();
      mocks.storedOwnerId = null;
      return { ok: true, unsubscribed: true, relinquished: true };
    });
    mocks.logout.mockResolvedValue(undefined);
    mocks.getSession.mockResolvedValue({
      session: makeSession('user-a', 'tok-a'),
      user: { id: 'user-a', email: 'a@example.com' },
    });
    mocks.getUserProfile.mockResolvedValue({
      id: 'user-a',
      email: 'a@example.com',
      fullName: 'User A',
      role: 'customer',
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('unsubscribes browser push on forced logout (SIGNED_OUT) and session expiry (null session)', async () => {
    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    await waitFor(() => expect(latestAuth?.isAuthenticated).toBe(true));
    expect(unsubscribeSpy).not.toHaveBeenCalled();

    // 1. Forced logout / remote session revocation
    await act(async () => {
      mocks.authCallback?.('SIGNED_OUT', null);
    });
    await waitFor(() => expect(unsubscribeSpy).toHaveBeenCalledTimes(1));

    // Re-authenticate user A, then simulate silent session expiry (TOKEN_REFRESHED -> null)
    await act(async () => {
      mocks.authCallback?.('SIGNED_IN', makeSession('user-a', 'tok-a2'));
    });
    await waitFor(() => expect(latestAuth?.isAuthenticated).toBe(true));

    await act(async () => {
      mocks.authCallback?.('TOKEN_REFRESHED', null);
    });
    await waitFor(() => expect(unsubscribeSpy).toHaveBeenCalledTimes(2));
  });

  it('unsubscribes browser push on account switch (User A -> User B)', async () => {
    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    await waitFor(() => expect(latestAuth?.profile?.id).toBe('user-a'));

    mocks.getUserProfile.mockResolvedValueOnce({
      id: 'user-b',
      email: 'b@example.com',
      fullName: 'User B',
      role: 'customer',
    });

    await act(async () => {
      mocks.authCallback?.('SIGNED_IN', makeSession('user-b', 'tok-b'));
    });

    await waitFor(() => expect(unsubscribeSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(latestAuth?.profile?.id).toBe('user-b'));
  });

  it('clears orphaned browser push when mounting after session expiry (no active session)', async () => {
    mocks.getSession.mockResolvedValueOnce({ session: null, user: null });

    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    await waitFor(() => expect(unsubscribeSpy).toHaveBeenCalledTimes(1));
  });

  it('reads browser endpoint once on explicit signOut so BOTH customer & admin scopes are removed before unsubscribing', async () => {
    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    await waitFor(() => expect(latestAuth?.isAuthenticated).toBe(true));

    await act(async () => {
      await latestAuth?.signOut();
    });

    expect(mocks.disablePushOnCurrentDevice).toHaveBeenCalledWith({
      accessToken: 'tok-a',
      roleScope: 'customer',
      fallbackEndpoint: 'https://fcm.googleapis.com/fcm/send/browser-sub-f8',
      skipLocalUnsubscribe: true,
    });
    expect(mocks.disablePushOnCurrentDevice).toHaveBeenCalledWith({
      accessToken: 'tok-a',
      roleScope: 'admin',
      fallbackEndpoint: 'https://fcm.googleapis.com/fcm/send/browser-sub-f8',
      skipLocalUnsubscribe: true,
    });
    expect(unsubscribeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.logout).toHaveBeenCalledTimes(1);
  });

  it('deactivates admin scope without unsubscribing browser push when same user downgrades from admin to customer', async () => {
    mocks.getUserProfile.mockResolvedValueOnce({
      id: 'user-a',
      email: 'admin@example.com',
      fullName: 'Admin A',
      role: 'admin',
    });

    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>,
    );

    await waitFor(() => expect(latestAuth?.role).toBe('admin'));

    // Same user is demoted to customer on token refresh
    mocks.getUserProfile.mockResolvedValueOnce({
      id: 'user-a',
      email: 'admin@example.com',
      fullName: 'Admin A',
      role: 'customer',
    });

    await act(async () => {
      mocks.authCallback?.('TOKEN_REFRESHED', makeSession('user-a', 'tok-a-demoted'));
    });

    await waitFor(() =>
      expect(mocks.disablePushOnCurrentDevice).toHaveBeenCalledWith({
        accessToken: 'tok-a-demoted',
        roleScope: 'admin',
        fallbackEndpoint: 'https://fcm.googleapis.com/fcm/send/browser-sub-f8',
        skipLocalUnsubscribe: true,
      }),
    );
    expect(unsubscribeSpy).not.toHaveBeenCalled();
  });
});

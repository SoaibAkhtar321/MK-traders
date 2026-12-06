import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import workerHandler from '../../worker/index';
import { processPushOutbox } from '../../worker/modules/push';
import { resetRuntimeState } from '../../worker/lib/state';
import type { Env } from '../../worker/types';

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

const TEST_SERVICE_ROLE_KEY = 'sb_secret_service_role_key_must_never_be_logged_987654321';
let TEST_VAPID_PUBLIC = '';
let TEST_VAPID_PRIVATE = '';
let TEST_SUB_P256DH = '';
let TEST_SUB_AUTH = '';

function makeSupabasePushEnv(): Env {
  return {
    SUPABASE_URL: 'https://test-project.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key-test',
    SUPABASE_SERVICE_ROLE_KEY: TEST_SERVICE_ROLE_KEY,
    VAPID_PUBLIC_KEY: TEST_VAPID_PUBLIC,
    VAPID_PRIVATE_KEY: TEST_VAPID_PRIVATE,
    VAPID_SUBJECT: 'mailto:alerts@mktraders.in',
    SITE_URL: 'https://mktraders.in',
    ENABLE_SANDBOX_PAYMENTS: 'false',
  } as unknown as Env;
}

function getRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

beforeAll(async () => {
  const vapidPair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const vapidJwk = await crypto.subtle.exportKey('jwk', vapidPair.privateKey);
  const vapidRawPub = new Uint8Array(await crypto.subtle.exportKey('raw', vapidPair.publicKey));
  TEST_VAPID_PUBLIC = toBase64Url(vapidRawPub);
  TEST_VAPID_PRIVATE = String(vapidJwk.d || '');

  const subPair = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )) as CryptoKeyPair;
  TEST_SUB_P256DH = toBase64Url(
    new Uint8Array(await crypto.subtle.exportKey('raw', subPair.publicKey)),
  );
  TEST_SUB_AUTH = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
});

beforeEach(() => {
  resetRuntimeState();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('F1 — processPushOutbox claim RPC failure observability & cron logging', () => {
  const userId = '00000000-0000-0000-0000-000000000701';
  const endpoint = 'https://fcm.googleapis.com/fcm/send/f1-test-device-1';

  it('processes claimed rows cleanly without setting claimFailed on a successful claim', async () => {
    const env = makeSupabasePushEnv();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = getRequestUrl(input);
      if (url.includes('/rest/v1/rpc/claim_due_push_outbox')) {
        return new Response(
          JSON.stringify([
            {
              id: 'outbox-f1-ok',
              event_key: 'evt:f1:ok',
              audience: 'customer',
              target_user_id: userId,
              order_number: 'MKT-F1-001',
              event_type: 'order_confirmed',
              title: 'Order Confirmed',
              body: 'Your order is confirmed.',
              target_url: '/account',
              tag: 'order-f1-ok',
              attempt_count: 1,
              max_attempts: 5,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/push_subscriptions')) {
        return new Response(
          JSON.stringify([
            {
              id: 'sub-f1-1',
              user_id: userId,
              role_scope: 'customer',
              endpoint,
              p256dh: TEST_SUB_P256DH,
              auth: TEST_SUB_AUTH,
              device_label: 'Chrome Desktop',
              user_agent: 'Chrome',
              is_active: true,
              last_success_at: null,
              last_error_at: null,
              last_error: null,
              failure_count: 0,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/push_outbox_deliveries')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/push_outbox')) {
        return new Response(null, { status: 204 });
      }
      if (url === endpoint) {
        return new Response('', { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const summary = await processPushOutbox(env, 10);
    expect(summary).toEqual({
      processed: 1,
      sent: 1,
      partial: 0,
      retried: 0,
      failed: 0,
      skipped: 0,
    });
    expect(summary.claimFailed).toBeUndefined();
    expect(summary.claimError).toBeUndefined();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('returns a clean idle summary without claimFailed when claim_due_push_outbox returns an empty queue', async () => {
    const env = makeSupabasePushEnv();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = getRequestUrl(input);
      if (url.includes('/rest/v1/rpc/claim_due_push_outbox')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const summary = await processPushOutbox(env, 10);
    expect(summary).toEqual({
      processed: 0,
      sent: 0,
      partial: 0,
      retried: 0,
      failed: 0,
      skipped: 0,
    });
    expect(summary.claimFailed).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('surfaces RPC error responses explicitly without retry loops or secret leakage', async () => {
    const env = makeSupabasePushEnv();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    let claimCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = getRequestUrl(input);
      if (url.includes('/rest/v1/rpc/claim_due_push_outbox')) {
        claimCalls += 1;
        return new Response(
          JSON.stringify({
            code: '42702',
            message: 'column reference "attempt_count" is ambiguous',
            details: `leaked Authorization: Bearer ${TEST_SERVICE_ROLE_KEY}`,
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const summary = await processPushOutbox(env, 10);
    expect(claimCalls).toBe(1);
    expect(summary.claimFailed).toBe(true);
    expect(summary.claimStatus).toBe(400);
    expect(summary.claimErrorCode).toBe('42702');
    expect(summary.claimError).toContain('400');
    expect(summary.claimError).toContain('42702');
    expect(summary.processed).toBe(0);

    expect(errorSpy).toHaveBeenCalledWith('[push] claim_due_push_outbox RPC failed', {
      status: 400,
      code: '42702',
    });

    const serializedLogs = JSON.stringify(errorSpy.mock.calls) + String(summary.claimError);
    expect(serializedLogs).not.toContain(TEST_SERVICE_ROLE_KEY);
    expect(serializedLogs).not.toContain(TEST_VAPID_PRIVATE);
    expect(serializedLogs).not.toContain('Bearer');
    expect(serializedLogs).not.toContain('Authorization');
  });

  it('surfaces network/transport failures explicitly without retry loops or secret leakage', async () => {
    const env = makeSupabasePushEnv();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    let claimCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = getRequestUrl(input);
      if (url.includes('/rest/v1/rpc/claim_due_push_outbox')) {
        claimCalls += 1;
        throw new Error(`ECONNRESET Authorization: Bearer ${TEST_SERVICE_ROLE_KEY}`);
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const summary = await processPushOutbox(env, 10);
    expect(claimCalls).toBe(1);
    expect(summary.claimFailed).toBe(true);
    expect(summary.claimStatus).toBe(0);
    expect(summary.claimError).toBeTruthy();
    expect(summary.processed).toBe(0);

    expect(errorSpy).toHaveBeenCalledWith('[push] claim_due_push_outbox transport failure', {
      status: 0,
    });

    const serializedLogs = JSON.stringify(errorSpy.mock.calls) + String(summary.claimError);
    expect(serializedLogs).not.toContain(TEST_SERVICE_ROLE_KEY);
    expect(serializedLogs).not.toContain(TEST_VAPID_PRIVATE);
    expect(serializedLogs).not.toContain('Bearer');
    expect(serializedLogs).not.toContain('Authorization');
  });

  it('logs push outbox claim failure in scheduled cron handler without reporting an idle run or leaking secrets', async () => {
    const env = makeSupabasePushEnv();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    let claimCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = getRequestUrl(input);
      if (url.includes('/rest/v1/rpc/claim_due_push_outbox')) {
        claimCalls += 1;
        return new Response(
          JSON.stringify({
            code: '42702',
            message: 'column reference "attempt_count" is ambiguous',
            hint: `secret=${TEST_SERVICE_ROLE_KEY}`,
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      // Healthy empty responses for reconcilePendingPayments & processEmailOutbox
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const pendingTasks: Array<Promise<unknown>> = [];
    await workerHandler.scheduled(
      { cron: '*/5 * * * *', scheduledTime: Date.now() },
      env,
      {
        waitUntil(promise: Promise<unknown>) {
          pendingTasks.push(promise);
        },
      },
    );
    await Promise.all(pendingTasks);

    expect(claimCalls).toBe(1);

    // Explicit cron error log
    const cronErr = errorSpy.mock.calls.find(
      (call) => call[0] === '[cron] push outbox claim failed',
    );
    expect(cronErr).toBeTruthy();
    expect(cronErr?.[1]).toMatchObject({
      cron: '*/5 * * * *',
      claimFailed: true,
      status: 400,
      code: '42702',
    });

    // Scheduled completion summary must NOT report a healthy idle all-zero run for push
    const cronComplete = infoSpy.mock.calls.find(
      (call) => call[0] === '[cron] scheduled flush complete',
    );
    expect(cronComplete).toBeTruthy();
    const payload = cronComplete?.[1] as { push?: Record<string, unknown> };
    expect(payload.push).toMatchObject({
      status: 'claim_failed',
      claimFailed: true,
      claimStatus: 400,
      claimErrorCode: '42702',
    });
    expect(payload.push?.processed).toBeUndefined();

    // Ensure zero leakage of keys, private VAPID keys, or Authorization headers anywhere in logs
    const allLogged = JSON.stringify([...errorSpy.mock.calls, ...infoSpy.mock.calls]);
    expect(allLogged).not.toContain(TEST_SERVICE_ROLE_KEY);
    expect(allLogged).not.toContain(TEST_VAPID_PRIVATE);
    expect(allLogged).not.toContain('Bearer');
    expect(allLogged).not.toContain('Authorization');
  });
});

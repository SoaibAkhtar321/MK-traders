import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import workerHandler from '../../worker/index';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import { isValidPushEndpointUrl, toBase64Url } from '../../worker/lib/webPush';
import { handleAdminRoutes } from '../../worker/modules/admin';
import { handleOrderRoutes } from '../../worker/modules/orders';
import {
  dispatchCustomerOrderPush,
  handlePushRoutes,
  processPushOutbox,
} from '../../worker/modules/push';
import type { Env } from '../../worker/types';

let TEST_VAPID_PUBLIC_KEY = '';
let TEST_VAPID_PRIVATE_KEY = '';
let TEST_SUB_P256DH = '';
let TEST_SUB_AUTH = '';

function makeFakeJwt(sub: string, email: string, aal: 'aal1' | 'aal2' = 'aal2'): string {
  const h = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = btoa(
    JSON.stringify({
      sub,
      email,
      aal,
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  );
  return `${h}.${p}.sig`;
}

function makePushEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    REQUIRE_ADMIN_MFA: 'false',
    VAPID_PUBLIC_KEY: TEST_VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: TEST_VAPID_PRIVATE_KEY,
    VAPID_SUBJECT: 'mailto:orders@mktraders.in',
    ...overrides,
  } as Env;
}

function getPushOutboxList() {
  return Array.from(runtimeState.pushOutbox.values());
}

describe('Web Push notifications hardening & lifecycle tests', () => {
  beforeAll(async () => {
    const vapidPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );
    const jwk = await crypto.subtle.exportKey('jwk', vapidPair.privateKey);
    const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', vapidPair.publicKey));
    TEST_VAPID_PUBLIC_KEY = toBase64Url(pubRaw);
    TEST_VAPID_PRIVATE_KEY = String(jwk.d || '');

    const subPair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    );
    TEST_SUB_P256DH = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', subPair.publicKey)));
    const authBytes = crypto.getRandomValues(new Uint8Array(16));
    TEST_SUB_AUTH = toBase64Url(authBytes);
  });

  afterEach(() => {
    resetRuntimeState();
    vi.restoreAllMocks();
  });

  it('enforces strict vendor endpoint allowlist & blocks SSRF hosts/ports/IPs', () => {
    expect(isValidPushEndpointUrl('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isValidPushEndpointUrl('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(isValidPushEndpointUrl('https://web.push.apple.com/QAAA-123')).toBe(true);
    expect(isValidPushEndpointUrl('https://wns2-bn2p.notify.windows.com/w/?token=123')).toBe(true);

    // Blocked hosts, protocols, ports, IPs
    expect(isValidPushEndpointUrl('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isValidPushEndpointUrl('https://fcm.googleapis.com:8443/fcm/send/abc')).toBe(false);
    expect(isValidPushEndpointUrl('https://localhost/push')).toBe(false);
    expect(isValidPushEndpointUrl('https://127.0.0.1/push')).toBe(false);
    expect(isValidPushEndpointUrl('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isValidPushEndpointUrl('https://[::1]/push')).toBe(false);
    expect(isValidPushEndpointUrl('https://attacker.example.com/collect')).toBe(false);
  });

  it('keeps outbox row pending for retry when subscription DB lookup fails (never false-skipped)', async () => {
    const env = makePushEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon',
      SUPABASE_SERVICE_ROLE_KEY: 'srv',
    });

    const insertedStatuses: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/rest/v1/push_notification_outbox') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as { status?: string };
        if (body.status) insertedStatuses.push(body.status);
        return new Response(
          JSON.stringify([
            {
              id: 'outbox-db-fail-1',
              attempt_count: 1,
              max_attempts: 5,
            },
          ]),
          { status: 201 },
        );
      }
      if (url.includes('/rest/v1/push_subscriptions')) {
        return new Response(JSON.stringify({ message: 'DB read timeout' }), { status: 503 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    await dispatchCustomerOrderPush(env, {
      event: 'order_placed',
      userId: '00000000-0000-0000-0000-000000000101',
      orderNumber: 'MKT-PUSH-DBERR-1',
    });

    expect(insertedStatuses.length).toBe(1);
    expect(insertedStatuses[0]).toBe('pending');
  });

  it('marks permanent 400 push rejection as "failed" (never "skipped")', async () => {
    const env = makePushEnv();
    const userId = '00000000-0000-0000-0000-000000000201';
    runtimeState.pushSubscriptions.push({
      id: 'sub-perm-fail',
      userId,
      roleScope: 'customer',
      endpoint: 'https://fcm.googleapis.com/fcm/send/perm-fail',
      p256dh: TEST_SUB_P256DH,
      auth: TEST_SUB_AUTH,
      deviceLabel: 'Chrome',
      userAgent: 'Chrome',
      isActive: true,
      lastSuccessAt: null,
      lastErrorAt: null,
      lastError: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.startsWith('https://fcm.googleapis.com/')) {
        return new Response('Invalid VAPID audience', { status: 400 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    await dispatchCustomerOrderPush(env, {
      event: 'order_placed',
      userId,
      orderNumber: 'MKT-PUSH-FAIL-1',
    });

    const outbox = getPushOutboxList().find((o) => o.orderNumber === 'MKT-PUSH-FAIL-1');
    expect(outbox?.status).toBe('failed');
  });

  it('deduplicates multi-device retries so Device A receives once while failed Device B is retried', async () => {
    const env = makePushEnv();
    const userId = '00000000-0000-0000-0000-000000000301';
    const epA = 'https://fcm.googleapis.com/fcm/send/device-a';
    const epB = 'https://updates.push.services.mozilla.com/wpush/v2/device-b';

    runtimeState.pushSubscriptions.push(
      {
        id: 'sub-dev-a',
        userId,
        roleScope: 'customer',
        endpoint: epA,
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        deviceLabel: 'Device A',
        userAgent: 'Chrome',
        isActive: true,
        lastSuccessAt: null,
        lastErrorAt: null,
        lastError: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'sub-dev-b',
        userId,
        roleScope: 'customer',
        endpoint: epB,
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        deviceLabel: 'Device B',
        userAgent: 'Firefox',
        isActive: true,
        lastSuccessAt: null,
        lastErrorAt: null,
        lastError: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    );

    let hitsA = 0;
    let hitsB = 0;
    let deviceBShouldSucceed = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === epA) {
        hitsA += 1;
        return new Response(null, { status: 201 });
      }
      if (url === epB) {
        hitsB += 1;
        return deviceBShouldSucceed ? new Response(null, { status: 201 }) : new Response('Temp 500', { status: 500 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    // Attempt 1: Device A succeeds (201), Device B transiently fails (500) -> outbox queued for retry
    await dispatchCustomerOrderPush(env, {
      event: 'order_shipped',
      userId,
      orderNumber: 'MKT-PUSH-MULTI-1',
    });

    expect(hitsA).toBe(1);
    expect(hitsB).toBe(1);
    const outbox = getPushOutboxList().find((o) => o.orderNumber === 'MKT-PUSH-MULTI-1')!;
    expect(outbox.status).toBe('pending');

    // Attempt 2: make outbox due and allow Device B to succeed
    outbox.nextRetryAt = new Date(Date.now() - 1000).toISOString();
    deviceBShouldSucceed = true;
    const summary = await processPushOutbox(env, 10);

    expect(summary.sent).toBe(1);
    expect(hitsA).toBe(1); // Device A must NOT be re-sent!
    expect(hitsB).toBe(2); // Device B retried and succeeded
    expect(outbox.status).toBe('sent');
    expect(outbox.deliveredCount).toBe(2);
  });

  it('deactivates admin push subscriptions when an admin role is revoked or demoted', async () => {
    const superAdminId = '00000000-0000-0000-0000-000000000001';
    const targetAdminId = '00000000-0000-0000-0000-000000000402';

    const env = makePushEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon',
      SUPABASE_SERVICE_ROLE_KEY: 'srv',
    });

    const deactivatedTargets: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: superAdminId, email: 'super@mktraders.in' }), { status: 200 });
      }
      if (url.includes('/rest/v1/user_roles')) {
        if (method === 'DELETE') return new Response(null, { status: 204 });
        if (url.includes(encodeURIComponent(targetAdminId))) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response(JSON.stringify([{ role: 'super_admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/push_subscriptions') && method === 'PATCH') {
        deactivatedTargets.push(url);
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    runtimeState.pushSubscriptions.push(
      {
        id: 'sub-adm-target',
        userId: targetAdminId,
        roleScope: 'admin',
        endpoint: 'https://fcm.googleapis.com/fcm/send/admin-target',
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        deviceLabel: 'Admin Laptop',
        userAgent: 'Chrome',
        isActive: true,
        lastSuccessAt: null,
        lastErrorAt: null,
        lastError: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'sub-cust-target',
        userId: targetAdminId,
        roleScope: 'customer',
        endpoint: 'https://fcm.googleapis.com/fcm/send/cust-target',
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        deviceLabel: 'Customer Phone',
        userAgent: 'Chrome',
        isActive: true,
        lastSuccessAt: null,
        lastErrorAt: null,
        lastError: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    );

    const superToken = makeFakeJwt(superAdminId, 'super@mktraders.in');
    const delRes = await handleAdminRoutes(
      new Request(`https://mktraders.in/api/admin/roles/${targetAdminId}?role=admin`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${superToken}` },
      }),
      env,
      `/api/admin/roles/${targetAdminId}`,
    );
    expect(delRes?.status).toBe(200);

    // Admin subscription is deactivated in Supabase & local state while customer subscription remains active
    expect(deactivatedTargets.some((u) => u.includes(`user_id=eq.${targetAdminId}`) && u.includes('role_scope=eq.admin'))).toBe(true);
    expect(runtimeState.pushSubscriptions.find((s) => s.id === 'sub-adm-target')?.isActive).toBe(false);
    expect(runtimeState.pushSubscriptions.find((s) => s.id === 'sub-cust-target')?.isActive).toBe(true);
    expect(runtimeState.revokedAdminUserIds.has(targetAdminId)).toBe(true);
  });

  it('dispatches customer Web Push alerts on bulk-status updates and skips guest orders cleanly', async () => {
    const adminId = '00000000-0000-0000-0000-000000000001';
    const custId = '00000000-0000-0000-0000-000000000501';
    const env = makePushEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon',
      SUPABASE_SERVICE_ROLE_KEY: 'srv',
    });

    const ordersDb: Record<string, Record<string, unknown>> = {
      'MKT-BULK-REG': {
        id: 'ord-bulk-reg',
        order_number: 'MKT-BULK-REG',
        user_id: custId,
        payment_status: 'paid',
        fulfillment_status: 'processing',
        total_inr: 1000,
        refunded_inr: 0,
        currency: 'INR',
        payload: {
          id: 'ord-bulk-reg',
          orderNumber: 'MKT-BULK-REG',
          userId: custId,
          isGuestOrder: false,
          customer: { fullName: 'Registered', email: 'reg@example.com', phone: '9876543210' },
          items: [],
          subtotalINR: 1000,
          discountINR: 0,
          shippingINR: 0,
          taxINR: 0,
          totalINR: 1000,
          currency: 'INR',
          paymentMethod: 'upi',
          paymentStatus: 'paid',
          fulfillmentStatus: 'processing',
        },
      },
      'MKT-BULK-GUEST': {
        id: 'ord-bulk-gst',
        order_number: 'MKT-BULK-GUEST',
        user_id: null,
        payment_status: 'paid',
        fulfillment_status: 'processing',
        total_inr: 1000,
        refunded_inr: 0,
        currency: 'INR',
        payload: {
          id: 'ord-bulk-gst',
          orderNumber: 'MKT-BULK-GUEST',
          userId: null,
          isGuestOrder: true,
          customer: { fullName: 'Guest', email: 'guest@example.com', phone: '9876543211' },
          items: [],
          subtotalINR: 1000,
          discountINR: 0,
          shippingINR: 0,
          taxINR: 0,
          totalINR: 1000,
          currency: 'INR',
          paymentMethod: 'upi',
          paymentStatus: 'paid',
          fulfillmentStatus: 'processing',
        },
      },
    };

    const deliveredEndpoints: string[] = [];
    const pushedOrderNumbers: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: adminId, email: 'admin@mktraders.in' }), { status: 200 });
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'super_admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/orders?order_number=eq.')) {
        if (method === 'PATCH') return new Response(null, { status: 204 });
        const key = url.includes('MKT-BULK-REG') ? 'MKT-BULK-REG' : 'MKT-BULK-GUEST';
        return new Response(JSON.stringify([ordersDb[key]]), { status: 200 });
      }
      if (url.includes('/rest/v1/push_subscriptions')) {
        return new Response(
          JSON.stringify([
            {
              id: 'sub-bulk-cust',
              user_id: custId,
              role_scope: 'customer',
              endpoint: 'https://fcm.googleapis.com/fcm/send/bulk-cust',
              p256dh: TEST_SUB_P256DH,
              auth: TEST_SUB_AUTH,
              device_label: 'Buyer Browser',
              is_active: true,
              created_at: new Date().toISOString(),
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/push_notification_outbox') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as { order_number?: string };
        if (body.order_number) pushedOrderNumbers.push(body.order_number);
        return new Response(JSON.stringify([{ id: 'outbox-bulk-1' }]), { status: 201 });
      }
      if (url.startsWith('https://fcm.googleapis.com/')) {
        deliveredEndpoints.push(url);
        return new Response(null, { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const adminToken = makeFakeJwt(adminId, 'admin@mktraders.in');
    const res = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/bulk-status', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          orderNumbers: ['MKT-BULK-REG', 'MKT-BULK-GUEST'],
          fulfillmentStatus: 'shipped',
        }),
      }),
      env,
      '/api/admin/orders/bulk-status',
    );
    expect(res?.status).toBe(200);
    expect(deliveredEndpoints).toEqual(['https://fcm.googleapis.com/fcm/send/bulk-cust']);
    expect(pushedOrderNumbers).toEqual(['MKT-BULK-REG']);
  });

  it('schedules push outbox flush via ctx.waitUntil in workerHandler.fetch', async () => {
    const adminId = '00000000-0000-0000-0000-000000000001';
    const custId = '00000000-0000-0000-0000-000000000601';
    const customerToken = makeFakeJwt(custId, 'buyer@mktraders.in');
    const adminToken = makeFakeJwt(adminId, 'admin@mktraders.in');
    const env = makePushEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon',
      SUPABASE_SERVICE_ROLE_KEY: 'srv',
    });

    const savedSubs: Array<Record<string, unknown>> = [];
    let pushedToFcm = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/auth/v1/user')) {
        const authHeader =
          (init?.headers instanceof Headers ? init.headers.get('authorization') : (init?.headers as Record<string, string>)?.Authorization) || '';
        const isAdmin = authHeader.includes(adminToken);
        return new Response(
          JSON.stringify({ id: isAdmin ? adminId : custId, email: isAdmin ? 'admin@mktraders.in' : 'buyer@mktraders.in' }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: url.includes(adminId) ? 'super_admin' : 'customer' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/check_rate_limit')) {
        return new Response(
          JSON.stringify([{ allowed: true, current_count: 1, retry_after_seconds: 0, locked: false }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/orders?order_number=eq.MKT-WU-1')) {
        if (method === 'PATCH') return new Response(null, { status: 204 });
        return new Response(
          JSON.stringify([
            {
              id: 'ord-wu-1',
              order_number: 'MKT-WU-1',
              user_id: custId,
              payment_status: 'paid',
              fulfillment_status: 'processing',
              total_inr: 1200,
              refunded_inr: 0,
              currency: 'INR',
              payload: {
                id: 'ord-wu-1',
                orderNumber: 'MKT-WU-1',
                userId: custId,
                isGuestOrder: false,
                customer: { fullName: 'Buyer', email: 'buyer@mktraders.in', phone: '9876543210' },
                items: [],
                subtotalINR: 1200,
                totalINR: 1200,
                paymentMethod: 'upi',
                paymentStatus: 'paid',
                fulfillmentStatus: 'processing',
              },
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/push_subscriptions')) {
        if (method === 'POST') {
          const row = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          const stored = { id: 'sub-wu-1', is_active: true, created_at: new Date().toISOString(), ...row };
          savedSubs.push(stored);
          return new Response(JSON.stringify([stored]), { status: 201 });
        }
        return new Response(JSON.stringify(savedSubs), { status: 200 });
      }
      if (url.includes('/rest/v1/push_notification_outbox') && method === 'POST') {
        return new Response(JSON.stringify([{ id: 'outbox-wu-1' }]), { status: 201 });
      }
      if (url.startsWith('https://fcm.googleapis.com/')) {
        pushedToFcm = true;
        return new Response(null, { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const waitUntilPromises: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => {
        waitUntilPromises.push(p);
      },
    } as unknown as ExecutionContext;

    const subRes = await workerHandler.fetch(
      new Request('https://mktraders.in/api/customer/push/subscriptions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${customerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/waituntil-sub',
          keys: { p256dh: TEST_SUB_P256DH, auth: TEST_SUB_AUTH },
          deviceLabel: 'Chrome Test',
        }),
      }),
      env,
      ctx,
    );
    expect(subRes.status).toBe(201);

    // Trigger order status update via workerHandler.fetch -> schedules customer push via ctx.waitUntil
    const bulkRes = await workerHandler.fetch(
      new Request('https://mktraders.in/api/admin/orders/bulk-status', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          orderNumbers: ['MKT-WU-1'],
          fulfillmentStatus: 'shipped',
        }),
      }),
      env,
      ctx,
    );
    expect(bulkRes.status).toBe(200);
    expect(waitUntilPromises.length).toBeGreaterThan(0);
    await Promise.all(waitUntilPromises);
    expect(pushedToFcm).toBe(true);

    const listRes = await handlePushRoutes(
      new Request('https://mktraders.in/api/customer/push/subscriptions', {
        headers: { Authorization: `Bearer ${customerToken}` },
      }),
      env,
      '/api/customer/push/subscriptions',
    );
    expect(listRes?.status).toBe(200);
    const listBody = (await listRes?.json()) as { subscriptions: Array<{ deviceLabel: string }> };
    expect(listBody.subscriptions[0]?.deviceLabel).toBe('Chrome Test');
  });
});

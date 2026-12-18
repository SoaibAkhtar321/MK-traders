import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { seedTestProducts } from '../fixtures/isolatedProducts';
import {
  detectWebPushSupport,
  enablePushForCurrentDevice,
} from '../../src/services/pushNotifications';
import workerHandler from '../../worker/index';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import { isValidPushEndpointUrl, toBase64Url } from '../../worker/lib/webPush';
import { handleAdminRoutes } from '../../worker/modules/admin';
import { handleEnquiryRoutes } from '../../worker/modules/enquiries';
import { handleOrderRoutes } from '../../worker/modules/orders';
import {
  dispatchAdminAlertPush,
  dispatchCustomerOrderPush,
  handlePushRoutes,
  processPushOutbox,
  sanitizePushText,
  sanitizeSafePushUrl,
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
        if (method === 'PATCH') return new Response(JSON.stringify([{ id: 'ord-patched' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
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
        if (method === 'PATCH') return new Response(JSON.stringify([{ id: 'ord-patched' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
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
      if (url.includes('/rest/v1/rpc/upsert_push_subscription_atomic') && method === 'POST') {
        const rpc = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        const stored = {
          id: 'sub-wu-1',
          user_id: rpc.p_user_id,
          role_scope: rpc.p_role_scope,
          endpoint: rpc.p_endpoint,
          p256dh: rpc.p_p256dh,
          auth: rpc.p_auth,
          user_agent: rpc.p_user_agent ?? null,
          device_label: rpc.p_device_label ?? 'Chrome Test',
          is_active: true,
          last_success_at: null,
          last_used_at: new Date().toISOString(),
          last_error: null,
          failure_count: 0,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        savedSubs.push(stored);
        return new Response(JSON.stringify([stored]), { status: 200 });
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

  it('handles subscription creation, duplicate prevention, ownership isolation, deletion, and unauthorized access', async () => {
    const custA = '00000000-0000-0000-0000-000000000701';
    const custB = '00000000-0000-0000-0000-000000000702';
    const tokenA = makeFakeJwt(custA, 'a@example.com');
    const tokenB = makeFakeJwt(custB, 'b@example.com');
    const env = makePushEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/auth/v1/user')) {
        const auth =
          (init?.headers instanceof Headers
            ? init.headers.get('authorization')
            : (init?.headers as Record<string, string>)?.Authorization) || '';
        if (auth.includes(tokenA)) {
          return new Response(JSON.stringify({ id: custA, email: 'a@example.com' }), { status: 200 });
        }
        if (auth.includes(tokenB)) {
          return new Response(JSON.stringify({ id: custB, email: 'b@example.com' }), { status: 200 });
        }
        return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    // Public config never exposes VAPID private key
    const cfgRes = await handlePushRoutes(
      new Request('https://mktraders.in/api/push/config'),
      env,
      '/api/push/config',
    );
    const cfgBody = (await cfgRes?.json()) as Record<string, unknown>;
    expect(cfgBody.enabled).toBe(true);
    expect(cfgBody.publicKey).toBe(TEST_VAPID_PUBLIC_KEY);
    expect(cfgBody.privateKey).toBeUndefined();
    expect(JSON.stringify(cfgBody)).not.toContain(TEST_VAPID_PRIVATE_KEY);

    // Unauthenticated access rejected (401)
    const unauthRes = await handlePushRoutes(
      new Request('https://mktraders.in/api/customer/push/subscriptions'),
      env,
      '/api/customer/push/subscriptions',
    );
    expect(unauthRes?.status).toBe(401);

    // Customer attempting admin push subscription rejected (403)
    const forbiddenAdminRes = await handlePushRoutes(
      new Request('https://mktraders.in/api/admin/push/subscriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/forbidden',
          keys: { p256dh: TEST_SUB_P256DH, auth: TEST_SUB_AUTH },
        }),
      }),
      env,
      '/api/admin/push/subscriptions',
    );
    expect(forbiddenAdminRes?.status).toBe(403);

    // Customer A subscribes twice with same endpoint -> deduplicated to 1 subscription, no keys leaked
    const ep = 'https://fcm.googleapis.com/fcm/send/cust-a-dev-1';
    const create1 = await handlePushRoutes(
      new Request('https://mktraders.in/api/customer/push/subscriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: { endpoint: ep, keys: { p256dh: TEST_SUB_P256DH, auth: TEST_SUB_AUTH } },
          deviceLabel: 'Chrome Laptop',
        }),
      }),
      env,
      '/api/customer/push/subscriptions',
    );
    expect(create1?.status).toBe(201);
    const created1Body = (await create1?.json()) as { subscription: Record<string, unknown> };
    expect(created1Body.subscription.p256dh).toBeUndefined();
    expect(created1Body.subscription.auth).toBeUndefined();

    const create2 = await handlePushRoutes(
      new Request('https://mktraders.in/api/customer/push/subscriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: { endpoint: ep, keys: { p256dh: TEST_SUB_P256DH, auth: TEST_SUB_AUTH } },
          deviceLabel: 'Chrome Laptop Renamed',
        }),
      }),
      env,
      '/api/customer/push/subscriptions',
    );
    expect(create2?.status).toBe(201);
    expect(runtimeState.pushSubscriptions.filter((s) => s.userId === custA).length).toBe(1);

    // Customer B cannot see or delete Customer A's subscription
    const listB = await handlePushRoutes(
      new Request('https://mktraders.in/api/customer/push/subscriptions', {
        headers: { Authorization: `Bearer ${tokenB}` },
      }),
      env,
      '/api/customer/push/subscriptions',
    );
    const listBBody = (await listB?.json()) as { subscriptions: unknown[] };
    expect(listBBody.subscriptions.length).toBe(0);

    const subIdA = String(created1Body.subscription.id);
    const crossDel = await handlePushRoutes(
      new Request(`https://mktraders.in/api/customer/push/subscriptions/${subIdA}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenB}` },
      }),
      env,
      `/api/customer/push/subscriptions/${subIdA}`,
    );
    expect(crossDel?.status).toBe(404);
    expect(runtimeState.pushSubscriptions.length).toBe(1);

    // Owner Customer A deletes own subscription cleanly
    const ownDel = await handlePushRoutes(
      new Request(`https://mktraders.in/api/customer/push/subscriptions/${subIdA}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenA}` },
      }),
      env,
      `/api/customer/push/subscriptions/${subIdA}`,
    );
    expect(ownDel?.status).toBe(200);
    expect(runtimeState.pushSubscriptions.length).toBe(0);
  });

  it('enforces customer/admin subscription isolation, preference suppression, and duplicate event prevention', async () => {
    const custId = '00000000-0000-0000-0000-000000000801';
    const adminId = '00000000-0000-0000-0000-000000000802';
    const env = makePushEnv();

    const custEp = 'https://fcm.googleapis.com/fcm/send/iso-cust';
    const adminEp = 'https://fcm.googleapis.com/fcm/send/iso-admin';

    runtimeState.pushSubscriptions.push(
      {
        id: 'sub-iso-cust',
        userId: custId,
        roleScope: 'customer',
        endpoint: custEp,
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        deviceLabel: 'Customer Phone',
        userAgent: 'Chrome',
        isActive: true,
        lastSuccessAt: null,
        lastError: null,
        failureCount: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'sub-iso-admin',
        userId: adminId,
        roleScope: 'admin',
        endpoint: adminEp,
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        deviceLabel: 'Admin Browser',
        userAgent: 'Chrome',
        isActive: true,
        lastSuccessAt: null,
        lastError: null,
        failureCount: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    );

    const hitUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      hitUrls.push(url);
      return new Response(null, { status: 201 });
    });

    // Admin alert must ONLY hit admin subscription (never customer)
    await dispatchAdminAlertPush(env, {
      event: 'admin_bulk_enquiry',
      referenceId: 'MKT-BLK-2026-1001',
    });
    expect(hitUrls).toEqual([adminEp]);

    // Duplicate event prevention: dispatching exact same event key twice sends only once
    await dispatchAdminAlertPush(env, {
      event: 'admin_bulk_enquiry',
      referenceId: 'MKT-BLK-2026-1001',
    });
    expect(hitUrls).toEqual([adminEp]);

    // Customer opts out of shippingUpdates -> out_for_delivery suppressed, payment_failed still delivered
    runtimeState.pushPreferences.set(`customer:${custId}`, {
      orderUpdates: true,
      paymentAlerts: true,
      shippingUpdates: false,
    });
    hitUrls.length = 0;

    await dispatchCustomerOrderPush(env, {
      event: 'out_for_delivery',
      userId: custId,
      orderNumber: 'MKT-PREF-1',
    });
    expect(hitUrls).toEqual([]);

    await dispatchCustomerOrderPush(env, {
      event: 'payment_failed',
      userId: custId,
      orderNumber: 'MKT-PREF-1',
    });
    expect(hitUrls).toEqual([custEp]);

    // Admin opts out of inventoryAlerts -> admin_low_stock suppressed
    runtimeState.pushPreferences.set(`admin:${adminId}`, {
      newOrders: true,
      enquiriesAndQuotes: true,
      paymentsAndDisputes: true,
      inventoryAlerts: false,
    });
    hitUrls.length = 0;
    await dispatchAdminAlertPush(env, {
      event: 'admin_low_stock',
      referenceId: 'prod-basmati-1',
      productName: 'Premium Basmati Rice',
    });
    expect(hitUrls).toEqual([]);
  });

  it('automatically removes expired (410 Gone) push subscriptions on delivery', async () => {
    const custId = '00000000-0000-0000-0000-000000000901';
    const env = makePushEnv();
    runtimeState.pushSubscriptions.push({
      id: 'sub-expired-410',
      userId: custId,
      roleScope: 'customer',
      endpoint: 'https://fcm.googleapis.com/fcm/send/expired-410',
      p256dh: TEST_SUB_P256DH,
      auth: TEST_SUB_AUTH,
      deviceLabel: 'Old Browser',
      userAgent: 'Chrome',
      isActive: true,
      lastSuccessAt: null,
      lastError: null,
      failureCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('Gone', { status: 410 }));

    await dispatchCustomerOrderPush(env, {
      event: 'order_accepted',
      userId: custId,
      orderNumber: 'MKT-EXP-410',
    });

    expect(runtimeState.pushSubscriptions.find((s) => s.id === 'sub-expired-410')).toBeUndefined();
  });

  it('dispatches admin enquiry push on POST /api/enquiries and never fails the request if push delivery throws', async () => {
    const adminId = '00000000-0000-0000-0000-000000000951';
    const env = makePushEnv();
    runtimeState.pushSubscriptions.push({
      id: 'sub-enq-admin',
      userId: adminId,
      roleScope: 'admin',
      endpoint: 'https://fcm.googleapis.com/fcm/send/enq-admin',
      p256dh: TEST_SUB_P256DH,
      auth: TEST_SUB_AUTH,
      deviceLabel: 'Admin Desk',
      userAgent: 'Chrome',
      isActive: true,
      lastSuccessAt: null,
      lastError: null,
      failureCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Simulate catastrophic push provider network error
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Push gateway unreachable'));

    const res = await handleEnquiryRoutes(
      new Request('https://mktraders.in/api/enquiries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'international',
          customerName: 'Global Foods LLC',
          phone: '+14155550199',
          email: 'buyer@globalfoods.example',
          requestedQuantity: '20 MT',
          message: 'Export quotation request for 1121 Basmati.',
        }),
      }),
      env,
      '/api/enquiries',
    );
    expect(res?.status).toBe(201);
    const outboxRow = getPushOutboxList().find((o) => o.eventType === 'admin_bulk_enquiry');
    expect(outboxRow).toBeDefined();
    expect(outboxRow?.status).toBe('pending');
  });

  it('preserves guest-order privacy and succeeds even when push delivery fails on guest checkout', async () => {
    seedTestProducts();
    const env = makePushEnv();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Push network error'));

    const orderRes = await handleOrderRoutes(
      new Request('https://mktraders.in/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentMethod: 'cod',
          shippingMethod: 'domestic_standard',
          acceptedTerms: true,
          customer: {
            fullName: 'Guest Shopper',
            email: 'guest.buyer@example.com',
            phone: '9876543210',
            houseBuilding: '12 Market Road',
            streetArea: 'Chandni Chowk',
            city: 'Delhi',
            state: 'Delhi',
            postalCode: '110001',
            countryCode: 'IN',
          },
          items: [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
        }),
      }),
      env,
      '/api/orders',
    );
    expect(orderRes?.status).toBe(201);
    const body = (await orderRes?.json()) as { guestAccessToken?: string; orderNumber?: string };
    expect(body.guestAccessToken).toBeTruthy();

    // No customer push notification created for a guest order, and no guest token leaked in any outbox row
    const customerPushes = getPushOutboxList().filter((o) => o.audience === 'customer');
    expect(customerPushes.length).toBe(0);
    expect(JSON.stringify(getPushOutboxList())).not.toContain(String(body.guestAccessToken));
  });

  it('supports GET/PUT customer and admin push preferences APIs and deduplicates replayed payment confirmation pushes', async () => {
    const custId = '00000000-0000-0000-0000-000000000971';
    const adminId = '00000000-0000-0000-0000-000000000972';
    const custToken = makeFakeJwt(custId, 'pref.cust@example.com');
    const adminToken = makeFakeJwt(adminId, 'admin@mktraders.in');
    const env = makePushEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
    });

    const prefRows = new Map<string, Record<string, unknown>>();
    const seenOutboxKeys = new Set<string>();
    const fcmHits: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/auth/v1/user')) {
        const auth =
          (init?.headers instanceof Headers
            ? init.headers.get('authorization')
            : (init?.headers as Record<string, string>)?.Authorization) || '';
        if (auth.includes(adminToken)) {
          return new Response(JSON.stringify({ id: adminId, email: 'admin@mktraders.in' }), { status: 200 });
        }
        if (auth.includes(custToken)) {
          return new Response(JSON.stringify({ id: custId, email: 'pref.cust@example.com' }), { status: 200 });
        }
        return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 });
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: url.includes(adminId) ? 'super_admin' : 'customer' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/check_rate_limit')) {
        return new Response(
          JSON.stringify([{ allowed: true, current_count: 1, retry_after_seconds: 0, locked: false }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/push_notification_preferences')) {
        if (method === 'POST') {
          const parsed = JSON.parse(String(init?.body || '{}')) as {
            user_id: string;
            role_scope: string;
            preferences: Record<string, boolean>;
          };
          prefRows.set(`${parsed.role_scope}:${parsed.user_id}`, parsed);
          return new Response(JSON.stringify([parsed]), { status: 201 });
        }
        const scope = url.includes('role_scope=eq.admin') ? 'admin' : 'customer';
        const uid = url.includes(adminId) ? adminId : custId;
        const found = prefRows.get(`${scope}:${uid}`);
        return new Response(JSON.stringify(found ? [found] : []), { status: 200 });
      }
      if (url.includes('/rest/v1/push_subscriptions')) {
        return new Response(
          JSON.stringify([
            {
              id: 'sub-webhook-replay',
              user_id: custId,
              role_scope: 'customer',
              endpoint: 'https://fcm.googleapis.com/fcm/send/webhook-replay',
              p256dh: TEST_SUB_P256DH,
              auth: TEST_SUB_AUTH,
              device_label: 'Chrome',
              user_agent: 'Chrome',
              is_active: true,
              last_success_at: null,
              last_error: null,
              failure_count: 0,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/push_notification_outbox')) {
        if (method === 'POST') {
          const parsed = JSON.parse(String(init?.body || '{}')) as { event_key?: string };
          const key = parsed.event_key || '';
          if (seenOutboxKeys.has(key)) {
            return new Response(JSON.stringify({ code: '23505', message: 'duplicate key value violates unique constraint' }), { status: 409 });
          }
          seenOutboxKeys.add(key);
          return new Response(JSON.stringify([{ id: 'outbox-wh-1' }]), { status: 201 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.startsWith('https://fcm.googleapis.com/')) {
        fcmHits.push(url);
        return new Response(null, { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    // Unauthenticated preferences request -> 401
    const unauthPref = await handlePushRoutes(
      new Request('https://mktraders.in/api/customer/push/preferences', { method: 'GET' }),
      env,
      '/api/customer/push/preferences',
    );
    expect(unauthPref?.status).toBe(401);

    // Update customer preferences via PUT and verify persistence via GET
    const putCust = await handlePushRoutes(
      new Request('https://mktraders.in/api/customer/push/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${custToken}` },
        body: JSON.stringify({ orderUpdates: true, paymentAlerts: false, shippingUpdates: true }),
      }),
      env,
      '/api/customer/push/preferences',
    );
    expect(putCust?.status).toBe(200);

    const getCust = await handlePushRoutes(
      new Request('https://mktraders.in/api/customer/push/preferences', {
        method: 'GET',
        headers: { Authorization: `Bearer ${custToken}` },
      }),
      env,
      '/api/customer/push/preferences',
    );
    expect(getCust?.status).toBe(200);
    const custBody = (await getCust?.json()) as { preferences: Record<string, boolean> };
    expect(custBody.preferences).toEqual({
      orderUpdates: true,
      paymentAlerts: false,
      shippingUpdates: true,
    });

    // Update admin preferences via PUT and verify persistence via GET
    const putAdmin = await handlePushRoutes(
      new Request('https://mktraders.in/api/admin/push/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          newOrders: true,
          enquiriesAndQuotes: false,
          paymentsAndDisputes: true,
          inventoryAlerts: false,
        }),
      }),
      env,
      '/api/admin/push/preferences',
    );
    expect(putAdmin?.status).toBe(200);

    const getAdmin = await handlePushRoutes(
      new Request('https://mktraders.in/api/admin/push/preferences', {
        method: 'GET',
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env,
      '/api/admin/push/preferences',
    );
    expect(getAdmin?.status).toBe(200);
    const adminBody = (await getAdmin?.json()) as { preferences: Record<string, boolean> };
    expect(adminBody.preferences.enquiriesAndQuotes).toBe(false);
    expect(adminBody.preferences.inventoryAlerts).toBe(false);

    // Re-enable customer paymentAlerts and verify replayed payment confirmation sends push at most once
    prefRows.set(`customer:${custId}`, {
      user_id: custId,
      role_scope: 'customer',
      preferences: { orderUpdates: true, paymentAlerts: true, shippingUpdates: true },
    });

    await dispatchCustomerOrderPush(env, {
      event: 'payment_confirmed',
      userId: custId,
      orderNumber: 'MKT-WH-REPLAY-1',
    });
    await dispatchCustomerOrderPush(env, {
      event: 'payment_confirmed',
      userId: custId,
      orderNumber: 'MKT-WH-REPLAY-1',
    });
    expect(fcmHits).toEqual(['https://fcm.googleapis.com/fcm/send/webhook-replay']);
  });

  it('handles frontend permission-denied and unsupported browser states cleanly without auto-prompting', async () => {
    const origWindow = globalThis.window;
    const origNavigator = globalThis.navigator;
    const origNotification = globalThis.Notification;

    try {
      // 1. Unsupported browser (no PushManager)
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { isSecureContext: true, self: {}, top: {} },
      });
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { userAgent: 'Mozilla/5.0', platform: 'Linux', maxTouchPoints: 0 },
      });
      const unsupported = detectWebPushSupport();
      expect(unsupported.supported).toBe(false);
      expect(unsupported.permission).toBe('unsupported');

      // 2. iOS Safari non-standalone requires Add to Home Screen
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          isSecureContext: true,
          matchMedia: () => ({ matches: false }),
        },
      });
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 },
      });
      const iosNonStandalone = detectWebPushSupport();
      expect(iosNonStandalone.supported).toBe(false);
      expect(iosNonStandalone.requiresIosHomeScreen).toBe(true);

      // 3. Permission denied -> enablePushForCurrentDevice returns blocked error and never calls requestPermission
      const reqPermSpy = vi.fn();
      const mockWin: Record<string, unknown> = {
        isSecureContext: true,
        PushManager: {},
        Notification: { permission: 'denied', requestPermission: reqPermSpy },
      };
      mockWin.self = mockWin;
      mockWin.top = mockWin;
      Object.defineProperty(globalThis, 'window', { configurable: true, value: mockWin });
      Object.defineProperty(globalThis, 'Notification', {
        configurable: true,
        value: mockWin.Notification,
      });
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { userAgent: 'Chrome/128.0', platform: 'Win32', maxTouchPoints: 0, serviceWorker: {} },
      });

      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ enabled: true, publicKey: TEST_VAPID_PUBLIC_KEY }), { status: 200 }),
      );

      const res = await enablePushForCurrentDevice({
        accessToken: 'tok-123',
        roleScope: 'customer',
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.permission).toBe('denied');
      }
      expect(reqPermSpy).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNavigator });
      Object.defineProperty(globalThis, 'Notification', { configurable: true, value: origNotification });
    }
  });

  it('verifies public/sw.js notification click safe URL navigation and pushsubscriptionchange renewal', async () => {
    const swCode = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
    const listeners = new Map<string, (ev: Record<string, unknown>) => void>();
    const openedUrls: string[] = [];
    const postedMessages: unknown[] = [];

    const mockSelf: Record<string, unknown> = {
      location: { origin: 'https://mktraders.in' },
      addEventListener: (name: string, fn: (ev: Record<string, unknown>) => void) => {
        listeners.set(name, fn);
      },
      skipWaiting: () => Promise.resolve(),
      registration: {
        showNotification: vi.fn(() => Promise.resolve()),
        pushManager: {
          subscribe: vi.fn(async () => ({
            toJSON: () => ({
              endpoint: 'https://fcm.googleapis.com/fcm/send/renewed-ep',
              keys: { p256dh: TEST_SUB_P256DH, auth: TEST_SUB_AUTH },
            }),
          })),
        },
      },
      clients: {
        claim: () => Promise.resolve(),
        matchAll: vi.fn(async () => [
          {
            url: 'https://mktraders.in/account',
            postMessage: (msg: unknown) => postedMessages.push(msg),
          },
        ]),
        openWindow: vi.fn(async (url: string) => {
          openedUrls.push(url);
        }),
      },
    };

    const sandbox = {
      self: mockSelf,
      URL,
      Uint8Array,
      atob,
      fetch: vi.fn(async () => ({
        ok: true,
        json: async () => ({ enabled: true, publicKey: TEST_VAPID_PUBLIC_KEY }),
      })),
    };
    vm.runInNewContext(swCode, sandbox);

    expect(listeners.has('push')).toBe(true);
    expect(listeners.has('notificationclick')).toBe(true);
    expect(listeners.has('pushsubscriptionchange')).toBe(true);

    // Clicking notification with malicious external URL falls back safely to '/'
    const waitPromises: Promise<unknown>[] = [];
    const clickHandler = listeners.get('notificationclick')!;
    clickHandler({
      notification: {
        close: vi.fn(),
        data: { url: 'https://evil.example.com/phish' },
      },
      waitUntil: (p: Promise<unknown>) => waitPromises.push(p),
    });
    await Promise.all(waitPromises);
    expect(openedUrls).toEqual(['https://mktraders.in/']);

    // Clicking notification with valid relative path navigates safely to same-origin URL
    openedUrls.length = 0;
    waitPromises.length = 0;
    clickHandler({
      notification: {
        close: vi.fn(),
        data: { url: '/account?tab=orders&order=MKT-123' },
      },
      waitUntil: (p: Promise<unknown>) => waitPromises.push(p),
    });
    await Promise.all(waitPromises);
    expect(openedUrls).toEqual(['https://mktraders.in/account?tab=orders&order=MKT-123']);

    // pushsubscriptionchange re-subscribes and posts MK_PUSH_SUBSCRIPTION_CHANGED to same-origin client
    waitPromises.length = 0;
    listeners.get('pushsubscriptionchange')!({
      oldSubscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/old-ep' },
      waitUntil: (p: Promise<unknown>) => waitPromises.push(p),
    });
    await Promise.all(waitPromises);
    expect(postedMessages.length).toBe(1);
    expect((postedMessages[0] as { type?: string }).type).toBe('MK_PUSH_SUBSCRIPTION_CHANGED');

    // Sanitizer unit assertions
    expect(sanitizePushText('<b>Order</b>\r\nUpdated', 100)).toBe('Order Updated');
    expect(sanitizeSafePushUrl('//evil.com/x')).toBe('/');
    expect(sanitizeSafePushUrl('/admin/orders')).toBe('/admin/orders');
  });
});

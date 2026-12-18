import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../fixtures/legacyProducts';
import workerHandler from '../../worker/index';
import { hmacSha256Base64, hmacSha256Hex } from '../../worker/lib/crypto';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import { toBase64Url } from '../../worker/lib/webPush';
import { handlePaymentRoutes } from '../../worker/modules/payments';
import { handlePushRoutes, processPushOutbox } from '../../worker/modules/push';
import type { Env, StoredOrder } from '../../worker/types';

let TEST_VAPID_PUBLIC_KEY = '';
let TEST_VAPID_PRIVATE_KEY = '';
let TEST_SUB_P256DH = '';
let TEST_SUB_AUTH = '';

function makeFakeJwt(sub: string, email: string): string {
  const h = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = btoa(
    JSON.stringify({
      sub,
      email,
      aal: 'aal2',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  );
  return `${h}.${p}.sig`;
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    REQUIRE_ADMIN_MFA: 'false',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_secret_d2',
    STRIPE_WEBHOOK_SECRET: 'whsec_d2_secret',
    CASHFREE_WEBHOOK_SECRET: 'cf_wh_secret_d2',
    VAPID_PUBLIC_KEY: TEST_VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: TEST_VAPID_PRIVATE_KEY,
    VAPID_SUBJECT: 'mailto:orders@mktraders.in',
    ...overrides,
  } as Env;
}

function makeSupabaseEnv(overrides: Partial<Env> = {}): Env {
  return makeEnv({
    APP_ENV: 'production',
    SUPABASE_URL: 'https://d1d5-test.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
    ...overrides,
  });
}

function makeLocalAuthEnv(overrides: Partial<Env> = {}): Env {
  return makeEnv({
    SUPABASE_URL: 'https://d1d5-auth.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    ...overrides,
  });
}

function mockSupabaseAuthUsers(users: Array<{ token: string; id: string; email: string }>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.endsWith('/auth/v1/user')) {
      const auth =
        (init?.headers instanceof Headers
          ? init.headers.get('authorization')
          : (init?.headers as Record<string, string>)?.Authorization) || '';
      const matched = users.find((u) => auth.includes(u.token));
      if (matched) {
        return new Response(JSON.stringify({ id: matched.id, email: matched.email }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  });
}

function makeStoredOrder(overrides: Partial<StoredOrder> = {}): StoredOrder {
  const p = PRODUCTS[0];
  const v = p.variants[0];
  return {
    orderNumber: 'MKT-D2-ORDER-001',
    createdAt: new Date().toISOString(),
    paymentMethod: 'razorpay',
    paymentProvider: 'razorpay',
    paymentStatus: 'paid',
    fulfillmentStatus: 'delivered',
    gatewayOrderId: 'order_rzp_d2_001',
    gatewayPaymentId: 'pay_rzp_d2_001',
    subtotalINR: 1000,
    discountINR: 0,
    taxINR: 0,
    shippingINR: 0,
    totalINR: 1000,
    currency: 'INR',
    baseAmountINR: 1000,
    baseAmountSubunits: 100000,
    presentmentCurrency: 'INR',
    presentmentAmountSubunits: 100000,
    fxRateUsed: 1,
    fxRateSource: 'base',
    fxRateTimestamp: new Date().toISOString(),
    settlementCurrency: 'INR',
    refundedINR: 0,
    customer: {
      fullName: 'Audit Buyer',
      phone: '+91 98765 43210',
      email: 'buyer@mktraders.in',
      houseBuilding: '12 Main Rd',
      streetArea: 'Civil Lines',
      city: 'Rampur',
      state: 'Uttar Pradesh',
      postalCode: '244927',
      countryCode: 'IN',
    },
    items: [
      {
        productId: p.id,
        variantId: v.id,
        sku: v.sku,
        productName: p.name,
        variantLabel: v.label,
        categoryName: p.category,
        quantity: 2,
        unitPriceINR: 500,
        lineTotalINR: 1000,
      },
    ],
    ...overrides,
  };
}

function findRuntimeOrder(orderNumber: string): StoredOrder | undefined {
  return runtimeState.orders.find(
    (o) => String(o.orderNumber || '') === orderNumber,
  ) as StoredOrder | undefined;
}

function getRuntimeOrderRefunds(orderNumber: string) {
  return runtimeState.orderRefunds.filter((r) => r.orderNumber === orderNumber);
}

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
  TEST_SUB_P256DH = toBase64Url(
    new Uint8Array(await crypto.subtle.exportKey('raw', subPair.publicKey)),
  );
  TEST_SUB_AUTH = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
});

afterEach(() => {
  vi.restoreAllMocks();
  resetRuntimeState();
});

describe('D2 — Zero-amount refund webhook handling (Worker + RPC contract)', () => {
  it('acknowledges unmatched zero-amount Razorpay refund.failed with 200 ignored, inserts no order_refunds, and preserves order state', async () => {
    const env = makeEnv();
    const order = makeStoredOrder({ orderNumber: 'MKT-D2-RZP-ZERO-FAIL' });
    runtimeState.orders.push(order as unknown as Record<string, unknown>);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const payload = JSON.stringify({
      event: 'refund.failed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_zero_unmatched_1',
            payment_id: order.gatewayPaymentId,
            amount: 0,
            currency: 'INR',
            status: 'failed',
            notes: { orderNumber: order.orderNumber },
          },
        },
        payment: {
          entity: {
            id: order.gatewayPaymentId,
            order_id: order.gatewayOrderId,
            notes: { orderNumber: order.orderNumber },
          },
        },
      },
    });
    const sig = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, payload);
    const req = new Request('https://mktraders.in/api/payments/webhook/razorpay', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': sig,
        'x-razorpay-event-id': 'evt_rzp_zero_fail_1',
      },
      body: payload,
    });

    const res = await handlePaymentRoutes(req, env, '/api/payments/webhook/razorpay');
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as Record<string, unknown>;
    expect(body.received).toBe(true);
    expect(body.ignored).toBe(true);
    expect(body.reason).toBe('UNMATCHED_ZERO_AMOUNT_FAILED_IGNORED');
    expect(getRuntimeOrderRefunds(order.orderNumber)).toHaveLength(0);
    expect(findRuntimeOrder(order.orderNumber)?.paymentStatus).toBe('paid');
    expect(findRuntimeOrder(order.orderNumber)?.refundedINR).toBe(0);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('acknowledges unmatched zero-amount Razorpay refund.processed with 200 ignored, leaves order untouched, and sends no refund push', async () => {
    const env = makeEnv();
    const order = makeStoredOrder({
      orderNumber: 'MKT-D2-RZP-ZERO-PROC',
      userId: '00000000-0000-0000-0000-000000000901',
    });
    runtimeState.orders.push(order as unknown as Record<string, unknown>);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const payload = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_zero_proc_1',
            payment_id: order.gatewayPaymentId,
            amount: 0,
            currency: 'INR',
            status: 'processed',
            notes: { orderNumber: order.orderNumber },
          },
        },
        payment: {
          entity: {
            id: order.gatewayPaymentId,
            order_id: order.gatewayOrderId,
            notes: { orderNumber: order.orderNumber },
          },
        },
      },
    });
    const sig = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, payload);
    const req = new Request('https://mktraders.in/api/payments/webhook/razorpay', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': sig,
        'x-razorpay-event-id': 'evt_rzp_zero_proc_1',
      },
      body: payload,
    });

    const res = await handlePaymentRoutes(req, env, '/api/payments/webhook/razorpay');
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as Record<string, unknown>;
    expect(body.received).toBe(true);
    expect(body.ignored).toBe(true);
    expect(body.reason).toBe('UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED');
    expect(getRuntimeOrderRefunds(order.orderNumber)).toHaveLength(0);
    expect(findRuntimeOrder(order.orderNumber)?.paymentStatus).toBe('paid');
    expect(findRuntimeOrder(order.orderNumber)?.refundedINR).toBe(0);
    expect(Array.from(runtimeState.pushOutbox.values())).toHaveLength(0);
  });

  it('transitions matched pending refund to failed when Razorpay refund.failed arrives with zero amount, preserving positive amount', async () => {
    const env = makeEnv();
    const order = makeStoredOrder({ orderNumber: 'MKT-D2-RZP-MATCHED-FAIL' });
    runtimeState.orders.push(order as unknown as Record<string, unknown>);
    runtimeState.orderRefunds.push({
      id: 'ref_pending_1',
      orderNumber: order.orderNumber,
      amountINR: 400,
      refundCurrency: 'INR',
      refundAmountSubunits: 40000,
      provider: 'razorpay',
      gatewayRefundId: 'rfnd_matched_zero_fail',
      reason: 'Customer requested partial refund',
      status: 'pending',
      idempotencyKey: 'idem_d2_match_1',
      createdAt: new Date().toISOString(),
    });

    const payload = JSON.stringify({
      event: 'refund.failed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_matched_zero_fail',
            payment_id: order.gatewayPaymentId,
            amount: 0,
            currency: 'INR',
            status: 'failed',
            notes: { orderNumber: order.orderNumber },
          },
        },
        payment: {
          entity: {
            id: order.gatewayPaymentId,
            order_id: order.gatewayOrderId,
            notes: { orderNumber: order.orderNumber },
          },
        },
      },
    });
    const sig = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, payload);
    const req = new Request('https://mktraders.in/api/payments/webhook/razorpay', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': sig,
        'x-razorpay-event-id': 'evt_rzp_matched_fail_1',
      },
      body: payload,
    });

    const res = await handlePaymentRoutes(req, env, '/api/payments/webhook/razorpay');
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as Record<string, unknown>;
    expect(body.received).toBe(true);
    expect(body.ignored).toBeUndefined();

    const rows = getRuntimeOrderRefunds(order.orderNumber);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('failed');
    expect(rows[0].amountINR).toBe(400);
    expect(rows[0].refundAmountSubunits).toBe(40000);
    expect(findRuntimeOrder(order.orderNumber)?.paymentStatus).toBe('paid');
    expect(findRuntimeOrder(order.orderNumber)?.refundedINR).toBe(0);
  });

  it('rejects zero-amount refund.processed against an existing pending refund without mutating it', async () => {
    const env = makeEnv();
    const order = makeStoredOrder({ orderNumber: 'MKT-D2-RZP-MATCHED-PROC-ZERO' });
    runtimeState.orders.push(order as unknown as Record<string, unknown>);
    runtimeState.orderRefunds.push({
      id: 'ref_pending_2',
      orderNumber: order.orderNumber,
      amountINR: 400,
      refundCurrency: 'INR',
      refundAmountSubunits: 40000,
      provider: 'razorpay',
      gatewayRefundId: 'rfnd_matched_zero_proc',
      reason: 'Pending refund',
      status: 'pending',
      idempotencyKey: 'idem_d2_match_2',
      createdAt: new Date().toISOString(),
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const payload = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_matched_zero_proc',
            payment_id: order.gatewayPaymentId,
            amount: 0,
            currency: 'INR',
            status: 'processed',
            notes: { orderNumber: order.orderNumber },
          },
        },
        payment: {
          entity: {
            id: order.gatewayPaymentId,
            order_id: order.gatewayOrderId,
            notes: { orderNumber: order.orderNumber },
          },
        },
      },
    });
    const sig = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, payload);
    const req = new Request('https://mktraders.in/api/payments/webhook/razorpay', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': sig,
        'x-razorpay-event-id': 'evt_rzp_matched_proc_zero',
      },
      body: payload,
    });

    const res = await handlePaymentRoutes(req, env, '/api/payments/webhook/razorpay');
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as Record<string, unknown>;
    expect(body.ignored).toBe(true);
    expect(body.reason).toBe('INVALID_ZERO_AMOUNT_IGNORED');

    const rows = getRuntimeOrderRefunds(order.orderNumber);
    expect(rows[0].status).toBe('pending');
    expect(rows[0].amountINR).toBe(400);
    expect(findRuntimeOrder(order.orderNumber)?.paymentStatus).toBe('paid');
  });

  it('acknowledges unmatched zero-amount Stripe charge.refund.updated (failed) and Cashfree REFUND_STATUS_WEBHOOK (FAILED) with 200 ignored', async () => {
    const env = makeEnv();
    const stripeOrder = makeStoredOrder({
      orderNumber: 'MKT-D2-STRIPE-ZERO',
      paymentMethod: 'stripe',
      paymentProvider: 'stripe',
      gatewayOrderId: 'cs_d2_stripe_1',
      gatewayPaymentId: 'pi_d2_stripe_1',
      presentmentCurrency: 'USD',
      presentmentAmountSubunits: 1200,
    });
    const cfOrder = makeStoredOrder({
      orderNumber: 'MKT-D2-CF-ZERO',
      paymentMethod: 'cashfree',
      paymentProvider: 'cashfree',
      gatewayOrderId: 'cf_order_d2_1',
      gatewayPaymentId: 'cf_pay_d2_1',
    });
    runtimeState.orders.push(
      stripeOrder as unknown as Record<string, unknown>,
      cfOrder as unknown as Record<string, unknown>,
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    // 1. Stripe non-INR zero-amount failed refund (must NOT round up to 1 INR!)
    const stripePayload = JSON.stringify({
      id: 'evt_stripe_zero_fail',
      type: 'charge.refund.updated',
      data: {
        object: {
          id: 're_stripe_zero_fail',
          payment_intent: stripeOrder.gatewayPaymentId,
          amount: 0,
          currency: 'usd',
          status: 'failed',
          metadata: { orderNumber: stripeOrder.orderNumber },
        },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const stripeSig = await hmacSha256Hex(env.STRIPE_WEBHOOK_SECRET!, `${ts}.${stripePayload}`);
    const stripeRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/stripe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'stripe-signature': `t=${ts},v1=${stripeSig}`,
        },
        body: stripePayload,
      }),
      env,
      '/api/payments/webhook/stripe',
    );
    expect(stripeRes?.status).toBe(200);
    const stripeBody = (await stripeRes?.json()) as Record<string, unknown>;
    expect(stripeBody.ignored).toBe(true);
    expect(getRuntimeOrderRefunds(stripeOrder.orderNumber)).toHaveLength(0);

    // 2. Cashfree zero-amount failed refund
    const cfPayload = JSON.stringify({
      type: 'REFUND_STATUS_WEBHOOK',
      event_time: new Date().toISOString(),
      data: {
        refund: {
          cf_refund_id: 'cf_ref_zero_fail',
          refund_id: 'cf_ref_zero_fail',
          order_id: cfOrder.gatewayOrderId,
          refund_amount: 0,
          refund_currency: 'INR',
          refund_status: 'FAILED',
        },
      },
    });
    const cfTs = String(Date.now());
    const cfSig = await hmacSha256Base64(env.CASHFREE_WEBHOOK_SECRET!, `${cfTs}${cfPayload}`);
    const cfRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/cashfree', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': cfTs,
          'x-webhook-signature': cfSig,
        },
        body: cfPayload,
      }),
      env,
      '/api/payments/webhook/cashfree',
    );
    expect(cfRes?.status).toBe(200);
    const cfBody = (await cfRes?.json()) as Record<string, unknown>;
    expect(cfBody.ignored).toBe(true);
    expect(getRuntimeOrderRefunds(cfOrder.orderNumber)).toHaveLength(0);
  });

  it('returns 5xx (not 200) on transient database failure in rpc/record_webhook_refund_atomic so provider retries safely', async () => {
    const env = makeSupabaseEnv();
    const order = makeStoredOrder({ orderNumber: 'MKT-D2-DB-503' });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/rest/v1/rpc/check_rate_limit')) {
        return new Response(
          JSON.stringify([{ allowed: true, current_count: 1, retry_after_seconds: 0, locked: false }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/begin_webhook_processing')) {
        return new Response(JSON.stringify([{ outcome: 'claimed', attempt_count: 1 }]), {
          status: 200,
        });
      }
      if (url.includes('/rest/v1/orders')) {
        return new Response(
          JSON.stringify([{ order_number: order.orderNumber, payload: order }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/record_webhook_refund_atomic')) {
        return new Response(JSON.stringify({ message: 'connection pool exhausted' }), {
          status: 503,
        });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const payload = JSON.stringify({
      event: 'refund.failed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_transient_503',
            payment_id: order.gatewayPaymentId,
            amount: 50000,
            currency: 'INR',
            status: 'failed',
            notes: { orderNumber: order.orderNumber },
          },
        },
        payment: {
          entity: {
            id: order.gatewayPaymentId,
            order_id: order.gatewayOrderId,
            notes: { orderNumber: order.orderNumber },
          },
        },
      },
    });
    const sig = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, payload);
    const res = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': sig,
          'x-razorpay-event-id': 'evt_rzp_transient_503',
        },
        body: payload,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(res?.status).toBeGreaterThanOrEqual(500);
    expect(res?.status).toBeLessThan(600);
  });
});

describe('D3 — Server-validated foreign endpoint relinquishment (POST /api/push/relinquish-device)', () => {
  const userA = '00000000-0000-0000-0000-0000000000aa';
  const userB = '00000000-0000-0000-0000-0000000000bb';
  const sharedEp = 'https://fcm.googleapis.com/fcm/send/shared-browser-d3';
  const otherDeviceEp = 'https://updates.push.services.mozilla.com/wpush/v2/other-device-a';

  it('rejects unauthenticated requests (401) and invalid endpoints (400)', async () => {
    const env = makeLocalAuthEnv();
    const tokenB = makeFakeJwt(userB, 'b@mktraders.in');
    mockSupabaseAuthUsers([{ token: tokenB, id: userB, email: 'b@mktraders.in' }]);

    const unauthRes = await handlePushRoutes(
      new Request('https://mktraders.in/api/push/relinquish-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sharedEp }),
      }),
      env,
      '/api/push/relinquish-device',
    );
    expect(unauthRes?.status).toBe(401);

    const badEpRes = await handlePushRoutes(
      new Request('https://mktraders.in/api/push/relinquish-device', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenB}`,
        },
        body: JSON.stringify({ endpoint: 'https://evil.example.com/hook' }),
      }),
      env,
      '/api/push/relinquish-device',
    );
    expect(badEpRes?.status).toBe(400);
  });

  it('deactivates Account A rows on exact shared endpoint across customer & admin scopes while preserving Account A other devices and not auto-subscribing Account B', async () => {
    const env = makeLocalAuthEnv();
    const tokenA = makeFakeJwt(userA, 'a@mktraders.in');
    const tokenB = makeFakeJwt(userB, 'b@mktraders.in');
    mockSupabaseAuthUsers([
      { token: tokenA, id: userA, email: 'a@mktraders.in' },
      { token: tokenB, id: userB, email: 'b@mktraders.in' },
    ]);

    const now = new Date().toISOString();
    runtimeState.pushSubscriptions.push(
      {
        id: 'sub-a-cust-shared',
        userId: userA,
        roleScope: 'customer',
        endpoint: sharedEp,
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        deviceLabel: 'Shared Browser',
        userAgent: 'Chrome',
        isActive: true,
        lastSuccessAt: null,
        lastErrorAt: null,
        lastError: null,
        failureCount: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'sub-a-admin-shared',
        userId: userA,
        roleScope: 'admin',
        endpoint: sharedEp,
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        deviceLabel: 'Shared Browser',
        userAgent: 'Chrome',
        isActive: true,
        lastSuccessAt: null,
        lastErrorAt: null,
        lastError: null,
        failureCount: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'sub-a-other-device',
        userId: userA,
        roleScope: 'customer',
        endpoint: otherDeviceEp,
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        deviceLabel: 'Phone',
        userAgent: 'Firefox',
        isActive: true,
        lastSuccessAt: null,
        lastErrorAt: null,
        lastError: null,
        failureCount: 0,
        createdAt: now,
        updatedAt: now,
      },
    );

    // Same-account call by Account A must NOT relinquish Account A's own rows
    const sameRes = await handlePushRoutes(
      new Request('https://mktraders.in/api/push/relinquish-device', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ endpoint: sharedEp }),
      }),
      env,
      '/api/push/relinquish-device',
    );
    expect(sameRes?.status).toBe(200);
    expect((await sameRes?.json()) as Record<string, unknown>).toEqual({
      ok: true,
      relinquished: false,
    });
    expect(
      runtimeState.pushSubscriptions.filter((s) => s.userId === userA && s.isActive),
    ).toHaveLength(3);

    // Account B relinquishes foreign shared endpoint
    const relRes = await handlePushRoutes(
      new Request('https://mktraders.in/api/push/relinquish-device', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenB}`,
        },
        body: JSON.stringify({ endpoint: sharedEp }),
      }),
      env,
      '/api/push/relinquish-device',
    );
    expect(relRes?.status).toBe(200);
    expect((await relRes?.json()) as Record<string, unknown>).toEqual({
      ok: true,
      relinquished: true,
    });

    const aSharedRows = runtimeState.pushSubscriptions.filter(
      (s) => s.userId === userA && s.endpoint === sharedEp,
    );
    expect(aSharedRows.every((s) => !s.isActive)).toBe(true);
    const aOtherRow = runtimeState.pushSubscriptions.find((s) => s.id === 'sub-a-other-device');
    expect(aOtherRow?.isActive).toBe(true);
    // Must NEVER auto-subscribe Account B
    expect(runtimeState.pushSubscriptions.filter((s) => s.userId === userB)).toHaveLength(0);
  });

  it('invokes rpc/relinquish_push_endpoint_atomic in Supabase mode and surfaces 503 on DB error', async () => {
    const env = makeSupabaseEnv();
    const tokenB = makeFakeJwt(userB, 'b@mktraders.in');
    const rpcPayloads: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: userB, email: 'b@mktraders.in' }), {
          status: 200,
        });
      }
      if (url.includes('/rest/v1/rpc/check_rate_limit')) {
        return new Response(
          JSON.stringify([{ allowed: true, current_count: 1, retry_after_seconds: 0, locked: false }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/relinquish_push_endpoint_atomic')) {
        rpcPayloads.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ message: 'DB failure' }), { status: 503 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const res = await handlePushRoutes(
      new Request('https://mktraders.in/api/push/relinquish-device', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenB}`,
        },
        body: JSON.stringify({ endpoint: sharedEp }),
      }),
      env,
      '/api/push/relinquish-device',
    );
    expect(res?.status).toBe(503);
    expect(rpcPayloads).toEqual([{ p_calling_user_id: userB, p_endpoint: sharedEp }]);
  });
});

describe('D4 — Authoritative remainingActiveScopes on push subscription DELETE endpoints', () => {
  const dualUser = '00000000-0000-0000-0000-0000000000dd';
  const epShared = 'https://fcm.googleapis.com/fcm/send/dual-scope-browser';
  const epOther = 'https://updates.push.services.mozilla.com/wpush/v2/other-tab';

  it('returns remainingActiveScopes accurately when deleting customer/admin subscriptions by endpoint, by id, or via disable-all checkEndpoint', async () => {
    const env = makeSupabaseEnv();
    const token = makeFakeJwt(dualUser, 'dual@mktraders.in');

    const subCustId = '00000000-0000-0000-0000-000000000d01';
    const subAdminId = '00000000-0000-0000-0000-000000000d02';
    const subCustOtherId = '00000000-0000-0000-0000-000000000d03';

    const dbRows: Array<{
      id: string;
      user_id: string;
      role_scope: 'customer' | 'admin';
      endpoint: string;
      is_active: boolean;
    }> = [
      {
        id: subCustId,
        user_id: dualUser,
        role_scope: 'customer',
        endpoint: epShared,
        is_active: true,
      },
      {
        id: subAdminId,
        user_id: dualUser,
        role_scope: 'admin',
        endpoint: epShared,
        is_active: true,
      },
      {
        id: subCustOtherId,
        user_id: dualUser,
        role_scope: 'customer',
        endpoint: epOther,
        is_active: true,
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const urlStr =
        typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (urlStr.endsWith('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: dualUser, email: 'dual@mktraders.in' }), {
          status: 200,
        });
      }
      if (urlStr.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'super_admin' }]), { status: 200 });
      }
      if (urlStr.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (urlStr.includes('/rest/v1/push_subscriptions')) {
        const u = new URL(urlStr);
        const uidFilter = u.searchParams.get('user_id')?.replace(/^eq\./, '');
        const scopeFilter = u.searchParams.get('role_scope')?.replace(/^eq\./, '');
        const epFilter = u.searchParams.get('endpoint')?.replace(/^eq\./, '');
        const idFilter = u.searchParams.get('id')?.replace(/^eq\./, '');
        const activeFilter = u.searchParams.get('is_active');

        const matches = (r: (typeof dbRows)[number]) =>
          (!uidFilter || r.user_id === uidFilter) &&
          (!scopeFilter || r.role_scope === scopeFilter) &&
          (!epFilter || r.endpoint === epFilter) &&
          (!idFilter || r.id === idFilter) &&
          (activeFilter !== 'eq.true' || r.is_active);

        if (method === 'DELETE') {
          const deleted: typeof dbRows = [];
          for (let i = dbRows.length - 1; i >= 0; i -= 1) {
            if (matches(dbRows[i])) {
              deleted.push(dbRows[i]);
              dbRows.splice(i, 1);
            }
          }
          return new Response(
            JSON.stringify(deleted.map((r) => ({ id: r.id, endpoint: r.endpoint }))),
            { status: 200 },
          );
        }

        if (method === 'GET') {
          return new Response(
            JSON.stringify(dbRows.filter(matches).map((r) => ({ role_scope: r.role_scope }))),
            { status: 200 },
          );
        }
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    // 1. Delete customer scope for shared endpoint -> admin scope still active
    const delCustRes = await handlePushRoutes(
      new Request(
        `https://mktraders.in/api/customer/push/subscriptions?endpoint=${encodeURIComponent(epShared)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        },
      ),
      env,
      '/api/customer/push/subscriptions',
    );
    expect(delCustRes?.status).toBe(200);
    const delCustBody = (await delCustRes?.json()) as Record<string, unknown>;
    expect(delCustBody.remainingActiveScopes).toEqual(['admin']);
    expect(delCustBody.deletedEndpoint).toBe(epShared);

    // 2. Disable all customer devices with checkEndpoint=epShared -> admin still active on epShared
    const delAllCustRes = await handlePushRoutes(
      new Request(
        `https://mktraders.in/api/customer/push/subscriptions?checkEndpoint=${encodeURIComponent(epShared)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        },
      ),
      env,
      '/api/customer/push/subscriptions',
    );
    expect(delAllCustRes?.status).toBe(200);
    const delAllCustBody = (await delAllCustRes?.json()) as Record<string, unknown>;
    expect(delAllCustBody.remainingActiveScopes).toEqual(['admin']);

    // 3. Delete remaining admin scope by ID -> remainingActiveScopes is now []
    const delAdminByIdRes = await handlePushRoutes(
      new Request(`https://mktraders.in/api/admin/push/subscriptions/${subAdminId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      `/api/admin/push/subscriptions/${subAdminId}`,
    );
    expect(delAdminByIdRes?.status).toBe(200);
    const delAdminBody = (await delAdminByIdRes?.json()) as Record<string, unknown>;
    expect(delAdminBody.deletedEndpoint).toBe(epShared);
    expect(delAdminBody.remainingActiveScopes).toEqual([]);
  });
});

describe('D5 — Separate partial reporting in processPushOutbox and scheduled cron logs', () => {
  const userId = '00000000-0000-0000-0000-000000000505';
  const ep1 = 'https://fcm.googleapis.com/fcm/send/d5-device-1';
  const ep2 = 'https://updates.push.services.mozilla.com/wpush/v2/d5-device-2';

  function seedTwoDevices() {
    const now = new Date().toISOString();
    runtimeState.pushSubscriptions.push(
      {
        id: 'sub-d5-1',
        userId,
        roleScope: 'customer',
        endpoint: ep1,
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        deviceLabel: 'Device 1',
        userAgent: 'Chrome',
        isActive: true,
        lastSuccessAt: null,
        lastErrorAt: null,
        lastError: null,
        failureCount: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'sub-d5-2',
        userId,
        roleScope: 'customer',
        endpoint: ep2,
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        deviceLabel: 'Device 2',
        userAgent: 'Firefox',
        isActive: true,
        lastSuccessAt: null,
        lastErrorAt: null,
        lastError: null,
        failureCount: 0,
        createdAt: now,
        updatedAt: now,
      },
    );
  }

  function seedOutboxRow(id: string, attemptCount = 0, maxAttempts = 5) {
    const now = new Date(Date.now() - 1000).toISOString();
    runtimeState.pushOutbox.set(id, {
      id,
      eventKey: `evt:${id}`,
      eventType: 'order_confirmed',
      audience: 'customer',
      targetUserId: userId,
      orderNumber: 'MKT-D5-001',
      title: 'Order Confirmed',
      body: 'Confirmed',
      targetUrl: '/account',
      tag: id,
      status: 'pending',
      attemptCount,
      maxAttempts,
      nextRetryAt: now,
      deliveredCount: 0,
      lastError: null,
      sentAt: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  it('increments sent=1, partial=0 when all devices succeed', async () => {
    const env = makeEnv();
    seedTwoDevices();
    seedOutboxRow('outbox-full-success');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 201 }));

    const summary = await processPushOutbox(env, 10);
    expect(summary).toEqual({
      processed: 1,
      sent: 1,
      partial: 0,
      retried: 0,
      failed: 0,
      skipped: 0,
    });
    expect(runtimeState.pushOutbox.get('outbox-full-success')?.status).toBe('sent');
  });

  it('increments partial=1, sent=0 when one device succeeds and another fails permanently, and never reclaims terminal partial', async () => {
    const env = makeEnv();
    seedTwoDevices();
    seedOutboxRow('outbox-mixed-partial');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === ep1) return new Response('', { status: 201 });
      return new Response('Bad Request', { status: 400 });
    });

    const summary = await processPushOutbox(env, 10);
    expect(summary).toEqual({
      processed: 1,
      sent: 0,
      partial: 1,
      retried: 0,
      failed: 0,
      skipped: 0,
    });
    expect(runtimeState.pushOutbox.get('outbox-mixed-partial')?.status).toBe('partial');

    // Subsequent cron run must not re-claim terminal 'partial'
    const secondSummary = await processPushOutbox(env, 10, Date.now() + 60 * 60_000);
    expect(secondSummary).toEqual({
      processed: 0,
      sent: 0,
      partial: 0,
      retried: 0,
      failed: 0,
      skipped: 0,
    });
  });

  it('reports retried=1 before exhaustion and failed=1 on final exhaustion when all devices fail', async () => {
    const env = makeEnv();
    seedTwoDevices();
    seedOutboxRow('outbox-all-fail', 0, 2);

    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response('Unavailable', { status: 503 }),
    );

    const first = await processPushOutbox(env, 10);
    expect(first).toEqual({
      processed: 1,
      sent: 0,
      partial: 0,
      retried: 1,
      failed: 0,
      skipped: 0,
    });
    expect(runtimeState.pushOutbox.get('outbox-all-fail')?.status).toBe('pending');

    const second = await processPushOutbox(env, 10, Date.now() + 10 * 60_000);
    expect(second).toEqual({
      processed: 1,
      sent: 0,
      partial: 0,
      retried: 0,
      failed: 1,
      skipped: 0,
    });
    expect(runtimeState.pushOutbox.get('outbox-all-fail')?.status).toBe('failed');
  });

  it('exposes separate partial count in scheduled cron log output', async () => {
    const env = makeEnv();
    seedTwoDevices();
    seedOutboxRow('outbox-cron-partial');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === ep1) return new Response('', { status: 201 });
      return new Response('Invalid VAPID', { status: 400 });
    });

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const pendingTasks: Array<Promise<unknown>> = [];
    await workerHandler.scheduled(
      { cron: '*/5 * * * *', scheduledTime: Date.now() },
      env,
      {
        waitUntil(p: Promise<unknown>) {
          pendingTasks.push(p);
        },
      },
    );
    await Promise.all(pendingTasks);

    const cronLog = infoSpy.mock.calls.find(
      (call) => call[0] === '[cron] scheduled flush complete',
    );
    expect(cronLog).toBeTruthy();
    const payload = cronLog?.[1] as { push?: Record<string, unknown> };
    expect(payload.push).toEqual({
      processed: 1,
      sent: 0,
      partial: 1,
      retried: 0,
      failed: 0,
      skipped: 0,
    });
  });
});

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../fixtures/legacyProducts';
import { hmacSha256Base64, hmacSha256Hex } from '../../worker/lib/crypto';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import { toBase64Url } from '../../worker/lib/webPush';
import {
  computeWebhookRefundInrEquivalent,
  handlePaymentRoutes,
  reconcilePendingPayments,
} from '../../worker/modules/payments';
import { handlePushRoutes } from '../../worker/modules/push';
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
    RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_secret_n2',
    STRIPE_WEBHOOK_SECRET: 'whsec_n2_secret',
    CASHFREE_WEBHOOK_SECRET: 'cf_wh_secret_n2',
    PAYPAL_WEBHOOK_ID: 'wh_paypal_n2',
    PAYPAL_CLIENT_ID: 'pp_client_n2',
    PAYPAL_CLIENT_SECRET: 'pp_secret_n2',
    VAPID_PUBLIC_KEY: TEST_VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: TEST_VAPID_PRIVATE_KEY,
    VAPID_SUBJECT: 'mailto:orders@mktraders.in',
    ...overrides,
  } as Env;
}

function makeStoredOrder(overrides: Partial<StoredOrder> = {}): StoredOrder {
  const p = PRODUCTS[0];
  const v = p.variants[0];
  return {
    orderNumber: 'MKT-N2-ORDER-001',
    createdAt: new Date().toISOString(),
    paymentMethod: 'razorpay',
    paymentProvider: 'razorpay',
    paymentStatus: 'paid',
    fulfillmentStatus: 'delivered',
    gatewayOrderId: 'order_rzp_n2_001',
    gatewayPaymentId: 'pay_rzp_n2_001',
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
      fullName: 'N2 Test Buyer',
      phone: '+91 98765 43210',
      email: 'n2-buyer@mktraders.in',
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

async function sendSignedRazorpayWebhook(
  env: Env,
  bodyObj: Record<string, unknown>,
  eventId: string,
) {
  const rawBody = JSON.stringify(bodyObj);
  const sig = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, rawBody);
  const req = new Request('https://mktraders.in/api/payments/webhook/razorpay', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-razorpay-signature': sig,
      'x-razorpay-event-id': eventId,
    },
    body: rawBody,
  });
  return (await handlePaymentRoutes(req, env, '/api/payments/webhook/razorpay'))!;
}

async function sendSignedStripeWebhook(
  env: Env,
  bodyObj: Record<string, unknown>,
) {
  const rawBody = JSON.stringify(bodyObj);
  const ts = Math.floor(Date.now() / 1000);
  const sig = await hmacSha256Hex(env.STRIPE_WEBHOOK_SECRET!, `${ts}.${rawBody}`);
  const req = new Request('https://mktraders.in/api/payments/webhook/stripe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'stripe-signature': `t=${ts},v1=${sig}`,
    },
    body: rawBody,
  });
  return (await handlePaymentRoutes(req, env, '/api/payments/webhook/stripe'))!;
}

async function sendSignedCashfreeWebhook(
  env: Env,
  bodyObj: Record<string, unknown>,
) {
  const rawBody = JSON.stringify(bodyObj);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await hmacSha256Base64(env.CASHFREE_WEBHOOK_SECRET!, `${ts}${rawBody}`);
  const req = new Request('https://mktraders.in/api/payments/webhook/cashfree', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-webhook-timestamp': ts,
      'x-webhook-signature': sig,
    },
    body: rawBody,
  });
  return (await handlePaymentRoutes(req, env, '/api/payments/webhook/cashfree'))!;
}

async function sendVerifiedPayPalWebhook(
  env: Env,
  bodyObj: Record<string, unknown>,
) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/v1/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'pp_tok_n2' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/v1/notifications/verify-webhook-signature')) {
      return new Response(JSON.stringify({ verification_status: 'SUCCESS' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  });

  const rawBody = JSON.stringify(bodyObj);
  const req = new Request('https://mktraders.in/api/payments/webhook/paypal', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'paypal-transmission-id': 'tx-n2-1',
      'paypal-transmission-time': new Date().toISOString(),
      'paypal-cert-url': 'https://api.sandbox.paypal.com/cert',
      'paypal-auth-algo': 'SHA256withRSA',
      'paypal-transmission-sig': 'sig-n2',
    },
    body: rawBody,
  });
  return (await handlePaymentRoutes(req, env, '/api/payments/webhook/paypal'))!;
}

describe('N2 — Positive-subunit refunds & non-fabricated INR conversion across providers', () => {
  it('computes exact 2-decimal INR without fabricating INR 1 or truncating INR paise to 0', () => {
    // Genuine zero subunits -> 0
    expect(
      computeWebhookRefundInrEquivalent({
        refundSubunits: 0,
        refundCurrency: 'INR',
        expectedSubunits: 100000,
        orderTotalINR: 1000,
      }),
    ).toBe(0);

    // 40 paise INR -> 0.40 (NOT 0, NOT fabricated 1)
    expect(
      computeWebhookRefundInrEquivalent({
        refundSubunits: 40,
        refundCurrency: 'INR',
        expectedSubunits: 100000,
        orderTotalINR: 1000,
      }),
    ).toBe(0.4);

    // 1 paisa INR -> 0.01 (NOT 0, NOT fabricated 1)
    expect(
      computeWebhookRefundInrEquivalent({
        refundSubunits: 1,
        refundCurrency: 'INR',
        expectedSubunits: 100000,
        orderTotalINR: 1000,
      }),
    ).toBe(0.01);

    // Non-INR: 1 JPY on a 100,000 JPY / 200 INR order = 0.002 INR -> rounds to 0.00 (NOT fabricated 1!)
    expect(
      computeWebhookRefundInrEquivalent({
        refundSubunits: 1,
        refundCurrency: 'JPY',
        expectedSubunits: 100000,
        orderTotalINR: 200,
      }),
    ).toBe(0);

    // Non-INR: 1 JPY on a 1,000 JPY / 600 INR order = 0.60 INR (exact, NOT fabricated 1!)
    expect(
      computeWebhookRefundInrEquivalent({
        refundSubunits: 1,
        refundCurrency: 'JPY',
        expectedSubunits: 1000,
        orderTotalINR: 600,
      }),
    ).toBe(0.6);

    // Non-INR: 1 fil KWD (3-decimal) on a 10,000 fils / 2700 INR order = 0.27 INR
    expect(
      computeWebhookRefundInrEquivalent({
        refundSubunits: 1,
        refundCurrency: 'KWD',
        expectedSubunits: 10000,
        orderTotalINR: 2700,
      }),
    ).toBe(0.27);

    // Non-INR full refund caps to remainingRefundableINR
    expect(
      computeWebhookRefundInrEquivalent({
        refundSubunits: 1000,
        refundCurrency: 'USD',
        expectedSubunits: 1000,
        orderTotalINR: 850,
        remainingRefundableINR: 850,
      }),
    ).toBe(850);
  });

  it('records sub-rupee INR refunds (40 paise) accurately without discarding or fabricating INR 1 (Razorpay & Cashfree)', async () => {
    const env = makeEnv();
    // Razorpay 40 paise refund
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-N2-PAISE-RZP',
        gatewayOrderId: 'order_rzp_paise',
        gatewayPaymentId: 'pay_rzp_paise',
      }),
    );

    const rzpRes = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_rzp_40paise',
              payment_id: 'pay_rzp_paise',
              amount: 40,
              currency: 'INR',
            },
          },
          payment: {
            entity: {
              id: 'pay_rzp_paise',
              order_id: 'order_rzp_paise',
            },
          },
        },
      },
      'evt_rzp_40paise',
    );
    expect(rzpRes.status).toBe(200);
    const rzpBody = (await rzpRes.json()) as Record<string, unknown>;
    expect(rzpBody.ignored).toBeUndefined();
    expect(rzpBody.deferred).toBeUndefined();

    const rzpRefunds = getRuntimeOrderRefunds('MKT-N2-PAISE-RZP');
    expect(rzpRefunds).toHaveLength(1);
    expect(rzpRefunds[0].refundAmountSubunits).toBe(40);
    expect(rzpRefunds[0].amountINR).toBe(0.4);
    expect(rzpRefunds[0].status).toBe('processed');

    const rzpOrder = findRuntimeOrder('MKT-N2-PAISE-RZP')!;
    expect(rzpOrder.paymentStatus).toBe('partially_refunded');
    expect(rzpOrder.refundedSubunits).toBe(40);
    expect(rzpOrder.refundedINR).toBe(0.4); // F4: exact 2-decimal precision (NOT truncated to 0, NOT fabricated to 1)

    // Cashfree 0.40 INR refund
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-N2-PAISE-CF',
        paymentMethod: 'cashfree',
        paymentProvider: 'cashfree',
        gatewayOrderId: 'MKT-N2-PAISE-CF',
        gatewayPaymentId: 'cf_pay_paise',
      }),
    );

    const cfRes = await sendSignedCashfreeWebhook(env, {
      type: 'REFUND_STATUS_WEBHOOK',
      event_time: new Date().toISOString(),
      data: {
        refund: {
          order_id: 'MKT-N2-PAISE-CF',
          cf_refund_id: 'cf_rfnd_40paise',
          refund_amount: 0.4,
          refund_currency: 'INR',
          refund_status: 'SUCCESS',
        },
      },
    });
    expect(cfRes.status).toBe(200);
    const cfRefunds = getRuntimeOrderRefunds('MKT-N2-PAISE-CF');
    expect(cfRefunds).toHaveLength(1);
    expect(cfRefunds[0].refundAmountSubunits).toBe(40);
    expect(cfRefunds[0].amountINR).toBe(0.4);
    expect(findRuntimeOrder('MKT-N2-PAISE-CF')!.paymentStatus).toBe('partially_refunded');
    expect(findRuntimeOrder('MKT-N2-PAISE-CF')!.refundedINR).toBe(0.4); // F4: exact 2-decimal precision
  });

  it('defers positive-subunit refund whose INR equivalent rounds to 0.00 for manual review instead of discarding or fabricating INR 1 (Stripe)', async () => {
    const env = makeEnv();
    // 1 JPY out of 100,000 JPY on an order whose INR total is 200 -> 0.002 INR -> 0.00 INR
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-N2-TINY-STRIPE',
        paymentMethod: 'stripe',
        paymentProvider: 'stripe',
        gatewayOrderId: 'pi_stripe_jpy_001',
        gatewayPaymentId: 'pi_stripe_jpy_001',
        totalINR: 200,
        subtotalINR: 200,
        baseAmountINR: 200,
        baseAmountSubunits: 20000,
        presentmentCurrency: 'JPY',
        presentmentAmountSubunits: 100000,
        providerCurrency: 'JPY',
        providerAmountSubunits: 100000,
        currency: 'JPY',
      }),
    );

    const res = await sendSignedStripeWebhook(env, {
      id: 'evt_stripe_tiny_jpy_1',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_stripe_tiny_1jpy',
          payment_intent: 'pi_stripe_jpy_001',
          amount: 1,
          currency: 'jpy',
          status: 'succeeded',
          metadata: { order_number: 'MKT-N2-TINY-STRIPE' },
        },
      },
    });

    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.deferred).toBe(true);
    expect(body.manualReviewRequired).toBe(true);
    expect(body.reason).toBe('POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED');
    expect(body.refundId).toBe('re_stripe_tiny_1jpy');
    expect(body.refundCurrency).toBe('JPY');
    expect(body.refundSubunits).toBe(1);

    // Webhook must remain 'unresolved' (visible & recoverable), NOT 'processed'
    const whRecord = runtimeState.webhookEvents.get('stripe:evt_stripe_tiny_jpy_1');
    expect(whRecord?.status).toBe('unresolved');
    expect(whRecord?.lastError).toContain('POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED');

    // No fabricated refund row and no fabricated order balance
    expect(getRuntimeOrderRefunds('MKT-N2-TINY-STRIPE')).toHaveLength(0);
    const order = findRuntimeOrder('MKT-N2-TINY-STRIPE')!;
    expect(order.refundedINR).toBe(0);
    expect(order.paymentStatus).toBe('paid');

    // Order event logged + admin alert enqueued
    const reviewEvents = runtimeState.orderEvents.filter(
      (e) =>
        e.orderNumber === 'MKT-N2-TINY-STRIPE' &&
        e.eventType === 'webhook_refund_review_required',
    );
    expect(reviewEvents).toHaveLength(1);
    expect(reviewEvents[0].details).toMatchObject({
      refundId: 're_stripe_tiny_1jpy',
      refundCurrency: 'JPY',
      refundSubunits: 1,
    });

    // Duplicate delivery of the exact same tiny-positive webhook must remain idempotent
    const dupRes = await sendSignedStripeWebhook(env, {
      id: 'evt_stripe_tiny_jpy_1',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_stripe_tiny_1jpy',
          payment_intent: 'pi_stripe_jpy_001',
          amount: 1,
          currency: 'jpy',
          status: 'succeeded',
          metadata: { order_number: 'MKT-N2-TINY-STRIPE' },
        },
      },
    });
    expect(dupRes.status).toBe(202);
    expect(getRuntimeOrderRefunds('MKT-N2-TINY-STRIPE')).toHaveLength(0);
    expect(
      runtimeState.orderEvents.filter(
        (e) =>
          e.orderNumber === 'MKT-N2-TINY-STRIPE' &&
          e.eventType === 'webhook_refund_review_required',
      ),
    ).toHaveLength(1); // No duplicate order timeline spam on retry
  });

  it('skips cron retries for quarantined tiny-positive refunds and reconciles via explicit admin retry preserving stored positive INR', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-N2-RECONCILE-001',
        paymentMethod: 'stripe',
        paymentProvider: 'stripe',
        gatewayOrderId: 'pi_stripe_rec_001',
        gatewayPaymentId: 'pi_stripe_rec_001',
        totalINR: 200,
        subtotalINR: 200,
        baseAmountINR: 200,
        baseAmountSubunits: 20000,
        presentmentCurrency: 'JPY',
        presentmentAmountSubunits: 100000,
        providerCurrency: 'JPY',
        providerAmountSubunits: 100000,
        currency: 'JPY',
      }),
    );

    // 1. Tiny positive webhook arrives while unmatched -> durably quarantined (not scheduled for cron retries)
    const firstRes = await sendSignedStripeWebhook(env, {
      id: 'evt_stripe_rec_1',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_stripe_rec_1jpy',
          payment_intent: 'pi_stripe_rec_001',
          amount: 1,
          currency: 'jpy',
          status: 'succeeded',
          metadata: { order_number: 'MKT-N2-RECONCILE-001' },
        },
      },
    });
    expect(firstRes.status).toBe(202);
    const whAfterFirst = runtimeState.webhookEvents.get('stripe:evt_stripe_rec_1');
    expect(whAfterFirst?.status).toBe('unresolved');
    expect(whAfterFirst?.reviewRequired).toBe(true);
    expect(whAfterFirst?.quarantineReason).toBe('POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED');
    expect(whAfterFirst?.nextRetryAt).toBeNull();

    // Durable open financial reconciliation record preserves original currency and minor units without fabricating INR
    const openRecon = runtimeState.financialReconciliationRecords.find(
      (r) => r.orderNumber === 'MKT-N2-RECONCILE-001' && r.recordType === 'tiny_positive_zero_inr_refund',
    );
    expect(openRecon).toBeTruthy();
    expect(openRecon?.status).toBe('open');
    expect(openRecon?.currency).toBe('JPY');
    expect(openRecon?.minorUnits).toBe(1);

    // 2. Cron reconcilePendingPayments must NOT keep retrying quarantined review_required events
    const recSummary = await reconcilePendingPayments(env);
    expect(recSummary.resolvedWebhooksCount).toBe(0);
    expect(runtimeState.webhookEvents.get('stripe:evt_stripe_rec_1')?.status).toBe('unresolved');
    expect(runtimeState.webhookEvents.get('stripe:evt_stripe_rec_1')?.attemptCount).toBe(1);

    // 3. Admin creates the authoritative pending refund record matching (provider, currency, 1 JPY) with 0.01 INR
    //    and explicitly triggers POST /api/admin/payments/unresolved-webhooks/stripe/evt_stripe_rec_1/retry
    const supaEnv = makeEnv({
      SUPABASE_URL: 'https://supa-n2.supabase.co',
      SUPABASE_ANON_KEY: 'anon-n2',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-n2',
    });
    const storedWh = runtimeState.webhookEvents.get('stripe:evt_stripe_rec_1')!;
    const dbOrders = [...runtimeState.orders];
    const dbRefunds: Array<Record<string, unknown>> = [
      {
        id: 'rfnd_pending_rec_1',
        order_number: 'MKT-N2-RECONCILE-001',
        provider: 'stripe',
        gateway_refund_id: null,
        amount_inr: 0.01,
        refund_currency: 'JPY',
        refund_amount_subunits: 1,
        idempotency_key: 'admin:rec:1',
        reason: 'Reviewed micro-refund reconciliation',
        status: 'pending',
        error_message: null,
        created_at: new Date(Date.now() - 60_000).toISOString(),
        updated_at: new Date(Date.now() - 60_000).toISOString(),
      },
    ];
    const dbRecon: Array<Record<string, unknown>> = [
      {
        id: openRecon!.id,
        dedup_key: openRecon!.dedupKey,
        record_type: openRecon!.recordType,
        status: 'open',
        order_number: openRecon!.orderNumber,
        currency: 'JPY',
        minor_units: 1,
        details: openRecon!.details,
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '00000000-0000-0000-0000-000000000099', email: 'admin@mktraders.in' }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'super_admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/processed_webhooks')) {
        return new Response(
          JSON.stringify([
            {
              provider: storedWh.provider,
              event_id: storedWh.eventId,
              event_type: storedWh.eventType,
              status: storedWh.status,
              attempt_count: storedWh.attemptCount,
              review_required: storedWh.reviewRequired,
              quarantine_reason: storedWh.quarantineReason,
              last_error: storedWh.lastError,
              next_retry_at: storedWh.nextRetryAt,
              order_number: storedWh.orderNumber,
              payload: storedWh.payload,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/begin_webhook_processing')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        expect(body.p_allow_quarantined_retry).toBe(true);
        storedWh.status = 'processing';
        storedWh.attemptCount += 1;
        return new Response(
          JSON.stringify([{ outcome: 'claimed', attempt_count: storedWh.attemptCount }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/orders')) {
        if (method === 'PATCH') {
          const patch = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          Object.assign(dbOrders[0], {
            paymentStatus: patch.payment_status ?? dbOrders[0].paymentStatus,
            refundedINR: patch.refunded_inr ?? dbOrders[0].refundedINR,
          });
          return new Response(JSON.stringify([{ id: 'ord-patched' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        const ord = dbOrders[0];
        return new Response(
          JSON.stringify([
            {
              id: 'ord-n2-rec-1',
              order_number: ord.orderNumber,
              payment_method: ord.paymentMethod,
              payment_provider: ord.paymentProvider,
              payment_status: ord.paymentStatus,
              fulfillment_status: ord.fulfillmentStatus,
              gateway_order_id: ord.gatewayOrderId,
              gateway_payment_id: ord.gatewayPaymentId,
              total_inr: ord.totalINR,
              refunded_inr: ord.refundedINR || 0,
              currency: ord.currency,
              payment_currency: ord.currency,
              presentment_currency: ord.presentmentCurrency,
              presentment_amount_subunits: ord.presentmentAmountSubunits,
              provider_currency: ord.providerCurrency,
              provider_amount_subunits: ord.providerAmountSubunits,
              payload: ord,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/order_refunds')) {
        return new Response(JSON.stringify(dbRefunds), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/record_webhook_refund_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        const target = dbRefunds[0];
        target.status = 'processed';
        target.gateway_refund_id = body.p_gateway_refund_id;
        dbOrders[0].paymentStatus = 'partially_refunded';
        dbOrders[0].refundedINR = Number(target.amount_inr);
        return new Response(
          JSON.stringify([
            {
              ok: true,
              code: 'UPDATED',
              refund_id: target.id,
              refund_status: 'processed',
              cumulative_refunded_inr: Number(target.amount_inr),
              cumulative_refunded_subunits: Number(target.refund_amount_subunits),
              order_payment_status: 'partially_refunded',
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/financial_reconciliation_records') && method === 'PATCH') {
        const patch = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        dbRecon[0].status = patch.status;
        return new Response(null, { status: 204 });
      }
      if (url.includes('/rest/v1/rpc/complete_webhook_processing')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        storedWh.status = 'processed';
        storedWh.reviewRequired = false;
        storedWh.resolvedAction = String(body.p_resolved_action || '');
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const token = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'admin@mktraders.in');
    const retryRes = await handlePaymentRoutes(
      new Request(
        'https://mktraders.in/api/admin/payments/unresolved-webhooks/stripe/evt_stripe_rec_1/retry',
        { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      ),
      supaEnv,
      '/api/admin/payments/unresolved-webhooks/stripe/evt_stripe_rec_1/retry',
    );
    expect(retryRes?.status).toBe(200);
    const retryBody = (await retryRes!.json()) as { ok: boolean; kind: string };
    expect(retryBody.ok).toBe(true);
    expect(retryBody.kind).toBe('processed');
    expect(storedWh.status).toBe('processed');
    expect(storedWh.resolvedAction).toBe('admin_retried');
    expect(dbRefunds[0].status).toBe('processed');
    expect(dbRefunds[0].gateway_refund_id).toBe('re_stripe_rec_1jpy');
    expect(dbRefunds[0].amount_inr).toBe(0.01);
    expect(dbOrders[0].paymentStatus).toBe('partially_refunded');
    expect(dbOrders[0].refundedINR).toBe(0.01);
    expect(dbRecon[0].status).toBe('resolved');
  });

  it('distinguishes genuine zero-subunit refund from tiny-positive refund (PayPal & Razorpay)', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-N2-ZERO-RZP',
        gatewayOrderId: 'order_rzp_zero',
        gatewayPaymentId: 'pay_rzp_zero',
      }),
    );

    const zeroRes = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_rzp_genuine_zero',
              payment_id: 'pay_rzp_zero',
              amount: 0,
              currency: 'INR',
            },
          },
          payment: {
            entity: {
              id: 'pay_rzp_zero',
              order_id: 'order_rzp_zero',
            },
          },
        },
      },
      'evt_rzp_genuine_zero',
    );
    expect(zeroRes.status).toBe(200);
    const zeroBody = (await zeroRes.json()) as Record<string, unknown>;
    expect(zeroBody.ignored).toBe(true);
    expect(zeroBody.reason).toBe('UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED');
    expect(getRuntimeOrderRefunds('MKT-N2-ZERO-RZP')).toHaveLength(0);
    expect(findRuntimeOrder('MKT-N2-ZERO-RZP')!.paymentStatus).toBe('paid');

    // PayPal: genuine 0.00 refund is ignored, whereas tiny positive 1 JPY refund is deferred for review
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-N2-PP-JPY',
        paymentMethod: 'paypal',
        paymentProvider: 'paypal',
        gatewayOrderId: 'pp_ord_jpy_001',
        gatewayPaymentId: 'pp_cap_jpy_001',
        totalINR: 200,
        subtotalINR: 200,
        baseAmountINR: 200,
        baseAmountSubunits: 20000,
        presentmentCurrency: 'JPY',
        presentmentAmountSubunits: 100000,
        providerCurrency: 'JPY',
        providerAmountSubunits: 100000,
        currency: 'JPY',
      }),
    );

    const ppZeroRes = await sendVerifiedPayPalWebhook(env, {
      id: 'WH-PP-ZERO-1',
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource: {
        id: 'pp_rfnd_zero_1',
        custom_id: 'MKT-N2-PP-JPY',
        amount: { currency_code: 'JPY', value: '0' },
        supplementary_data: { related_ids: { order_id: 'pp_ord_jpy_001' } },
      },
    });
    expect(ppZeroRes.status).toBe(200);
    const ppZeroBody = (await ppZeroRes.json()) as Record<string, unknown>;
    expect(ppZeroBody.ignored).toBe(true);
    expect(ppZeroBody.reason).toBe('UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED');

    const ppTinyRes = await sendVerifiedPayPalWebhook(env, {
      id: 'WH-PP-TINY-1',
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource: {
        id: 'pp_rfnd_tiny_1jpy',
        custom_id: 'MKT-N2-PP-JPY',
        amount: { currency_code: 'JPY', value: '1' },
        supplementary_data: { related_ids: { order_id: 'pp_ord_jpy_001' } },
      },
    });
    expect(ppTinyRes.status).toBe(202);
    const ppTinyBody = (await ppTinyRes.json()) as Record<string, unknown>;
    expect(ppTinyBody.deferred).toBe(true);
    expect(ppTinyBody.manualReviewRequired).toBe(true);
    expect(ppTinyBody.reason).toBe('POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED');
    expect(getRuntimeOrderRefunds('MKT-N2-PP-JPY')).toHaveLength(0);
    expect(findRuntimeOrder('MKT-N2-PP-JPY')!.refundedINR).toBe(0);
  });
});

describe('N6 — Worker authoritative GET /api/push/endpoint-scopes', () => {
  it('enforces authentication, validates endpoint URL, and returns accurate remaining active scopes', async () => {
    const token = makeFakeJwt('user-n6-dual', 'dual@mktraders.in');
    const env = makeEnv({
      SUPABASE_URL: 'https://n6-auth.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: 'user-n6-dual', email: 'dual@mktraders.in' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const endpoint = 'https://fcm.googleapis.com/fcm/send/n6-dual-endpoint';

    // 1. Unauthenticated -> 401
    const unauthRes = await handlePushRoutes(
      new Request(`https://mktraders.in/api/push/endpoint-scopes?endpoint=${encodeURIComponent(endpoint)}`),
      env,
      '/api/push/endpoint-scopes',
    );
    expect(unauthRes?.status).toBe(401);

    // 2. Invalid endpoint URL -> 400
    const badRes = await handlePushRoutes(
      new Request('https://mktraders.in/api/push/endpoint-scopes?endpoint=http://evil.local/push', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      '/api/push/endpoint-scopes',
    );
    expect(badRes?.status).toBe(400);

    // 3. Seed both customer and admin scopes on the same endpoint
    runtimeState.pushSubscriptions.push(
      {
        id: 'sub-cust-n6',
        userId: 'user-n6-dual',
        roleScope: 'customer',
        endpoint,
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        userAgent: 'Vitest',
        deviceLabel: 'Chrome',
        isActive: true,
        lastSuccessAt: null,
        lastUsedAt: null,
        lastError: null,
        failureCount: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'sub-admin-n6',
        userId: 'user-n6-dual',
        roleScope: 'admin',
        endpoint,
        p256dh: TEST_SUB_P256DH,
        auth: TEST_SUB_AUTH,
        userAgent: 'Vitest',
        deviceLabel: 'Chrome',
        isActive: true,
        lastSuccessAt: null,
        lastUsedAt: null,
        lastError: null,
        failureCount: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    );

    const bothRes = await handlePushRoutes(
      new Request(`https://mktraders.in/api/push/endpoint-scopes?endpoint=${encodeURIComponent(endpoint)}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      '/api/push/endpoint-scopes',
    );
    expect(bothRes?.status).toBe(200);
    const bothBody = (await bothRes!.json()) as { ok: boolean; remainingActiveScopes: string[] };
    expect(bothBody.ok).toBe(true);
    expect(bothBody.remainingActiveScopes.sort()).toEqual(['admin', 'customer']);

    // Delete customer scope -> admin still remains
    await handlePushRoutes(
      new Request(
        `https://mktraders.in/api/customer/push/subscriptions?endpoint=${encodeURIComponent(endpoint)}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      ),
      env,
      '/api/customer/push/subscriptions',
    );

    const adminOnlyRes = await handlePushRoutes(
      new Request(`https://mktraders.in/api/push/endpoint-scopes?endpoint=${encodeURIComponent(endpoint)}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      '/api/push/endpoint-scopes',
    );
    const adminOnlyBody = (await adminOnlyRes!.json()) as { remainingActiveScopes: string[] };
    expect(adminOnlyBody.remainingActiveScopes).toEqual(['admin']);

    // Remove admin scope -> zero remaining scopes
    runtimeState.pushSubscriptions = runtimeState.pushSubscriptions.filter(
      (s) => s.id !== 'sub-admin-n6',
    );
    const noneRes = await handlePushRoutes(
      new Request(`https://mktraders.in/api/push/endpoint-scopes?endpoint=${encodeURIComponent(endpoint)}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      '/api/push/endpoint-scopes',
    );
    const noneBody = (await noneRes!.json()) as { remainingActiveScopes: string[] };
    expect(noneBody.remainingActiveScopes).toEqual([]);
  });
});

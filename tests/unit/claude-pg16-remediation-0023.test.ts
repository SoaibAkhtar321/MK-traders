import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../fixtures/legacyProducts';
import { hmacSha256Hex } from '../../worker/lib/crypto';
import {
  beginWebhookProcessing,
  completeWebhookProcessing,
  deferWebhookProcessing,
  failWebhookProcessing,
  listFinancialReconciliationRecords,
  resetRuntimeState,
  runtimeState,
} from '../../worker/lib/state';
import { handleOrderRoutes } from '../../worker/modules/orders';
import {
  handlePaymentRoutes,
  parseProviderAmountStrict,
} from '../../worker/modules/payments';
import type {
  Env,
  FinancialReconciliationRecord,
  StoredOrder,
  WebhookProcessingRecord,
} from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    REQUIRE_ADMIN_MFA: 'false',
    RAZORPAY_KEY_ID: 'rzp_live_0023',
    RAZORPAY_KEY_SECRET: 'rzp_sec_0023',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_secret_0023',
    STRIPE_SECRET_KEY: 'sk_live_0023',
    STRIPE_WEBHOOK_SECRET: 'whsec_0023_secret',
    CASHFREE_CLIENT_ID: 'cf_id_0023',
    CASHFREE_CLIENT_SECRET: 'cf_sec_0023',
    CASHFREE_WEBHOOK_SECRET: 'cf_wh_secret_0023',
    PAYPAL_CLIENT_ID: 'pp_client_0023',
    PAYPAL_CLIENT_SECRET: 'pp_secret_0023',
    PAYPAL_WEBHOOK_ID: 'wh_paypal_0023',
    ...overrides,
  } as Env;
}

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

function makeStoredOrder(overrides: Partial<StoredOrder> = {}): StoredOrder {
  const p = PRODUCTS[0];
  const v = p.variants[0];
  return {
    orderNumber: 'MKT-0023-ORDER-1',
    createdAt: new Date().toISOString(),
    paymentMethod: 'razorpay',
    paymentProvider: 'razorpay',
    paymentStatus: 'paid',
    fulfillmentStatus: 'delivered',
    gatewayOrderId: 'order_rzp_0023_1',
    gatewayPaymentId: 'pay_rzp_0023_1',
    subtotalINR: 1000,
    discountINR: 0,
    taxINR: 0,
    shippingINR: 0,
    totalINR: 1000,
    currency: 'INR',
    paymentCurrency: 'INR',
    baseAmountINR: 1000,
    baseAmountSubunits: 100000,
    presentmentCurrency: 'INR',
    presentmentAmountSubunits: 100000,
    providerCurrency: 'INR',
    providerAmountSubunits: 100000,
    fxRateUsed: 1,
    fxRateSource: 'base',
    fxRateTimestamp: new Date().toISOString(),
    settlementCurrency: 'INR',
    disputeStatus: 'none',
    refundedINR: 0,
    refundedSubunits: 0,
    customer: {
      fullName: 'Test Buyer 0023',
      phone: '+91 98765 43210',
      email: 'buyer0023@mktraders.in',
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
  const ts = String(Math.floor(Date.now() / 1000));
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

function sendSignedPayPalWebhook(
  env: Env,
  bodyObj: Record<string, unknown>,
  ordersMock?: StoredOrder[],
  webhooksMock?: Map<string, WebhookProcessingRecord>,
) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, _init) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/v1/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'pp_tok_0023' }), { status: 200 });
    }
    if (url.includes('/v1/notifications/verify-webhook-signature')) {
      return new Response(JSON.stringify({ verification_status: 'SUCCESS' }), { status: 200 });
    }
    if (url.includes('.supabase.co')) {
      // Minimal fallback if not testing Supabase directly
      return new Response(JSON.stringify([]), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  });
  void ordersMock;
  void webhooksMock;

  const req = new Request('https://mktraders.in/api/payments/webhook/paypal', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'paypal-transmission-id': 'tx-pp-0023',
      'paypal-transmission-time': new Date().toISOString(),
      'paypal-cert-url': 'https://api.sandbox.paypal.com/cert',
      'paypal-auth-algo': 'SHA256withRSA',
      'paypal-transmission-sig': 'sig-pp-0023',
    },
    body: JSON.stringify(bodyObj),
  });
  return handlePaymentRoutes(req, env, '/api/payments/webhook/paypal').then((r) => r!);
}

afterEach(() => {
  vi.restoreAllMocks();
  resetRuntimeState();
});

describe('F4 — Migration 0023 SQL & non-lowering legacy refund floor guarantees', () => {
  it('defines non-lowering backfill SQL, 1:1 matching, and reconciliation logging in migration 0023', () => {
    const sql23 = readFileSync(
      join(
        process.cwd(),
        'supabase',
        'migrations',
        '0023_remediate_financial_backfill_and_webhook_edge_cases.sql',
      ),
      'utf8',
    );
    expect(sql23).toContain('CREATE TABLE IF NOT EXISTS public.financial_reconciliation_records');
    expect(sql23).toContain('GREATEST(v_prev_refunded_inr, v_next_refunded_inr)');
    expect(sql23).toContain('backfill_legacy_refund_discrepancy');
    expect(sql23).toContain('backfill_over_refund_discrepancy');
    expect(sql23).toContain('ambiguous_refund_pair');
    expect(sql23).toContain('backfill_0022_payload_mismatch');
    expect(sql23).toContain('IF v_pair.u_cnt = 1 AND v_pair.w_cnt = 1 THEN');
    // Historical migrations 0001..0022 remain preserved cleanly
    const sql22 = readFileSync(
      join(
        process.cwd(),
        'supabase',
        'migrations',
        '0022_remediate_refund_currency_and_webhook_findings.sql',
      ),
      'utf8',
    );
    expect(sql22).toContain('ALTER COLUMN refunded_inr TYPE numeric(12, 2)');
  });

  it('never lowers existing orders.refundedINR when new refund webhooks arrive on legacy-credited orders', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-F4-LEGACY-1',
        gatewayOrderId: 'order_rzp_leg_1',
        gatewayPaymentId: 'pay_rzp_leg_1',
        totalINR: 1000,
        paymentStatus: 'partially_refunded',
        refundedINR: 400, // Legacy floor with 0 existing order_refunds rows
        refundedSubunits: 40000,
      }),
    );

    const res = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_rzp_leg_new_200',
              payment_id: 'pay_rzp_leg_1',
              amount: 20000,
              currency: 'INR',
            },
          },
          payment: { entity: { id: 'pay_rzp_leg_1', order_id: 'order_rzp_leg_1' } },
        },
      },
      'evt_rzp_leg_1',
    );
    expect(res.status).toBe(200);

    const updatedOrder = runtimeState.orders.find((o) => o.orderNumber === 'MKT-F4-LEGACY-1')!;
    // Must accumulate cleanly: 400 legacy floor + 200 new = 600 INR (never drop to 200!)
    expect(updatedOrder.refundedINR).toBe(600);
    expect(updatedOrder.paymentStatus).toBe('partially_refunded');
  });
});

describe('F5 — Webhook completion resolution fields, quarantined redelivery, and strict /resolve evidence', () => {
  it('F5-A: keeps resolvedAt / resolvedAction / resolvedBy null on normal webhooks while recording explicit admin/cron actions', async () => {
    const env = makeEnv();
    await beginWebhookProcessing(env, 'razorpay', 'evt_normal_1', 'payment.captured', { ok: true });
    await completeWebhookProcessing(env, 'razorpay', 'evt_normal_1');

    const normalRec = runtimeState.webhookEvents.get('razorpay:evt_normal_1')!;
    expect(normalRec.status).toBe('processed');
    expect(normalRec.resolvedAt).toBeNull();
    expect(normalRec.resolvedAction).toBeNull();
    expect(normalRec.resolvedBy).toBeNull();

    // Auto-replayed cron completion sets resolvedAction='auto_replayed'
    await beginWebhookProcessing(env, 'razorpay', 'evt_cron_1', 'payment.captured', { ok: true });
    await completeWebhookProcessing(env, 'razorpay', 'evt_cron_1', {
      resolvedAction: 'auto_replayed',
    });
    const cronRec = runtimeState.webhookEvents.get('razorpay:evt_cron_1')!;
    expect(cronRec.resolvedAction).toBe('auto_replayed');
    expect(cronRec.resolvedAt).toBeTruthy();

    // Queue=resolved in admin endpoint excludes normal webhook evt_normal_1 and includes evt_cron_1
    const supaEnv = makeEnv({
      SUPABASE_URL: 'https://supa-f5a.supabase.co',
      SUPABASE_ANON_KEY: 'anon-f5a',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-f5a',
    });
    const allRows = [normalRec, cronRec];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '00000000-0000-0000-0000-000000000099', email: 'admin@mktraders.in' }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/processed_webhooks')) {
        const parsed = new URL(url);
        const filtered =
          parsed.searchParams.get('resolved_action') === 'not.is.null'
            ? allRows.filter((r) => r.status === 'processed' && Boolean(r.resolvedAction))
            : allRows;
        return new Response(
          JSON.stringify(
            filtered.map((r) => ({
              provider: r.provider,
              event_id: r.eventId,
              event_type: r.eventType,
              status: r.status,
              attempt_count: r.attemptCount,
              review_required: r.reviewRequired,
              quarantine_reason: r.quarantineReason,
              last_error: r.lastError,
              next_retry_at: r.nextRetryAt,
              order_number: r.orderNumber,
              resolved_at: r.resolvedAt,
              resolved_by: r.resolvedBy,
              resolved_action: r.resolvedAction,
              resolution_notes: r.resolutionNotes,
              started_at: r.startedAt,
              processed_at: r.processedAt,
              updated_at: r.updatedAt,
              payload: r.payload,
            })),
          ),
          { status: 200, headers: { 'content-range': `0-0/${filtered.length}` } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const token = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'admin@mktraders.in');
    const resolvedRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/admin/payments/unresolved-webhooks?queue=resolved', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      supaEnv,
      '/api/admin/payments/unresolved-webhooks',
    );
    expect(resolvedRes?.status).toBe(200);
    const body = (await resolvedRes!.json()) as { items: Array<{ eventId: string }> };
    expect(body.items.map((i) => i.eventId)).toEqual(['evt_cron_1']);
  });

  it('F5-B: gateway redelivery returns 202 quarantined without clearing quarantine state, and fail/defer preserve flags', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-F5B-ORD',
        gatewayOrderId: 'order_rzp_f5b',
        gatewayPaymentId: 'pay_rzp_f5b',
      }),
    );

    const payload = {
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_bad_f5b',
            payment_id: 'pay_rzp_f5b',
            amount: -100, // Malformed negative refund amount -> quarantine
            currency: 'INR',
          },
        },
        payment: { entity: { id: 'pay_rzp_f5b', order_id: 'order_rzp_f5b' } },
      },
    };

    const first = await sendSignedRazorpayWebhook(env, payload, 'evt_f5b_1');
    expect(first.status).toBe(202);
    const recAfterFirst = { ...runtimeState.webhookEvents.get('razorpay:evt_f5b_1')! };
    expect(recAfterFirst.reviewRequired).toBe(true);
    expect(recAfterFirst.quarantineReason).toBe('MALFORMED_WEBHOOK_AMOUNT');
    expect(recAfterFirst.attemptCount).toBe(1);

    // Gateway redelivery of the exact same quarantined event must return 202 without incrementing attemptCount or clearing reviewRequired
    const redelivery = await sendSignedRazorpayWebhook(env, payload, 'evt_f5b_1');
    expect(redelivery.status).toBe(202);
    const redeliveryJson = (await redelivery.json()) as { quarantined?: boolean; status?: string };
    expect(redeliveryJson.quarantined).toBe(true);
    expect(redeliveryJson.status).toBe('unresolved');
    const recAfterRedelivery = runtimeState.webhookEvents.get('razorpay:evt_f5b_1')!;
    expect(recAfterRedelivery.reviewRequired).toBe(true);
    expect(recAfterRedelivery.quarantineReason).toBe('MALFORMED_WEBHOOK_AMOUNT');
    expect(recAfterRedelivery.lastError).toBe(recAfterFirst.lastError);
    expect(recAfterRedelivery.attemptCount).toBe(1);

    // failWebhookProcessing and deferWebhookProcessing must preserve quarantine flags and nextRetryAt = null
    await failWebhookProcessing(env, 'razorpay', 'evt_f5b_1', 'Transient fail check');
    expect(runtimeState.webhookEvents.get('razorpay:evt_f5b_1')?.reviewRequired).toBe(true);
    expect(runtimeState.webhookEvents.get('razorpay:evt_f5b_1')?.status).toBe('unresolved');
    await deferWebhookProcessing(
      env,
      'razorpay',
      'evt_f5b_1',
      'Deferred check',
      new Date(Date.now() + 60_000).toISOString(),
    );
    expect(runtimeState.webhookEvents.get('razorpay:evt_f5b_1')?.reviewRequired).toBe(true);
    expect(runtimeState.webhookEvents.get('razorpay:evt_f5b_1')?.nextRetryAt).toBeNull();
  });

  it('F5-C: /resolve rejects nonexistent, provider-mismatched, and unverified orderNumber hints (422) without polluting order_events', async () => {
    const supaEnv = makeEnv({
      SUPABASE_URL: 'https://supa-f5c.supabase.co',
      SUPABASE_ANON_KEY: 'anon-f5c',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-f5c',
    });
    const token = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'super@mktraders.in');

    const dbOrders: StoredOrder[] = [
      makeStoredOrder({
        orderNumber: 'MKT-F5C-STRIPE',
        paymentProvider: 'stripe',
        paymentMethod: 'stripe',
        gatewayOrderId: 'pi_f5c_stripe',
        gatewayPaymentId: 'pi_f5c_stripe',
      }),
      makeStoredOrder({
        orderNumber: 'MKT-F5C-UNRELATED',
        paymentProvider: 'razorpay',
        gatewayOrderId: 'order_rzp_unrelated',
        gatewayPaymentId: 'pay_rzp_unrelated',
      }),
      makeStoredOrder({
        orderNumber: 'MKT-F5C-MATCHED',
        paymentProvider: 'razorpay',
        gatewayOrderId: 'order_rzp_matched',
        gatewayPaymentId: 'pay_rzp_matched',
      }),
    ];
    const whRecord: WebhookProcessingRecord = {
      provider: 'razorpay',
      eventId: 'evt_f5c_q1',
      eventType: 'payment.captured',
      status: 'unresolved',
      attemptCount: 1,
      reviewRequired: true,
      quarantineReason: 'MANUAL_CHECK',
      lastError: 'Needs manual check',
      orderNumber: null,
      payload: {
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_rzp_matched', amount: 100000, currency: 'INR' } } },
      },
      startedAt: new Date().toISOString(),
      processedAt: null,
      updatedAt: new Date().toISOString(),
    };
    const loggedOrderEvents: Array<Record<string, unknown>> = [];
    const loggedAudits: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '00000000-0000-0000-0000-000000000099', email: 'super@mktraders.in' }),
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
              provider: whRecord.provider,
              event_id: whRecord.eventId,
              event_type: whRecord.eventType,
              status: whRecord.status,
              attempt_count: whRecord.attemptCount,
              review_required: whRecord.reviewRequired,
              quarantine_reason: whRecord.quarantineReason,
              order_number: whRecord.orderNumber,
              payload: whRecord.payload,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/orders')) {
        const parsed = new URL(url);
        const ordNum = parsed.searchParams.get('order_number')?.replace(/^eq\./, '');
        const matched = dbOrders.filter((o) => o.orderNumber === ordNum);
        return new Response(
          JSON.stringify(
            matched.map((o) => ({
              id: `uuid-${o.orderNumber}`,
              order_number: o.orderNumber,
              payment_provider: o.paymentProvider,
              gateway_order_id: o.gatewayOrderId,
              gateway_payment_id: o.gatewayPaymentId,
              payload: o,
            })),
          ),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/order_events') && method === 'POST') {
        loggedOrderEvents.push(JSON.parse(String(init?.body || '{}')));
        return new Response(null, { status: 201 });
      }
      if (url.includes('/rest/v1/audit_logs') && method === 'POST') {
        loggedAudits.push(JSON.parse(String(init?.body || '{}')));
        return new Response(null, { status: 201 });
      }
      if (url.includes('/rest/v1/rpc/resolve_unresolved_webhook_event_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        const nowIso = new Date().toISOString();
        whRecord.status = 'processed';
        whRecord.orderNumber = body.p_order_number ? String(body.p_order_number) : whRecord.orderNumber;
        return new Response(
          JSON.stringify([
            {
              ok: true,
              code: 'RESOLVED',
              status: 'processed',
              resolved_at: nowIso,
              resolved_action: body.p_action,
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const sendResolve = (orderNumber: string) =>
      handlePaymentRoutes(
        new Request(
          'https://mktraders.in/api/admin/payments/unresolved-webhooks/razorpay/evt_f5c_q1/resolve',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ action: 'mark_resolved', orderNumber }),
          },
        ),
        supaEnv,
        '/api/admin/payments/unresolved-webhooks/razorpay/evt_f5c_q1/resolve',
      );

    // 1. Nonexistent orderNumber -> 422 ORDER_NOT_FOUND
    const resMissing = await sendResolve('MKT-DOES-NOT-EXIST');
    expect(resMissing?.status).toBe(422);
    expect(((await resMissing!.json()) as { code: string }).code).toBe('ORDER_NOT_FOUND');

    // 2. Wrong provider -> 422 ORDER_ASSOCIATION_MISMATCH
    const resProvider = await sendResolve('MKT-F5C-STRIPE');
    expect(resProvider?.status).toBe(422);
    expect(((await resProvider!.json()) as { code: string }).code).toBe('ORDER_ASSOCIATION_MISMATCH');

    // 3. Unrelated existing Razorpay order with zero evidence -> 422 UNVERIFIED_ORDER_ASSOCIATION
    const resUnverified = await sendResolve('MKT-F5C-UNRELATED');
    expect(resUnverified?.status).toBe(422);
    expect(((await resUnverified!.json()) as { code: string }).code).toBe('UNVERIFIED_ORDER_ASSOCIATION');

    // Zero order_events written for rejected resolve attempts, and rejections are audit-logged
    expect(loggedOrderEvents).toHaveLength(0);
    expect(loggedAudits.filter((a) => a.action === 'admin_webhook_resolve_rejected')).toHaveLength(3);

    // 4. Verified matching order (payload contains pay_rzp_matched) -> 200 & writes order_event
    const resOk = await sendResolve('MKT-F5C-MATCHED');
    expect(resOk?.status).toBe(200);
    expect(loggedOrderEvents).toHaveLength(1);
    expect(loggedOrderEvents[0].order_number).toBe('MKT-F5C-MATCHED');
  });
});

describe('F3 — Admin /refund Phase 3 cross-order gateway_refund_id conflict protection', () => {
  it('aborts with 409, preserves both orders intact, and records durable conflict alerts', async () => {
    const supaEnv = makeEnv({
      SUPABASE_URL: 'https://supa-f3p3.supabase.co',
      SUPABASE_ANON_KEY: 'anon-f3p3',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-f3p3',
    });
    const token = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'super@mktraders.in');

    const orderA = makeStoredOrder({
      orderNumber: 'MKT-F3P3-A',
      gatewayOrderId: 'order_rzp_a',
      gatewayPaymentId: 'pay_rzp_a',
      refundedINR: 200,
    });
    const orderB = makeStoredOrder({
      orderNumber: 'MKT-F3P3-B',
      gatewayOrderId: 'order_rzp_b',
      gatewayPaymentId: 'pay_rzp_b',
      refundedINR: 0,
    });
    const reconUpserts: Array<Record<string, unknown>> = [];
    const quarantinedCalls: Array<Record<string, unknown>> = [];
    const orderEvents: Array<Record<string, unknown>> = [];
    const auditLogs: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '00000000-0000-0000-0000-000000000099', email: 'super@mktraders.in' }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'super_admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/orders') && method === 'GET') {
        return new Response(
          JSON.stringify([
            {
              id: 'uuid-b',
              order_number: orderB.orderNumber,
              payment_method: 'razorpay',
              payment_provider: 'razorpay',
              payment_status: orderB.paymentStatus,
              fulfillment_status: orderB.fulfillmentStatus,
              gateway_order_id: orderB.gatewayOrderId,
              gateway_payment_id: orderB.gatewayPaymentId,
              total_inr: 1000,
              refunded_inr: 0,
              currency: 'INR',
              provider_currency: 'INR',
              provider_amount_subunits: 100000,
              payload: orderB,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        return new Response(
          JSON.stringify([
            {
              ok: true,
              code: 'RESERVED',
              refund_id: '00000000-0000-0000-0000-000000000123',
              was_duplicate: false,
              status: 'pending',
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('api.razorpay.com/v1/payments/')) {
        return new Response(JSON.stringify({ id: 'rfnd_owned_by_order_a' }), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        return new Response(
          JSON.stringify([
            {
              ok: false,
              code: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
              status: 'conflict',
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/quarantine_webhook_processing')) {
        quarantinedCalls.push(JSON.parse(String(init?.body || '{}')));
        return new Response(JSON.stringify(true), { status: 200 });
      }
      if (url.includes('/rest/v1/financial_reconciliation_records') && method === 'POST') {
        reconUpserts.push(JSON.parse(String(init?.body || '{}')));
        return new Response(JSON.stringify([{ id: 'fin-1', status: 'open' }]), { status: 201 });
      }
      if (url.includes('/rest/v1/order_events') && method === 'POST') {
        orderEvents.push(JSON.parse(String(init?.body || '{}')));
        return new Response(null, { status: 201 });
      }
      if (url.includes('/rest/v1/audit_logs') && method === 'POST') {
        auditLogs.push(JSON.parse(String(init?.body || '{}')));
        return new Response(null, { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const res = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-F3P3-B/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': 'idem-f3p3-conflict-1',
        },
        body: JSON.stringify({ amountSubunits: 20000, reason: 'Customer partial cancellation' }),
      }),
      supaEnv,
      '/api/admin/orders/MKT-F3P3-B/refund',
    );

    expect(res?.status).toBe(409);
    const body = (await res!.json()) as { code: string };
    expect(body.code).toBe('CROSS_ORDER_GATEWAY_REFUND_CONFLICT');
    // Neither order is mutated
    expect(orderA.refundedINR).toBe(200);
    expect(orderB.refundedINR).toBe(0);
    expect(orderB.paymentStatus).toBe('paid');
    // Durable reconciliation, quarantine, order_event, and audit trail persisted
    expect(quarantinedCalls).toHaveLength(1);
    expect(quarantinedCalls[0].p_quarantine_reason).toBe('CROSS_ORDER_GATEWAY_REFUND_CONFLICT');
    expect(reconUpserts).toHaveLength(1);
    expect(reconUpserts[0].record_type).toBe('cross_order_refund_conflict');
    expect(orderEvents.some((e) => e.event_type === 'cross_order_refund_conflict')).toBe(true);
    expect(auditLogs.some((a) => a.action === 'cross_order_refund_conflict')).toBe(true);
  });
});

describe('F6 — Safe-integer amount validation & missing/malformed PayPal refund and dispute quarantining', () => {
  it('enforces safe-integer subunit & strict string currency validation in parseProviderAmountStrict', () => {
    expect(parseProviderAmountStrict({ rawAmount: '100', rawCurrency: 'INR', unitMode: 'subunits', required: true }).ok).toBe(false);
    expect(parseProviderAmountStrict({ rawAmount: [100], rawCurrency: 'INR', unitMode: 'subunits', required: true }).ok).toBe(false);
    expect(parseProviderAmountStrict({ rawAmount: true, rawCurrency: 'INR', unitMode: 'subunits', required: true }).ok).toBe(false);
    expect(parseProviderAmountStrict({ rawAmount: Number.MAX_SAFE_INTEGER + 1, rawCurrency: 'INR', unitMode: 'subunits', required: true }).ok).toBe(false);
    expect(parseProviderAmountStrict({ rawAmount: 100, rawCurrency: 123, unitMode: 'subunits', required: true }).ok).toBe(false);
    expect(parseProviderAmountStrict({ rawAmount: 100, rawCurrency: ['USD'], unitMode: 'subunits', required: true }).ok).toBe(false);
    expect(parseProviderAmountStrict({ rawAmount: 100, rawCurrency: 'INR', unitMode: 'subunits', required: true }).ok).toBe(true);
  });

  it('quarantines PayPal PAYMENT.CAPTURE.REFUNDED missing resource.amount instead of falling back to full order amount', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-F6-PP-REF',
        paymentMethod: 'paypal',
        paymentProvider: 'paypal',
        gatewayOrderId: 'PP-ORD-1',
        gatewayPaymentId: 'CAP-PP-1',
        currency: 'USD',
        presentmentCurrency: 'USD',
        presentmentAmountSubunits: 1000,
        providerCurrency: 'USD',
        providerAmountSubunits: 1000,
        totalINR: 900,
      }),
    );

    const res = await sendSignedPayPalWebhook(env, {
      id: 'WH-PP-REF-NOAMT',
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource: {
        id: 'RE-PP-NOAMT',
        custom_id: 'MKT-F6-PP-REF',
        links: [{ rel: 'up', href: 'https://api.paypal.com/v2/payments/captures/CAP-PP-1' }],
        // resource.amount intentionally missing
      },
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { quarantined?: boolean; reason?: string };
    expect(body.quarantined).toBe(true);
    expect(['MALFORMED_WEBHOOK_AMOUNT', 'UNSUPPORTED_WEBHOOK_CURRENCY']).toContain(body.reason);
    expect(runtimeState.orderRefunds).toHaveLength(0);
    expect(runtimeState.orders[0].refundedINR).toBe(0);
  });

  it('quarantines Razorpay & PayPal dispute webhooks with missing/malformed amount or currency without setting dispute status', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-F6-DISP-RZP',
        gatewayOrderId: 'order_rzp_disp_1',
        gatewayPaymentId: 'pay_rzp_disp_1',
      }),
      makeStoredOrder({
        orderNumber: 'MKT-F6-DISP-PP',
        paymentMethod: 'paypal',
        paymentProvider: 'paypal',
        gatewayOrderId: 'PP-DISP-1',
        gatewayPaymentId: 'CAP-DISP-1',
        currency: 'USD',
        providerCurrency: 'USD',
        providerAmountSubunits: 1000,
      }),
    );

    const rzpRes = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'payment.dispute.created',
        payload: {
          dispute: {
            entity: {
              id: 'disp_rzp_bad_1',
              payment_id: 'pay_rzp_disp_1',
              currency: 'INR',
              // missing amount
            },
          },
          payment: { entity: { id: 'pay_rzp_disp_1', order_id: 'order_rzp_disp_1' } },
        },
      },
      'evt_disp_rzp_bad',
    );
    expect(rzpRes.status).toBe(202);
    expect(runtimeState.webhookEvents.get('razorpay:evt_disp_rzp_bad')?.quarantineReason).toBe(
      'MALFORMED_WEBHOOK_AMOUNT',
    );

    const ppRes = await sendSignedPayPalWebhook(env, {
      id: 'WH-PP-DISP-BAD',
      event_type: 'CUSTOMER.DISPUTE.CREATED',
      resource: {
        dispute_id: 'PP-D-BAD',
        disputed_transactions: [{ seller_transaction_id: 'CAP-DISP-1', custom: 'MKT-F6-DISP-PP' }],
        // missing dispute_amount
      },
    });
    expect(ppRes.status).toBe(202);
    expect(['MALFORMED_WEBHOOK_AMOUNT', 'UNSUPPORTED_WEBHOOK_CURRENCY']).toContain(
      runtimeState.webhookEvents.get('paypal:WH-PP-DISP-BAD')?.quarantineReason,
    );
    expect(runtimeState.paymentDisputes).toHaveLength(0);
    expect(runtimeState.orders.every((o) => o.disputeStatus === 'none')).toBe(true);
  });
});

describe('FX partial refund residuals, over-refund blocking, and reconciliation-records API', () => {
  it('completes 3-part FX refund cleanly without premature refunded status or stranded 1-cent INR residual', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-FX-3PART',
        paymentMethod: 'stripe',
        paymentProvider: 'stripe',
        gatewayOrderId: 'pi_fx_3part',
        gatewayPaymentId: 'pi_fx_3part',
        totalINR: 900,
        baseAmountINR: 900,
        currency: 'USD',
        paymentCurrency: 'USD',
        presentmentCurrency: 'USD',
        presentmentAmountSubunits: 1000, // $10.00
        providerCurrency: 'USD',
        providerAmountSubunits: 1000,
      }),
    );

    // 1. $3.33
    const r1 = await sendSignedStripeWebhook(env, {
      id: 'evt_fx_1',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_fx_1',
          payment_intent: 'pi_fx_3part',
          amount: 333,
          currency: 'usd',
          status: 'succeeded',
          metadata: { order_number: 'MKT-FX-3PART' },
        },
      },
    });
    expect(r1.status).toBe(200);
    expect(runtimeState.orders[0].paymentStatus).toBe('partially_refunded');

    // 2. $6.66 cumulative (999 subunits total < 1000) -> even near-total MUST stay partially_refunded until final cent!
    const r2 = await sendSignedStripeWebhook(env, {
      id: 'evt_fx_2',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_fx_2',
          payment_intent: 'pi_fx_3part',
          amount: 666,
          currency: 'usd',
          status: 'succeeded',
          metadata: { order_number: 'MKT-FX-3PART' },
        },
      },
    });
    expect(r2.status).toBe(200);
    expect(runtimeState.orders[0].paymentStatus).toBe('partially_refunded');
    expect(runtimeState.orders[0].refundedINR).toBeLessThan(900);

    // 3. Final 1 cent -> settles full 900.00 INR and marks refunded
    const r3 = await sendSignedStripeWebhook(env, {
      id: 'evt_fx_3',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_fx_3',
          payment_intent: 'pi_fx_3part',
          amount: 1,
          currency: 'usd',
          status: 'succeeded',
          metadata: { order_number: 'MKT-FX-3PART' },
        },
      },
    });
    expect(r3.status).toBe(200);
    expect(runtimeState.orders[0].paymentStatus).toBe('refunded');
    expect(runtimeState.orders[0].refundedINR).toBe(900);

    // 4. Subsequent over-refund webhook (even 1 cent / tiny positive) on already full order is BLOCKED & quarantined (202)
    const r4 = await sendSignedStripeWebhook(env, {
      id: 'evt_fx_over',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_fx_over',
          payment_intent: 'pi_fx_3part',
          amount: 1,
          currency: 'usd',
          status: 'succeeded',
          metadata: { order_number: 'MKT-FX-3PART' },
        },
      },
    });
    expect(r4.status).toBe(202);
    const r4Body = (await r4.json()) as { quarantined?: boolean; reason?: string };
    expect(r4Body.quarantined).toBe(true);
    expect(r4Body.reason).toBe('OVER_REFUND_DETECTED');
    expect(runtimeState.orders[0].refundedINR).toBe(900);
    const overRecon = (await listFinancialReconciliationRecords(env, { status: 'open' })).items.find(
      (i) => i.orderNumber === 'MKT-FX-3PART' && i.recordType === 'over_refund_blocked',
    );
    expect(overRecon).toBeTruthy();
  });

  it('admin reconciliation-records GET & POST /resolve enforce RBAC and persist transitions', async () => {
    const supaEnv = makeEnv({
      SUPABASE_URL: 'https://supa-recon.supabase.co',
      SUPABASE_ANON_KEY: 'anon-recon',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-recon',
    });
    const token = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'super@mktraders.in');
    const mockRecords: FinancialReconciliationRecord[] = [
      {
        id: 'fin-row-1',
        dedupKey: 'tiny_positive:stripe:re_1:MKT-1',
        recordType: 'tiny_positive_zero_inr_refund',
        status: 'open',
        orderNumber: 'MKT-1',
        relatedOrderNumber: null,
        provider: 'stripe',
        gatewayRefundId: 're_1',
        refundId: null,
        currency: 'JPY',
        minorUnits: 1,
        expectedINR: 0,
        observedINR: 0,
        details: {},
        resolvedAt: null,
        resolvedBy: null,
        resolutionNotes: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '00000000-0000-0000-0000-000000000099', email: 'super@mktraders.in' }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'super_admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/financial_reconciliation_records')) {
        if (method === 'PATCH') {
          const patch = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          mockRecords[0].status = String(patch.status) as FinancialReconciliationRecord['status'];
          mockRecords[0].resolutionNotes = String(patch.resolution_notes || '');
          return new Response(
            JSON.stringify([
              {
                id: mockRecords[0].id,
                dedup_key: mockRecords[0].dedupKey,
                record_type: mockRecords[0].recordType,
                status: mockRecords[0].status,
                order_number: mockRecords[0].orderNumber,
                currency: mockRecords[0].currency,
                minor_units: mockRecords[0].minorUnits,
                details: mockRecords[0].details,
                resolution_notes: mockRecords[0].resolutionNotes,
              },
            ]),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify(
            mockRecords.map((r) => ({
              id: r.id,
              dedup_key: r.dedupKey,
              record_type: r.recordType,
              status: r.status,
              order_number: r.orderNumber,
              currency: r.currency,
              minor_units: r.minorUnits,
              details: r.details,
            })),
          ),
          { status: 200, headers: { 'content-range': '0-0/1' } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const unauth = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/admin/payments/reconciliation-records'),
      supaEnv,
      '/api/admin/payments/reconciliation-records',
    );
    expect(unauth?.status).toBe(401);

    const listRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/admin/payments/reconciliation-records?status=open', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      supaEnv,
      '/api/admin/payments/reconciliation-records',
    );
    expect(listRes?.status).toBe(200);
    const listBody = (await listRes!.json()) as { items: Array<{ id: string }> };
    expect(listBody.items.map((i) => i.id)).toEqual(['fin-row-1']);

    const resolveRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/admin/payments/reconciliation-records/fin-row-1/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status: 'resolved', resolutionNotes: 'Verified manual micro-refund.' }),
      }),
      supaEnv,
      '/api/admin/payments/reconciliation-records/fin-row-1/resolve',
    );
    expect(resolveRes?.status).toBe(200);
    expect(mockRecords[0].status).toBe('resolved');
  });
});

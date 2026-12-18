import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../fixtures/legacyProducts';
import { hmacSha256Base64, hmacSha256Hex } from '../../worker/lib/crypto';
import {
  beginWebhookProcessing,
  completeWebhookProcessing,
  deferWebhookProcessing,
  listFinancialReconciliationRecords,
  quarantineWebhookProcessing,
  resetRuntimeState,
  resolveUnresolvedWebhookEvent,
  runtimeState,
} from '../../worker/lib/state';
import { handleOrderRoutes } from '../../worker/modules/orders';
import {
  handlePaymentRoutes,
  reconcilePendingPayments,
} from '../../worker/modules/payments';
import type { Env } from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    REQUIRE_ADMIN_MFA: 'false',
    RAZORPAY_KEY_ID: 'rzp_live_0024',
    RAZORPAY_KEY_SECRET: 'rzp_sec_0024',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_secret_0024',
    STRIPE_SECRET_KEY: 'sk_live_0024',
    STRIPE_WEBHOOK_SECRET: 'whsec_0024_secret',
    CASHFREE_CLIENT_ID: 'cf_id_0024',
    CASHFREE_CLIENT_SECRET: 'cf_sec_0024',
    CASHFREE_WEBHOOK_SECRET: 'cf_wh_secret_0024',
    PAYPAL_CLIENT_ID: 'pp_client_0024',
    PAYPAL_CLIENT_SECRET: 'pp_secret_0024',
    PAYPAL_WEBHOOK_ID: 'wh_paypal_0024',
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

function makeStoredOrder(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const p = PRODUCTS[0];
  const v = p.variants[0];
  return {
    orderNumber: 'MKT-0024-ORDER-1',
    createdAt: new Date().toISOString(),
    paymentMethod: 'razorpay',
    paymentProvider: 'razorpay',
    paymentStatus: 'paid',
    fulfillmentStatus: 'delivered',
    gatewayOrderId: 'order_rzp_0024_1',
    gatewayPaymentId: 'pay_rzp_0024_1',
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
      fullName: 'Test Buyer 0024',
      phone: '+91 98765 43210',
      email: 'buyer0024@mktraders.in',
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

function makeSupabaseMockTokenFetch(
  extraHandler?: (url: string, init?: RequestInit) => Promise<Response | null> | Response | null,
) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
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
    if (extraHandler) {
      const handled = await extraHandler(url, init);
      if (handled) return handled;
    }
    return new Response(JSON.stringify([]), { status: 200 });
  });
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

async function sendSignedStripeWebhook(env: Env, bodyObj: Record<string, unknown>) {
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

async function sendSignedCashfreeWebhook(env: Env, bodyObj: Record<string, unknown>) {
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

async function sendSignedPayPalWebhook(env: Env, bodyObj: Record<string, unknown>) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/v1/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'pp_tok_0024' }), { status: 200 });
    }
    if (url.includes('/v1/notifications/verify-webhook-signature')) {
      return new Response(JSON.stringify({ verification_status: 'SUCCESS' }), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  });

  const req = new Request('https://mktraders.in/api/payments/webhook/paypal', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'paypal-transmission-id': 'tx-pp-0024',
      'paypal-transmission-time': new Date().toISOString(),
      'paypal-cert-url': 'https://api.sandbox.paypal.com/cert',
      'paypal-auth-algo': 'SHA256withRSA',
      'paypal-transmission-sig': 'sig-pp-0024',
    },
    body: JSON.stringify(bodyObj),
  });
  return (await handlePaymentRoutes(req, env, '/api/payments/webhook/paypal'))!;
}

afterEach(() => {
  vi.restoreAllMocks();
  resetRuntimeState();
});

describe('Priority 1 — Migration 0024 non-destructive backfill & schema guarantees', () => {
  it('retires merged rows non-destructively without DELETE and logs evaluation/audit markers', () => {
    const sql24 = readFileSync(
      join(
        process.cwd(),
        'supabase',
        'migrations',
        '0024_remediate_backfill_over_refund_tiny_currency_webhooks.sql',
      ),
      'utf8',
    );
    expect(sql24).not.toMatch(/DELETE\s+FROM\s+public\.order_refunds/i);
    expect(sql24).toContain("status = 'merged'");
    expect(sql24).toContain('superseded_by_refund_id');
    expect(sql24).toContain('refund_backfill_evaluated_at');
    expect(sql24).toContain('backfill_refund_total_increased');
    expect(sql24).toContain('backfill_status_inconsistency');
    expect(sql24).toContain('CREATE TABLE IF NOT EXISTS public.provider_refund_ledger');
    expect(sql24).toContain('GREATEST(v_processed_sub, v_legacy_sub) + v_inflight_sub');
    expect(sql24).toContain('GREATEST(v_pre_processed_sub, v_legacy_sub) + v_pre_inflight_sub');
    const sql24NoComments = sql24.replace(/--[^\n]*/g, '');
    expect(sql24NoComments).not.toMatch(/\bposition\s*\(/i);
    expect(sql24).toContain('REVOKE ALL ON TABLE public.provider_refund_ledger FROM PUBLIC, anon, authenticated');
  });
});

describe('Priority 2 — Authoritative legacy + processed + inflight over-refund math & cross-order release', () => {
  it('blocks new refund exceeding total after combining legacy floor + processed rows, while allowing remaining balance', async () => {
    const supaEnv = makeEnv({
      SUPABASE_URL: 'https://supa-p2a.supabase.co',
      SUPABASE_ANON_KEY: 'anon-p2a',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-p2a',
    });
    const token = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'super@mktraders.in');

    // Legacy 500 + processed 200 -> settled = max(500, 200) = 500? Wait:
    // Order pre-check sums processed (200) vs legacy (500) -> settledSubunits = max(20000, 50000) = 50000 (500 INR),
    // and with inflight 25000 (250 INR) => alreadyReservedSubunits = 75000 (750 INR) out of 100000 (1000 INR).
    // So requesting 300 INR (30000) MUST fail with 400/409, while 250 INR (25000) MUST succeed!
    const order = makeStoredOrder({
      orderNumber: 'MKT-P2A-LEG-1',
      totalINR: 1000,
      refundedINR: 500, // legacy floor
      paymentStatus: 'partially_refunded',
    });
    const refundsRows = [
      {
        id: 'rfnd_proc_200',
        order_number: 'MKT-P2A-LEG-1',
        provider: 'razorpay',
        gateway_refund_id: 'rfnd_rzp_200',
        amount_inr: 200,
        refund_currency: 'INR',
        refund_amount_subunits: 20000,
        status: 'processed',
        created_at: new Date().toISOString(),
      },
      {
        id: 'rfnd_pend_250',
        order_number: 'MKT-P2A-LEG-1',
        provider: 'razorpay',
        gateway_refund_id: null,
        amount_inr: 250,
        refund_currency: 'INR',
        refund_amount_subunits: 25000,
        status: 'pending',
        created_at: new Date().toISOString(),
      },
    ];

    makeSupabaseMockTokenFetch(async (url) => {
      if (url.includes('/rest/v1/orders')) {
        return new Response(
          JSON.stringify([
            {
              id: 'uuid-p2a',
              order_number: order.orderNumber,
              payment_method: 'razorpay',
              payment_provider: 'razorpay',
              payment_status: order.paymentStatus,
              fulfillment_status: order.fulfillmentStatus,
              gateway_order_id: order.gatewayOrderId,
              gateway_payment_id: order.gatewayPaymentId,
              total_inr: 1000,
              refunded_inr: 500,
              currency: 'INR',
              provider_currency: 'INR',
              provider_amount_subunits: 100000,
              payload: order,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/order_refunds')) {
        return new Response(JSON.stringify(refundsRows), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        return new Response(
          JSON.stringify([
            {
              ok: true,
              code: 'RESERVED',
              refund_id: '00000000-0000-0000-0000-000000000222',
              was_duplicate: false,
              status: 'pending',
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('api.razorpay.com/v1/payments/')) {
        return new Response(JSON.stringify({ id: 'rfnd_rzp_ok_250' }), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        return new Response(
          JSON.stringify([
            {
              ok: true,
              code: 'FINALIZED',
              status: 'processed',
              cumulative_refunded_subunits: 45000,
              cumulative_refunded_inr: 750,
              order_payment_status: 'partially_refunded',
            },
          ]),
          { status: 200 },
        );
      }
      return null;
    });

    // 300 INR (30000) exceeds remaining 250 INR (1000 - max(200,500) - 250 = 250) -> rejected!
    const blockedRes = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-P2A-LEG-1/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': 'idem-p2a-over',
        },
        body: JSON.stringify({ amountSubunits: 30000, reason: 'Attempt over balance' }),
      }),
      supaEnv,
      '/api/admin/orders/MKT-P2A-LEG-1/refund',
    );
    expect(blockedRes?.status).toBe(400);
    expect(((await blockedRes!.json()) as { code: string }).code).toBe('INVALID_REFUND_AMOUNT');

    // Exact 250 INR (25000) succeeds
    const okRes = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-P2A-LEG-1/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': 'idem-p2a-ok',
        },
        body: JSON.stringify({ amountSubunits: 25000, reason: 'Valid remaining refund' }),
      }),
      supaEnv,
      '/api/admin/orders/MKT-P2A-LEG-1/refund',
    );
    expect(okRes?.status).toBe(200);
  });

  it('excludes merged rows & releases losing cross-order refund reservations to failed', async () => {
    const supaEnv = makeEnv({
      SUPABASE_URL: 'https://supa-p2b.supabase.co',
      SUPABASE_ANON_KEY: 'anon-p2b',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-p2b',
    });
    const token = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'super@mktraders.in');
    const orderA = makeStoredOrder({
      orderNumber: 'MKT-P2B-A',
      gatewayOrderId: 'order_rzp_p2b_a',
      gatewayPaymentId: 'pay_rzp_p2b_a',
      totalINR: 1000,
    });
    const orderB = makeStoredOrder({
      orderNumber: 'MKT-P2B-B',
      gatewayOrderId: 'order_rzp_p2b_b',
      gatewayPaymentId: 'pay_rzp_p2b_b',
      totalINR: 1000,
    });
    runtimeState.orders.push(orderA, orderB);
    // Order A already owns rfnd_shared_0024
    runtimeState.orderRefunds.push({
      id: 'rfnd-a-1',
      orderNumber: 'MKT-P2B-A',
      provider: 'razorpay',
      gatewayRefundId: 'rfnd_shared_0024',
      amountINR: 200,
      refundCurrency: 'INR',
      refundAmountSubunits: 20000,
      idempotencyKey: 'idem-a-1',
      reason: 'Prior refund',
      status: 'processed',
      errorMessage: null,
      createdAt: new Date().toISOString(),
    });
    // Order B also has a retired merged row pointing to a fake 800 INR that must be ignored
    runtimeState.orderRefunds.push({
      id: 'rfnd-b-merged',
      orderNumber: 'MKT-P2B-B',
      provider: 'razorpay',
      gatewayRefundId: 'rfnd_old_merged_ignored',
      supersededByRefundId: 'rfnd-b-real',
      amountINR: 800,
      refundCurrency: 'INR',
      refundAmountSubunits: 80000,
      idempotencyKey: 'webhook:razorpay:rfnd_old_merged_ignored',
      reason: 'Merged row',
      status: 'merged',
      errorMessage: null,
      createdAt: new Date().toISOString(),
    });

    makeSupabaseMockTokenFetch(async (url, init) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/rest/v1/orders')) {
        const parsed = new URL(url);
        const ordNum = parsed.searchParams.get('order_number')?.replace(/^eq\./, '');
        const match = runtimeState.orders.find((o) => o.orderNumber === ordNum);
        return new Response(
          JSON.stringify(
            match
              ? [
                  {
                    id: `uuid-${match.orderNumber}`,
                    order_number: match.orderNumber,
                    payment_method: 'razorpay',
                    payment_provider: 'razorpay',
                    payment_status: match.paymentStatus,
                    fulfillment_status: match.fulfillmentStatus,
                    gateway_order_id: match.gatewayOrderId,
                    gateway_payment_id: match.gatewayPaymentId,
                    total_inr: 1000,
                    refunded_inr: 0,
                    currency: 'INR',
                    provider_currency: 'INR',
                    provider_amount_subunits: 100000,
                    payload: match,
                  },
                ]
              : [],
          ),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/order_refunds')) {
        const parsed = new URL(url);
        const ordNum = parsed.searchParams.get('order_number')?.replace(/^eq\./, '');
        const rows = runtimeState.orderRefunds
          .filter((r) => r.orderNumber === ordNum)
          .map((r) => ({
            id: r.id,
            order_number: r.orderNumber,
            provider: r.provider,
            gateway_refund_id: r.gatewayRefundId,
            amount_inr: r.amountINR,
            refund_currency: r.refundCurrency,
            refund_amount_subunits: r.refundAmountSubunits,
            idempotency_key: r.idempotencyKey,
            reason: r.reason,
            status: r.status,
            error_message: r.errorMessage,
            created_at: r.createdAt,
          }));
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        const id = '00000000-0000-0000-0000-000000000b99';
        runtimeState.orderRefunds.push({
          id,
          orderNumber: String(body.p_order_number),
          provider: String(body.p_provider),
          gatewayRefundId: null,
          amountINR: Number(body.p_amount_inr),
          refundCurrency: String(body.p_refund_currency),
          refundAmountSubunits: Number(body.p_refund_amount_subunits),
          idempotencyKey: String(body.p_idempotency_key || ''),
          reason: String(body.p_reason || ''),
          status: 'pending',
          errorMessage: null,
          createdAt: new Date().toISOString(),
        });
        return new Response(
          JSON.stringify([{ ok: true, code: 'RESERVED', refund_id: id, was_duplicate: false, status: 'pending' }]),
          { status: 200 },
        );
      }
      if (url.includes('api.razorpay.com/v1/payments/')) {
        // Returns gateway_refund_id owned by Order A -> conflict!
        return new Response(JSON.stringify({ id: 'rfnd_shared_0024' }), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        const target = runtimeState.orderRefunds.find((r) => r.id === body.p_refund_id);
        if (target && (target.status === 'pending' || target.status === 'unknown')) {
          target.status = 'failed';
          target.errorMessage = `CROSS_ORDER_GATEWAY_REFUND_CONFLICT: belongs to MKT-P2B-A`;
        }
        return new Response(
          JSON.stringify([
            {
              ok: false,
              code: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
              status: 'failed',
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/financial_reconciliation_records') && method === 'POST') {
        const payload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        runtimeState.financialReconciliationRecords.push({
          id: 'fin-p2b-1',
          dedupKey: String(payload.dedup_key),
          recordType: payload.record_type as 'cross_order_refund_conflict',
          status: 'open',
          orderNumber: String(payload.order_number),
          relatedOrderNumber: null,
          provider: String(payload.provider),
          gatewayRefundId: String(payload.gateway_refund_id),
          refundId: String(payload.refund_id),
          currency: String(payload.currency),
          minorUnits: Number(payload.minor_units),
          expectedINR: null,
          observedINR: Number(payload.observed_inr),
          details: {},
          resolvedAt: null,
          resolvedBy: null,
          resolutionNotes: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        return new Response(JSON.stringify([{ id: 'fin-p2b-1', status: 'open' }]), { status: 201 });
      }
      return null;
    });

    const res = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-P2B-B/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': 'idem-p2b-conflict',
        },
        body: JSON.stringify({ amountSubunits: 30000, reason: 'Conflict test' }),
      }),
      supaEnv,
      '/api/admin/orders/MKT-P2B-B/refund',
    );
    expect(res?.status).toBe(409);
    const body = (await res!.json()) as { code: string };
    expect(body.code).toBe('CROSS_ORDER_GATEWAY_REFUND_CONFLICT');

    // Order B's reservation MUST be released to 'failed' so its balance is NOT stuck pending!
    const bReserve = runtimeState.orderRefunds.find(
      (r) => r.orderNumber === 'MKT-P2B-B' && r.idempotencyKey === 'idem-p2b-conflict',
    );
    expect(bReserve?.status).toBe('failed');
    expect(bReserve?.errorMessage).toContain('CROSS_ORDER_GATEWAY_REFUND_CONFLICT');

    // Unified cross_order dedup key created
    const crossRecon = runtimeState.financialReconciliationRecords.find(
      (r) => r.dedupKey === 'cross_order:razorpay:rfnd_shared_0024:MKT-P2B-B',
    );
    expect(crossRecon?.recordType).toBe('cross_order_refund_conflict');
  });

  it('returns REFUND_FINALIZE_CONFLICT (not finRow.status="failed") when Supabase RPC returns ok=false without specific code', async () => {
    const supaEnv = makeEnv({
      SUPABASE_URL: 'https://supa-p2c.supabase.co',
      SUPABASE_ANON_KEY: 'anon-p2c',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-p2c',
    });
    const token = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'super@mktraders.in');
    const order = makeStoredOrder({ orderNumber: 'MKT-P2C-CODE' });

    makeSupabaseMockTokenFetch(async (url) => {
      if (url.includes('/rest/v1/orders')) {
        return new Response(
          JSON.stringify([
            {
              id: 'uuid-p2c',
              order_number: order.orderNumber,
              payment_method: 'razorpay',
              payment_provider: 'razorpay',
              payment_status: 'paid',
              fulfillment_status: 'delivered',
              gateway_order_id: order.gatewayOrderId,
              gateway_payment_id: order.gatewayPaymentId,
              total_inr: 1000,
              refunded_inr: 0,
              currency: 'INR',
              provider_currency: 'INR',
              provider_amount_subunits: 100000,
              payload: order,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/order_refunds')) return new Response(JSON.stringify([]), { status: 200 });
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        return new Response(
          JSON.stringify([{ ok: true, code: 'RESERVED', refund_id: 'rfnd-p2c', was_duplicate: false, status: 'pending' }]),
          { status: 200 },
        );
      }
      if (url.includes('api.razorpay.com/v1/payments/')) {
        return new Response(JSON.stringify({ id: 'rfnd_p2c_1' }), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        return new Response(
          JSON.stringify([{ ok: false, status: 'failed' }]),
          { status: 200 },
        );
      }
      return null;
    });

    const res = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-P2C-CODE/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': 'idem-p2c',
        },
        body: JSON.stringify({ amountSubunits: 10000, reason: 'Conflict code test' }),
      }),
      supaEnv,
      '/api/admin/orders/MKT-P2C-CODE/refund',
    );
    expect(res?.status).toBe(409);
    const body = (await res!.json()) as { code: string };
    expect(body.code).toBe('REFUND_FINALIZE_CONFLICT');
  });
});

describe('Priority 3 — Cumulative tiny-positive non-INR ledger & over-refund enforcement', () => {
  it('records cumulative tiny-positive non-INR refunds in providerRefundLedger, ignores replays, and blocks >100% cumulative cap', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-P3-TINY-JPY',
        paymentMethod: 'stripe',
        paymentProvider: 'stripe',
        gatewayOrderId: 'pi_p3_jpy_001',
        gatewayPaymentId: 'pi_p3_jpy_001',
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

    // Pre-existing 99,999 JPY processed refund in orderRefunds (199.99 INR)
    runtimeState.orderRefunds.push({
      id: 'rfnd_jpy_99999',
      orderNumber: 'MKT-P3-TINY-JPY',
      provider: 'stripe',
      gatewayRefundId: 're_jpy_main_99999',
      amountINR: 199.99,
      refundCurrency: 'JPY',
      refundAmountSubunits: 99999,
      idempotencyKey: 'webhook:stripe:re_jpy_main_99999',
      reason: 'Partial',
      status: 'processed',
      errorMessage: null,
      createdAt: new Date().toISOString(),
    });
    runtimeState.orders[0].refundedINR = 199.99;

    // Wait: at 99999 remaining is 1 JPY and remainingRefundableINR = 0.01, so computeWebhookRefundInrEquivalent caps final 1 JPY to 0.01!
    // To specifically test tiny-positive 0.00 INR accumulation inside providerRefundLedger, test with 99998 existing + 1 + 1 + 1:
    runtimeState.orderRefunds.pop();
    runtimeState.providerRefundLedger.push({
      id: 'prl_seed_99998',
      orderNumber: 'MKT-P3-TINY-JPY',
      provider: 'stripe',
      gatewayRefundId: 're_jpy_seed_99997',
      currency: 'JPY',
      minorUnits: 99997,
      amountINR: 0,
      status: 'processed',
      source: 'webhook',
      createdAt: new Date().toISOString(),
    });
    runtimeState.orders[0].refundedINR = 0;

    // 1. First tiny 1 JPY refund (cumulative = 99998 < 100000) -> 202 manual review + recorded once in providerRefundLedger
    const res1 = await sendSignedStripeWebhook(env, {
      id: 'evt_p3_jpy_1',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_p3_tiny_1',
          payment_intent: 'pi_p3_jpy_001',
          amount: 1,
          currency: 'jpy',
          status: 'succeeded',
          metadata: { order_number: 'MKT-P3-TINY-JPY' },
        },
      },
    });
    expect(res1.status).toBe(202);
    expect(((await res1.json()) as { reason: string }).reason).toBe('POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED');
    expect(runtimeState.orderRefunds).toHaveLength(0);
    expect(runtimeState.providerRefundLedger.filter((p) => p.gatewayRefundId === 're_p3_tiny_1')).toHaveLength(1);

    // 2. Replay exact same gatewayRefundId under new event ID -> idempotent (not double counted in providerRefundLedger!)
    const replayRes = await sendSignedStripeWebhook(env, {
      id: 'evt_p3_jpy_1_replay',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_p3_tiny_1',
          payment_intent: 'pi_p3_jpy_001',
          amount: 1,
          currency: 'jpy',
          status: 'succeeded',
          metadata: { order_number: 'MKT-P3-TINY-JPY' },
        },
      },
    });
    expect(replayRes.status).toBe(202);
    expect(runtimeState.providerRefundLedger.filter((p) => p.gatewayRefundId === 're_p3_tiny_1')).toHaveLength(1);

    // 3. Second distinct tiny 1 JPY refund (cumulative = 99999 < 100000) -> accepted in providerRefundLedger
    const res2 = await sendSignedStripeWebhook(env, {
      id: 'evt_p3_jpy_2',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_p3_tiny_2',
          payment_intent: 'pi_p3_jpy_001',
          amount: 1,
          currency: 'jpy',
          status: 'succeeded',
          metadata: { order_number: 'MKT-P3-TINY-JPY' },
        },
      },
    });
    expect(res2.status).toBe(202);
    expect(runtimeState.providerRefundLedger.filter((p) => p.gatewayRefundId === 're_p3_tiny_2')).toHaveLength(1);

    // 4. Third tiny 2 JPY refund (cumulative = 100001 > 100000) -> BLOCKED & quarantined as OVER_REFUND_DETECTED!
    const resOver = await sendSignedStripeWebhook(env, {
      id: 'evt_p3_jpy_3_over',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_p3_tiny_3_over',
          payment_intent: 'pi_p3_jpy_001',
          amount: 2,
          currency: 'jpy',
          status: 'succeeded',
          metadata: { order_number: 'MKT-P3-TINY-JPY' },
        },
      },
    });
    expect(resOver.status).toBe(202);
    const overJson = (await resOver.json()) as { quarantined?: boolean; reason?: string };
    expect(overJson.quarantined).toBe(true);
    expect(overJson.reason).toBe('OVER_REFUND_DETECTED');
    expect(runtimeState.providerRefundLedger.find((p) => p.gatewayRefundId === 're_p3_tiny_3_over')).toBeUndefined();
    const overRecon = (await listFinancialReconciliationRecords(env, { status: 'open' })).items.find(
      (i) => i.orderNumber === 'MKT-P3-TINY-JPY' && i.recordType === 'over_refund_blocked',
    );
    expect(overRecon).toBeTruthy();

    // 5. Exact final 1 JPY refund completes 100000/100000 and marks order refunded cleanly
    const resFinal = await sendSignedStripeWebhook(env, {
      id: 'evt_p3_jpy_final_1',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_p3_tiny_final_1',
          payment_intent: 'pi_p3_jpy_001',
          amount: 1,
          currency: 'jpy',
          status: 'succeeded',
          metadata: { order_number: 'MKT-P3-TINY-JPY' },
        },
      },
    });
    expect(resFinal.status).toBe(200);
    expect(runtimeState.orders[0].paymentStatus).toBe('refunded');
  });
});

describe('Priority 4 — Exact structured webhook order matching (no substring false positives)', () => {
  it('rejects MKT-100 substring overlap with MKT-1000, description injection, and conflicting order_number metadata (422)', async () => {
    const localEnv = makeEnv();
    const supaEnv = makeEnv({
      SUPABASE_URL: 'https://supa-p4.supabase.co',
      SUPABASE_ANON_KEY: 'anon-p4',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-p4',
    });
    const token = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'super@mktraders.in');

    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-100',
        paymentProvider: 'stripe',
        paymentMethod: 'stripe',
        gatewayOrderId: 'pi_sub_100',
        gatewayPaymentId: 'pi_sub_100',
      }),
      makeStoredOrder({
        orderNumber: 'MKT-1000',
        paymentProvider: 'stripe',
        paymentMethod: 'stripe',
        gatewayOrderId: 'pi_sub_1000',
        gatewayPaymentId: 'pi_sub_1000',
      }),
      makeStoredOrder({
        orderNumber: 'MKT-CF-200',
        paymentProvider: 'cashfree',
        paymentMethod: 'cashfree',
        gatewayOrderId: 'cf_gw_200',
        gatewayPaymentId: 'cf_pay_200',
      }),
    );

    // Payload with pi_sub_1000 (MKT-1000) and untrusted description mentioning MKT-100 must NOT resolve MKT-100
    await beginWebhookProcessing(localEnv, 'stripe', 'evt_p4_substr', 'payment_intent.succeeded', {
      id: 'evt_p4_substr',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_sub_1000',
          amount: 100000,
          currency: 'inr',
          description: 'Contains substring MKT-100 inside prose',
        },
      },
    });
    await quarantineWebhookProcessing(localEnv, 'stripe', 'evt_p4_substr', 'MANUAL_CHECK', 'Review needed');

    await beginWebhookProcessing(localEnv, 'stripe', 'evt_p4_desc', 'payment_intent.succeeded', {
      id: 'evt_p4_desc',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_unknown_desc',
          description: 'For MKT-100 please credit',
        },
      },
    });
    await quarantineWebhookProcessing(localEnv, 'stripe', 'evt_p4_desc', 'MANUAL_CHECK', 'Review');

    await beginWebhookProcessing(localEnv, 'stripe', 'evt_p4_conflict', 'payment_intent.succeeded', {
      id: 'evt_p4_conflict',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_sub_100',
          metadata: { order_number: 'MKT-1000' },
        },
      },
    });
    await quarantineWebhookProcessing(localEnv, 'stripe', 'evt_p4_conflict', 'MANUAL_CHECK', 'Review');

    await beginWebhookProcessing(localEnv, 'cashfree', 'evt_p4_cf', 'PAYMENT_SUCCESS_WEBHOOK', {
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: {
        order: { order_id: 'MKT-CF-200' },
        payment: { cf_payment_id: 'cf_pay_200' },
      },
    });
    await quarantineWebhookProcessing(localEnv, 'cashfree', 'evt_p4_cf', 'MANUAL_CHECK', 'Review');

    // First verify local-fallback resolveUnresolvedWebhookEvent rejects substring/description/conflict and accepts genuine Cashfree/MKT-1000
    const localSubstr = await resolveUnresolvedWebhookEvent(localEnv, {
      provider: 'stripe',
      eventId: 'evt_p4_substr',
      action: 'mark_resolved',
      orderNumber: 'MKT-100',
    });
    expect(localSubstr.ok).toBe(false);
    expect(localSubstr.code).toBe('UNVERIFIED_ORDER_ASSOCIATION');

    const localDesc = await resolveUnresolvedWebhookEvent(localEnv, {
      provider: 'stripe',
      eventId: 'evt_p4_desc',
      action: 'mark_resolved',
      orderNumber: 'MKT-100',
    });
    expect(localDesc.ok).toBe(false);
    expect(localDesc.code).toBe('UNVERIFIED_ORDER_ASSOCIATION');

    const localConflict = await resolveUnresolvedWebhookEvent(localEnv, {
      provider: 'stripe',
      eventId: 'evt_p4_conflict',
      action: 'mark_resolved',
      orderNumber: 'MKT-100',
    });
    expect(localConflict.ok).toBe(false);
    expect(localConflict.code).toBe('UNVERIFIED_ORDER_ASSOCIATION');

    // Now test HTTP /resolve endpoint end-to-end with Supabase-backed state
    makeSupabaseMockTokenFetch(async (url, init) => {
      if (url.includes('/rest/v1/processed_webhooks')) {
        const parsed = new URL(url);
        const evId = parsed.searchParams.get('event_id')?.replace(/^eq\./, '');
        const prov = parsed.searchParams.get('provider')?.replace(/^eq\./, '');
        const rec = runtimeState.webhookEvents.get(`${prov}:${evId}`);
        return new Response(
          JSON.stringify(
            rec
              ? [
                  {
                    provider: rec.provider,
                    event_id: rec.eventId,
                    event_type: rec.eventType,
                    status: rec.status,
                    attempt_count: rec.attemptCount,
                    review_required: rec.reviewRequired,
                    quarantine_reason: rec.quarantineReason,
                    order_number: rec.orderNumber,
                    payload: rec.payload,
                  },
                ]
              : [],
          ),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/orders')) {
        const parsed = new URL(url);
        const ordNum = parsed.searchParams.get('order_number')?.replace(/^eq\./, '');
        const match = runtimeState.orders.find((o) => o.orderNumber === ordNum);
        return new Response(
          JSON.stringify(
            match
              ? [
                  {
                    id: `uuid-${match.orderNumber}`,
                    order_number: match.orderNumber,
                    payment_provider: match.paymentProvider,
                    gateway_order_id: match.gatewayOrderId,
                    gateway_payment_id: match.gatewayPaymentId,
                    payload: match,
                  },
                ]
              : [],
          ),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/resolve_unresolved_webhook_event_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        const prov = String(body.p_provider || '');
        const evId = String(body.p_event_id || '');
        const rec = runtimeState.webhookEvents.get(`${prov}:${evId}`);
        if (rec) {
          rec.status = 'processed';
          rec.orderNumber = body.p_order_number ? String(body.p_order_number) : rec.orderNumber;
          rec.resolvedAction = String(body.p_action || '');
          rec.resolvedAt = new Date().toISOString();
        }
        return new Response(
          JSON.stringify([
            {
              ok: true,
              code: 'RESOLVED',
              status: 'processed',
              resolved_at: new Date().toISOString(),
              resolved_action: body.p_action,
            },
          ]),
          { status: 200 },
        );
      }
      return null;
    });

    const sendResolve = (provider: string, eventId: string, orderNumber: string) =>
      handlePaymentRoutes(
        new Request(`https://mktraders.in/api/admin/payments/unresolved-webhooks/${provider}/${eventId}/resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: 'mark_resolved', orderNumber }),
        }),
        supaEnv,
        `/api/admin/payments/unresolved-webhooks/${provider}/${eventId}/resolve`,
      );

    // 1. Substring MKT-100 vs pi_sub_1000 -> 422 UNVERIFIED_ORDER_ASSOCIATION
    const resSubstr = await sendResolve('stripe', 'evt_p4_substr', 'MKT-100');
    expect(resSubstr?.status).toBe(422);
    expect(((await resSubstr!.json()) as { code: string }).code).toBe('UNVERIFIED_ORDER_ASSOCIATION');

    // 2. Description-only injection with NO gateway match -> 422 UNVERIFIED_ORDER_ASSOCIATION
    const resDesc = await sendResolve('stripe', 'evt_p4_desc', 'MKT-100');
    expect(resDesc?.status).toBe(422);
    expect(((await resDesc!.json()) as { code: string }).code).toBe('UNVERIFIED_ORDER_ASSOCIATION');

    // 3. Matching gateway ID PLUS conflicting explicit metadata.order_number -> 422 UNVERIFIED_ORDER_ASSOCIATION
    const resConflict = await sendResolve('stripe', 'evt_p4_conflict', 'MKT-100');
    expect(resConflict?.status).toBe(422);
    expect(((await resConflict!.json()) as { code: string }).code).toBe('UNVERIFIED_ORDER_ASSOCIATION');

    // 4. Genuine structured match succeeds (200)
    const resValid = await sendResolve('stripe', 'evt_p4_substr', 'MKT-1000');
    expect(resValid?.status).toBe(200);

    // 5. Cashfree order_id resolves MKT-CF-200 cleanly
    const resCf = await sendResolve('cashfree', 'evt_p4_cf', 'MKT-CF-200');
    expect(resCf?.status).toBe(200);
  });
});

describe('Priority 5 — Stale refund observability, webhook quarantine hygiene & missing currency safety', () => {
  it('flags unknown/stale-pending unresolved refunds with stale_refund_unmatched and clears on reconciliation', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-P5-STALE-1',
        paymentProvider: 'razorpay',
        gatewayOrderId: 'order_rzp_p5_1',
        gatewayPaymentId: 'pay_rzp_p5_1',
      }),
    );
    const twentyMinutesAgo = new Date(Date.now() - 20 * 60_000).toISOString();
    runtimeState.orderRefunds.push({
      id: 'rfnd-p5-stale',
      orderNumber: 'MKT-P5-STALE-1',
      provider: 'razorpay',
      gatewayRefundId: 'rfnd_p5_pending_1',
      amountINR: 200,
      refundCurrency: 'INR',
      refundAmountSubunits: 20000,
      idempotencyKey: 'idem-p5-1',
      reason: 'Stale test',
      status: 'pending',
      errorMessage: null,
      createdAt: twentyMinutesAgo,
      updatedAt: twentyMinutesAgo,
    });

    // 1. Gateway reports refund still pending -> records stale_refund_unmatched
    let gatewaySettled = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('api.razorpay.com/v1/refunds/rfnd_p5_pending_1')) {
        return new Response(
          JSON.stringify({ id: 'rfnd_p5_pending_1', status: gatewaySettled ? 'processed' : 'pending' }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    await reconcilePendingPayments(env);
    const staleRec = runtimeState.financialReconciliationRecords.find(
      (r) => r.dedupKey === 'stale_refund:rfnd-p5-stale:MKT-P5-STALE-1',
    );
    expect(staleRec?.recordType).toBe('stale_refund_unmatched');
    expect(staleRec?.status).toBe('open');

    // 2. Gateway settles refund -> next reconcile settles refund & resolves stale_refund_unmatched
    gatewaySettled = true;
    await reconcilePendingPayments(env);
    expect(staleRec?.status).toBe('resolved');
    expect(runtimeState.orderRefunds.find((r) => r.id === 'rfnd-p5-stale')?.status).toBe('processed');
  });

  it('preserves reviewRequired lastError on deferWebhookProcessing & clears stale quarantineReason on completeWebhookProcessing', async () => {
    const env = makeEnv();
    await beginWebhookProcessing(env, 'razorpay', 'evt_p5_hygiene', 'payment.captured', { ok: true });
    await quarantineWebhookProcessing(env, 'razorpay', 'evt_p5_hygiene', 'MALFORMED_WEBHOOK_AMOUNT', 'Original quarantine reason');

    await deferWebhookProcessing(
      env,
      'razorpay',
      'evt_p5_hygiene',
      'Attempted overwrite error',
      new Date(Date.now() + 60_000).toISOString(),
    );
    const afterDefer = runtimeState.webhookEvents.get('razorpay:evt_p5_hygiene')!;
    expect(afterDefer.lastError).toBe('Original quarantine reason');
    expect(afterDefer.nextRetryAt).toBeNull();

    await completeWebhookProcessing(env, 'razorpay', 'evt_p5_hygiene', { resolvedAction: 'admin_retried' });
    const afterComplete = runtimeState.webhookEvents.get('razorpay:evt_p5_hygiene')!;
    expect(afterComplete.status).toBe('processed');
    expect(afterComplete.reviewRequired).toBe(false);
    expect(afterComplete.quarantineReason).toBeNull();
    expect(afterComplete.lastError).toBeNull();
  });

  it('quarantines capture & refund webhooks missing currency instead of falling back to expectedCurrency', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-P5-NO-CUR-RZP',
        paymentStatus: 'pending',
        gatewayOrderId: 'order_rzp_nocur',
        gatewayPaymentId: null,
        totalINR: 500,
        providerAmountSubunits: 50000,
      }),
      makeStoredOrder({
        orderNumber: 'MKT-P5-NO-CUR-CF',
        paymentProvider: 'cashfree',
        paymentMethod: 'cashfree',
        paymentStatus: 'paid',
        gatewayOrderId: 'MKT-P5-NO-CUR-CF',
        gatewayPaymentId: 'cf_pay_nocur',
        totalINR: 500,
        providerAmountSubunits: 50000,
      }),
      makeStoredOrder({
        orderNumber: 'MKT-P5-NO-CUR-PP',
        paymentProvider: 'paypal',
        paymentMethod: 'paypal',
        paymentStatus: 'pending',
        gatewayOrderId: 'PP-NOCUR-1',
        gatewayPaymentId: null,
        totalINR: 900,
        currency: 'USD',
        presentmentCurrency: 'USD',
        presentmentAmountSubunits: 1000,
        providerCurrency: 'USD',
        providerAmountSubunits: 1000,
      }),
    );

    // 1. Razorpay capture missing currency -> 202 UNSUPPORTED_WEBHOOK_CURRENCY
    const rzpCap = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'payment.captured',
        payload: {
          payment: { entity: { id: 'pay_rzp_nocur', order_id: 'order_rzp_nocur', amount: 50000 } },
        },
      },
      'evt_p5_rzp_nocur',
    );
    expect(rzpCap.status).toBe(202);
    expect(((await rzpCap.json()) as { reason: string }).reason).toBe('UNSUPPORTED_WEBHOOK_CURRENCY');
    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-P5-NO-CUR-RZP')?.paymentStatus).toBe('pending');

    // 2. Cashfree refund missing currency -> 202 UNSUPPORTED_WEBHOOK_CURRENCY
    const cfRef = await sendSignedCashfreeWebhook(env, {
      type: 'REFUND_STATUS_WEBHOOK',
      event_time: new Date().toISOString(),
      data: {
        refund: {
          order_id: 'MKT-P5-NO-CUR-CF',
          cf_refund_id: 'cf_rfnd_nocur',
          refund_amount: 100,
          refund_status: 'SUCCESS',
        },
      },
    });
    expect(cfRef.status).toBe(202);
    expect(((await cfRef.json()) as { reason: string }).reason).toBe('UNSUPPORTED_WEBHOOK_CURRENCY');
    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-P5-NO-CUR-CF')?.refundedINR).toBe(0);

    // 3. PayPal capture missing currency_code -> 202 UNSUPPORTED_WEBHOOK_CURRENCY
    const ppCap = await sendSignedPayPalWebhook(env, {
      id: 'WH-PP-CAP-NOCUR',
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      resource: {
        id: 'CAP-NOCUR-1',
        custom_id: 'MKT-P5-NO-CUR-PP',
        amount: { value: '10.00' },
        supplementary_data: { related_ids: { order_id: 'PP-NOCUR-1' } },
      },
    });
    expect(ppCap.status).toBe(202);
    expect(((await ppCap.json()) as { reason: string }).reason).toBe('UNSUPPORTED_WEBHOOK_CURRENCY');
    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-P5-NO-CUR-PP')?.paymentStatus).toBe('pending');
  });
});

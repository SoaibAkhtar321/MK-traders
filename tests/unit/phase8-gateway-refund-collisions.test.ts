import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../fixtures/legacyProducts';
import { hmacSha256Hex } from '../../worker/lib/crypto';
import {
  listFinancialReconciliationRecords,
  resetRuntimeState,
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
    RAZORPAY_KEY_ID: 'rzp_live_p8',
    RAZORPAY_KEY_SECRET: 'rzp_sec_p8',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_secret_p8',
    STRIPE_SECRET_KEY: 'sk_live_p8',
    STRIPE_WEBHOOK_SECRET: 'whsec_p8_secret',
    CASHFREE_CLIENT_ID: 'cf_id_p8',
    CASHFREE_CLIENT_SECRET: 'cf_sec_p8',
    CASHFREE_WEBHOOK_SECRET: 'cf_wh_secret_p8',
    PAYPAL_CLIENT_ID: 'pp_client_p8',
    PAYPAL_CLIENT_SECRET: 'pp_secret_p8',
    PAYPAL_WEBHOOK_ID: 'wh_paypal_p8',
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
    orderNumber: 'MKT-P8-ORDER-1',
    createdAt: new Date().toISOString(),
    paymentMethod: 'razorpay',
    paymentProvider: 'razorpay',
    paymentStatus: 'paid',
    fulfillmentStatus: 'delivered',
    gatewayOrderId: 'order_rzp_p8_1',
    gatewayPaymentId: 'pay_rzp_p8_1',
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
      fullName: 'Phase 8 Buyer',
      phone: '+91 98765 43210',
      email: 'buyer-p8@mktraders.in',
      houseBuilding: '14 Market St',
      streetArea: 'Civil Lines',
      city: 'Rampur',
      state: 'Uttar Pradesh',
      postalCode: '244927',
      countryCode: 'IN',
    },
    items: [
      {
        productId: p.id,
        productName: p.name,
        variantId: v.id,
        variantName: v.name,
        sku: v.sku,
        quantity: 1,
        unitPriceINR: 1000,
        lineTotalINR: 1000,
      },
    ],
    ...overrides,
  };
}

function toDbOrderRow(order: Record<string, unknown>): Record<string, unknown> {
  return {
    id: `uuid-${String(order.orderNumber)}`,
    order_number: order.orderNumber,
    payment_method: order.paymentMethod || 'razorpay',
    payment_provider: order.paymentProvider || 'razorpay',
    payment_status: order.paymentStatus || 'paid',
    fulfillment_status: order.fulfillmentStatus || 'delivered',
    gateway_order_id: order.gatewayOrderId,
    gateway_payment_id: order.gatewayPaymentId,
    subtotal_inr: order.subtotalINR ?? 1000,
    discount_inr: 0,
    tax_inr: 0,
    shipping_inr: 0,
    total_inr: order.totalINR ?? 1000,
    refunded_inr: order.refundedINR ?? 0,
    currency: order.currency || 'INR',
    payment_currency: order.paymentCurrency || 'INR',
    provider_currency: order.providerCurrency || 'INR',
    provider_amount_subunits: order.providerAmountSubunits ?? 100000,
    base_amount_inr: order.baseAmountINR ?? 1000,
    base_amount_subunits: order.baseAmountSubunits ?? 100000,
    presentment_currency: order.presentmentCurrency || 'INR',
    presentment_amount_subunits: order.presentmentAmountSubunits ?? 100000,
    fx_rate_used: 1,
    fx_rate_source: 'base',
    fx_rate_timestamp: order.createdAt,
    settlement_currency: 'INR',
    customer_name: 'Phase 8 Buyer',
    customer_phone: '+91 98765 43210',
    customer_email: 'buyer-p8@mktraders.in',
    delivery_address: {},
    items: order.items || [],
    created_at: order.createdAt || new Date().toISOString(),
    updated_at: order.createdAt || new Date().toISOString(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  resetRuntimeState();
});

// -----------------------------------------------------------------------------
// 1. Static Migration 0030 Contract Tests
// -----------------------------------------------------------------------------
describe('migration 0030 (Phase 8: gateway refund-ID collision remediation) static contract', () => {
  const dir = join(process.cwd(), 'supabase', 'migrations');
  const file = readdirSync(dir).find((f) => f.startsWith('0030_'))!;
  const sql = readFileSync(join(dir, file), 'utf8');

  it('immediately follows migration 0029 without renaming historical migrations', () => {
    const names = readdirSync(dir).filter((f) => /^\d{4}_/.test(f)).sort();
    const idx = names.indexOf(file);
    expect(idx).toBeGreaterThan(0);
    expect(names[idx - 1].startsWith('0029_')).toBe(true);
  });

  it('protects held reservations from direct finalize/webhook bypasses via transaction-local GUC', () => {
    expect(sql).toContain('HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION');
    expect(sql).toContain("current_setting('mk.resolving_held_refund', true)");
    expect(sql).toContain("set_config('mk.resolving_held_refund', 'on', true)");
    expect(sql).toContain("set_config('mk.resolving_held_refund', 'off', true)");
    expect(sql).toContain('held_reservation_conflict_review');
  });

  it('enforces gateway_refund_id immutability, canonical L5 locking, ambiguity protection, and ledger checks', () => {
    expect(sql).toContain('order_refunds_gateway_id_immutable');
    expect(sql).toContain('GATEWAY_REFUND_ID_MISMATCH');
    expect(sql).toContain('AMBIGUOUS_REFUND_RESERVATION_MATCH');
    expect(sql).toContain('GATEWAY_REFUND_LEDGER_CONFLICT');
    expect(sql).toContain('GATEWAY_REFUND_AMOUNT_MISMATCH');
    expect(sql).toContain("pg_advisory_xact_lock(hashtext('gateway_refund:'");
    expect(sql).toContain('gateway_refund_id_mismatch_review');
    expect(sql).toContain('ambiguous_webhook_refund_match');
    expect(sql).toContain('gateway_refund_reference_mismatch');
  });

  it('keeps strict SECURITY DEFINER search_path, service_role-only privileges, and no float/destructive DDL', () => {
    expect(sql).toContain('SET search_path = public, pg_temp');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.finalize_order_refund_atomic(uuid, text, text, text, text, jsonb)',
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.finalize_order_refund_atomic(uuid, text, text, text, text, jsonb)',
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.record_webhook_refund_atomic(text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb)',
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.hold_refund_reservation_for_review(uuid, text, text, uuid, text, jsonb)',
    );
    expect(sql).not.toMatch(/\b(float|double precision|real)\b/i);
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
  });
});

// -----------------------------------------------------------------------------
// 2. Worker Admin Refund Initiation — Collisions, Reference Validation, Concurrency, Partial Failure
// -----------------------------------------------------------------------------
describe('Phase 8 admin refund initiation collision & integrity safeguards', () => {
  it('returns HTTP 409, preserves held reservation, and writes audit evidence on cross-order gateway refund ID collision', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://supabase.test',
      SUPABASE_SERVICE_ROLE_KEY: 'srv_test_key',
    });
    const jwt = makeFakeJwt('11111111-1111-4111-8111-111111111130', 'admin@mktraders.in');
    const orderB = makeStoredOrder({ orderNumber: 'MKT-P8-B', gatewayPaymentId: 'pay_p8_b' });
    const auditPosts: Array<Record<string, unknown>> = [];
    const eventPosts: Array<Record<string, unknown>> = [];
    const reconPosts: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '11111111-1111-4111-8111-111111111130', email: 'admin@mktraders.in' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/orders?')) {
        return new Response(JSON.stringify([toDbOrderRow(orderB)]), { status: 200 });
      }
      if (url.includes('/rest/v1/payments?')) {
        return new Response(
          JSON.stringify([
            {
              order_number: 'MKT-P8-B',
              provider: 'razorpay',
              gateway_payment_id: 'pay_p8_b',
              gateway_order_id: 'order_rzp_p8_1',
              currency: 'INR',
              amount_subunits: 100000,
              status: 'captured',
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
              refund_id: '11111111-2222-4333-8444-555555555555',
              status: 'pending',
              amount_inr: 200,
              refund_currency: 'INR',
              refund_amount_subunits: 20000,
              gateway_refund_id: null,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('api.razorpay.com/v1/payments/pay_p8_b/refund')) {
        return new Response(
          JSON.stringify({
            id: 'rfnd_p8_owned_by_a',
            status: 'processed',
            payment_id: 'pay_p8_b',
            currency: 'INR',
            amount: 20000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        return new Response(
          JSON.stringify([
            {
              ok: false,
              code: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
              status: 'unknown',
              cumulative_refunded_subunits: 0,
              cumulative_refunded_inr: 0,
              order_payment_status: 'paid',
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/financial_reconciliation_records')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        reconPosts.push(body);
        return new Response(JSON.stringify([body]), { status: 201 });
      }
      if (url.includes('/rest/v1/order_events')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        eventPosts.push(body);
        return new Response(JSON.stringify([body]), { status: 201 });
      }
      if (url.includes('/rest/v1/audit_logs')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        auditPosts.push(body);
        return new Response(JSON.stringify([body]), { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const req = new Request('https://mktraders.in/api/admin/orders/MKT-P8-B/refund', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${jwt}`,
        'Idempotency-Key': 'p8-xord-b-1',
      },
      body: JSON.stringify({ amountINR: 200, reason: 'cross-order test' }),
    });

    const res = await handleOrderRoutes(req, env, '/api/admin/orders/MKT-P8-B/refund');
    expect(res?.status).toBe(409);
    const body = (await res?.json()) as Record<string, unknown>;
    expect(body.code).toBe('CROSS_ORDER_GATEWAY_REFUND_CONFLICT');
    expect(body.error).toContain('held for admin review');

    expect(reconPosts.some((r) => r.record_type === 'cross_order_refund_conflict')).toBe(true);
    expect(eventPosts.some((e) => e.event_type === 'cross_order_refund_conflict')).toBe(true);
    expect(auditPosts.some((a) => a.action === 'cross_order_refund_conflict')).toBe(true);
  });

  it('rejects gateway refund response whose payment_id disagrees with authoritative order and holds as unknown without attributing gatewayRefundId', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://supabase.test',
      SUPABASE_SERVICE_ROLE_KEY: 'srv_test_key',
    });
    const jwt = makeFakeJwt('11111111-1111-4111-8111-111111111130', 'admin@mktraders.in');
    const order = makeStoredOrder({ orderNumber: 'MKT-P8-MISMATCH', gatewayPaymentId: 'pay_p8_expected' });
    const finalizeBodies: Array<Record<string, unknown>> = [];
    const reconPosts: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '11111111-1111-4111-8111-111111111130', email: 'admin@mktraders.in' }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/orders?')) {
        return new Response(JSON.stringify([toDbOrderRow(order)]), { status: 200 });
      }
      if (url.includes('/rest/v1/payments?')) {
        return new Response(
          JSON.stringify([
            {
              order_number: 'MKT-P8-MISMATCH',
              provider: 'razorpay',
              gateway_payment_id: 'pay_p8_expected',
              gateway_order_id: 'order_rzp_p8_1',
              currency: 'INR',
              amount_subunits: 100000,
              status: 'captured',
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
              refund_id: '22222222-2222-4222-8222-222222222222',
              status: 'pending',
              amount_inr: 250,
              refund_currency: 'INR',
              refund_amount_subunits: 25000,
              gateway_refund_id: null,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('api.razorpay.com/v1/payments/pay_p8_expected/refund')) {
        return new Response(
          JSON.stringify({
            id: 'rfnd_p8_wrong_payment',
            status: 'processed',
            payment_id: 'pay_p8_SOME_OTHER_ORDER',
            currency: 'INR',
            amount: 25000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        finalizeBodies.push(body);
        return new Response(
          JSON.stringify([
            {
              ok: true,
              code: 'FINALIZED',
              status: 'unknown',
              cumulative_refunded_subunits: 0,
              cumulative_refunded_inr: 0,
              order_payment_status: 'paid',
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/financial_reconciliation_records')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        reconPosts.push(body);
        return new Response(JSON.stringify([body]), { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const req = new Request('https://mktraders.in/api/admin/orders/MKT-P8-MISMATCH/refund', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${jwt}`,
        'Idempotency-Key': 'p8-ref-mismatch-1',
      },
      body: JSON.stringify({ amountINR: 250, reason: 'reference mismatch test' }),
    });

    const res = await handleOrderRoutes(req, env, '/api/admin/orders/MKT-P8-MISMATCH/refund');
    expect(res?.status).toBe(502);

    // Must finalize as 'unknown' with p_gateway_refund_id = null and heldForReview = true
    expect(finalizeBodies).toHaveLength(1);
    expect(finalizeBodies[0].p_status).toBe('unknown');
    expect(finalizeBodies[0].p_gateway_refund_id).toBeNull();
    const rawMeta = finalizeBodies[0].p_raw_meta as Record<string, unknown>;
    expect(rawMeta.heldForReview).toBe(true);
    expect(rawMeta.conflictCode).toBe('GATEWAY_REFUND_REFERENCE_MISMATCH');

    const mismatchRec = reconPosts.find((r) => r.record_type === 'gateway_refund_reference_mismatch');
    expect(mismatchRec).toBeDefined();
    expect(mismatchRec?.refund_id).toBe('22222222-2222-4222-8222-222222222222');
  });

  it('handles concurrent admin refund operations returning the same duplicate gateway refund ID safely (1 succeeds, 1 held 409)', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://supabase.test',
      SUPABASE_SERVICE_ROLE_KEY: 'srv_test_key',
    });
    const jwt = makeFakeJwt('11111111-1111-4111-8111-111111111130', 'admin@mktraders.in');
    const order = makeStoredOrder({ orderNumber: 'MKT-P8-CONC', gatewayPaymentId: 'pay_p8_conc' });
    let reserveSeq = 0;
    const claimedGatewayIds = new Set<string>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '11111111-1111-4111-8111-111111111130', email: 'admin@mktraders.in' }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/orders?')) {
        return new Response(JSON.stringify([toDbOrderRow(order)]), { status: 200 });
      }
      if (url.includes('/rest/v1/payments?')) {
        return new Response(
          JSON.stringify([
            {
              order_number: 'MKT-P8-CONC',
              provider: 'razorpay',
              gateway_payment_id: 'pay_p8_conc',
              gateway_order_id: 'order_rzp_p8_1',
              currency: 'INR',
              amount_subunits: 100000,
              status: 'captured',
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        reserveSeq += 1;
        return new Response(
          JSON.stringify([
            {
              ok: true,
              code: 'RESERVED',
              refund_id: `33333333-3333-4333-8333-33333333330${reserveSeq}`,
              status: 'pending',
              amount_inr: 200,
              refund_currency: 'INR',
              refund_amount_subunits: 20000,
              gateway_refund_id: null,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('api.razorpay.com/v1/payments/pay_p8_conc/refund')) {
        await new Promise((r) => setTimeout(r, 10));
        return new Response(
          JSON.stringify({
            id: 'rfnd_p8_concurrent_dup',
            status: 'processed',
            payment_id: 'pay_p8_conc',
            currency: 'INR',
            amount: 20000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as { p_gateway_refund_id?: string };
        const gwId = String(body.p_gateway_refund_id || '');
        if (claimedGatewayIds.has(gwId)) {
          return new Response(
            JSON.stringify([
              {
                ok: false,
                code: 'DUPLICATE_GATEWAY_REFUND_ID',
                status: 'unknown',
                cumulative_refunded_subunits: 20000,
                cumulative_refunded_inr: 200,
                order_payment_status: 'partially_refunded',
              },
            ]),
            { status: 200 },
          );
        }
        claimedGatewayIds.add(gwId);
        return new Response(
          JSON.stringify([
            {
              ok: true,
              code: 'FINALIZED',
              status: 'processed',
              cumulative_refunded_subunits: 20000,
              cumulative_refunded_inr: 200,
              order_payment_status: 'partially_refunded',
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const mkReq = (idemKey: string) =>
      new Request('https://mktraders.in/api/admin/orders/MKT-P8-CONC/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${jwt}`,
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({ amountINR: 200, reason: 'concurrent refund' }),
      });

    const [r1, r2] = await Promise.all([
      handleOrderRoutes(mkReq('p8-conc-key-1'), env, '/api/admin/orders/MKT-P8-CONC/refund'),
      handleOrderRoutes(mkReq('p8-conc-key-2'), env, '/api/admin/orders/MKT-P8-CONC/refund'),
    ]);

    expect([r1?.status, r2?.status].sort()).toEqual([200, 409]);
  });

  it('persists durable reconciliation evidence with gatewayRefundId when Supabase Phase 3 finalize fails', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://supabase.test',
      SUPABASE_SERVICE_ROLE_KEY: 'srv_test_key',
    });
    const jwt = makeFakeJwt('11111111-1111-4111-8111-111111111130', 'admin@mktraders.in');
    const order = makeStoredOrder({ orderNumber: 'MKT-P8-PARTIAL', gatewayPaymentId: 'pay_rzp_partial' });
    const reconPosts: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '11111111-1111-4111-8111-111111111130', email: 'admin@mktraders.in' }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/orders?')) {
        return new Response(JSON.stringify([toDbOrderRow(order)]), { status: 200 });
      }
      if (url.includes('/rest/v1/payments?')) {
        return new Response(
          JSON.stringify([
            {
              order_number: 'MKT-P8-PARTIAL',
              provider: 'razorpay',
              gateway_payment_id: 'pay_rzp_partial',
              gateway_order_id: 'order_rzp_p8_1',
              currency: 'INR',
              amount_subunits: 100000,
              status: 'captured',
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
              refund_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              status: 'pending',
              amount_inr: 200,
              refund_currency: 'INR',
              refund_amount_subunits: 20000,
              gateway_refund_id: null,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('api.razorpay.com/v1/payments/pay_rzp_partial/refund')) {
        return new Response(
          JSON.stringify({
            id: 'rfnd_p8_partial_live_1',
            status: 'processed',
            payment_id: 'pay_rzp_partial',
            currency: 'INR',
            amount: 20000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        return new Response('database unavailable', { status: 503 });
      }
      if (url.includes('/rest/v1/financial_reconciliation_records')) {
        const payload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        reconPosts.push(payload);
        return new Response(JSON.stringify([payload]), { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const req = new Request('https://mktraders.in/api/admin/orders/MKT-P8-PARTIAL/refund', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${jwt}`,
        'Idempotency-Key': 'p8-partial-fail-1',
      },
      body: JSON.stringify({ amountINR: 200, reason: 'partial failure test' }),
    });

    const res = await handleOrderRoutes(req, env, '/api/admin/orders/MKT-P8-PARTIAL/refund');
    expect(res?.status).toBe(503);

    const staleRec = reconPosts.find((r) => r.record_type === 'stale_refund_unmatched');
    expect(staleRec).toBeDefined();
    expect(staleRec?.gateway_refund_id).toBe('rfnd_p8_partial_live_1');
    expect(staleRec?.refund_id).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  });
});

// -----------------------------------------------------------------------------
// 3. Reconciliation Safeguards (Skip Held, Reference Mismatch, Ambiguity, Collisions)
// -----------------------------------------------------------------------------
describe('Phase 8 reconcilePendingPayments safeguards', () => {
  it('never touches or auto-releases held reservations during scheduled reconciliation', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({ orderNumber: 'MKT-P8-HELD', gatewayPaymentId: 'pay_p8_held' }),
    );
    runtimeState.orderRefunds.push({
      id: 'ref-held-1',
      orderNumber: 'MKT-P8-HELD',
      provider: 'razorpay',
      amountINR: 200,
      refundCurrency: 'INR',
      refundAmountSubunits: 20000,
      idempotencyKey: 'idem-held-1',
      reason: 'held collision',
      status: 'unknown',
      errorMessage: null,
      rawMeta: { heldForReview: true, conflictCode: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' },
      createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const summary = await reconcilePendingPayments(env);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(summary.reconciledRefundsCount).toBe(0);

    const ref = runtimeState.orderRefunds.find((r) => r.id === 'ref-held-1');
    expect(ref?.status).toBe('unknown');
    expect(ref?.rawMeta?.heldForReview).toBe(true);
  });

  it('rejects gateway lookup with mismatched payment_id during reconciliation and records evidence', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({ orderNumber: 'MKT-P8-REC-MISMATCH', gatewayPaymentId: 'pay_p8_rec_exp' }),
    );
    runtimeState.orderRefunds.push({
      id: 'ref-rec-mis-1',
      orderNumber: 'MKT-P8-REC-MISMATCH',
      provider: 'razorpay',
      gatewayRefundId: 'rfnd_p8_rec_bad_pay',
      amountINR: 200,
      refundCurrency: 'INR',
      refundAmountSubunits: 20000,
      idempotencyKey: 'idem-rec-mis-1',
      reason: 'pending lookup',
      status: 'pending',
      errorMessage: null,
      createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'rfnd_p8_rec_bad_pay',
          status: 'processed',
          payment_id: 'pay_p8_WRONG_PAYMENT',
          currency: 'INR',
          amount: 20000,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const summary = await reconcilePendingPayments(env);
    expect(summary.reconciledRefundsCount).toBe(0);
    expect(runtimeState.orderRefunds.find((r) => r.id === 'ref-rec-mis-1')?.status).toBe('pending');
    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-P8-REC-MISMATCH')?.refundedINR).toBe(0);

    const recs = await listFinancialReconciliationRecords(env, {
      orderNumber: 'MKT-P8-REC-MISMATCH',
      recordType: 'gateway_refund_reference_mismatch',
    });
    expect(recs.items).toHaveLength(1);
  });

  it('refuses to guess when Razorpay fallback list returns >1 matching refunds (records ambiguous_refund_pair)', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({ orderNumber: 'MKT-P8-REC-AMBIG', gatewayPaymentId: 'pay_p8_rec_ambig' }),
    );
    runtimeState.orderRefunds.push({
      id: 'ref-rec-ambig-1',
      orderNumber: 'MKT-P8-REC-AMBIG',
      provider: 'razorpay',
      amountINR: 200,
      refundCurrency: 'INR',
      refundAmountSubunits: 20000,
      idempotencyKey: 'idem-rec-ambig-1',
      reason: 'unlinked pending',
      status: 'pending',
      errorMessage: null,
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    });

    const nowSec = Math.floor(Date.now() / 1000);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            {
              id: 'rfnd_ambig_1',
              status: 'processed',
              payment_id: 'pay_p8_rec_ambig',
              currency: 'INR',
              amount: 20000,
              notes: { order_number: 'MKT-P8-REC-AMBIG' },
              created_at: nowSec - 60,
            },
            {
              id: 'rfnd_ambig_2',
              status: 'processed',
              payment_id: 'pay_p8_rec_ambig',
              currency: 'INR',
              amount: 20000,
              notes: { order_number: 'MKT-P8-REC-AMBIG' },
              created_at: nowSec - 30,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const summary = await reconcilePendingPayments(env);
    expect(summary.reconciledRefundsCount).toBe(0);
    const ref = runtimeState.orderRefunds.find((r) => r.id === 'ref-rec-ambig-1');
    expect(ref?.status).toBe('pending');
    expect(ref?.gatewayRefundId).toBeUndefined();

    const recs = await listFinancialReconciliationRecords(env, {
      orderNumber: 'MKT-P8-REC-AMBIG',
      recordType: 'ambiguous_refund_pair',
    });
    expect(recs.items).toHaveLength(1);
  });

  it('holds local reconciliation candidate when gateway refund ID collides with another order', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({ orderNumber: 'MKT-P8-REC-A', gatewayPaymentId: 'pay_p8_rec_a' }),
      makeStoredOrder({ orderNumber: 'MKT-P8-REC-B', gatewayPaymentId: 'pay_p8_rec_b' }),
    );
    runtimeState.orderRefunds.push(
      {
        id: 'ref-rec-owner-a',
        orderNumber: 'MKT-P8-REC-A',
        provider: 'razorpay',
        gatewayRefundId: 'rfnd_p8_rec_shared',
        amountINR: 200,
        refundCurrency: 'INR',
        refundAmountSubunits: 20000,
        idempotencyKey: 'idem-rec-a',
        reason: 'valid owner',
        status: 'processed',
        errorMessage: null,
        createdAt: new Date(Date.now() - 3600_000).toISOString(),
      },
      {
        id: 'ref-rec-victim-b',
        orderNumber: 'MKT-P8-REC-B',
        provider: 'razorpay',
        gatewayRefundId: 'rfnd_p8_rec_shared',
        amountINR: 200,
        refundCurrency: 'INR',
        refundAmountSubunits: 20000,
        idempotencyKey: 'idem-rec-b',
        reason: 'colliding pending',
        status: 'pending',
        errorMessage: null,
        createdAt: new Date(Date.now() - 3600_000).toISOString(),
      },
    );

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'rfnd_p8_rec_shared',
          status: 'processed',
          payment_id: 'pay_p8_rec_b',
          currency: 'INR',
          amount: 20000,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const summary = await reconcilePendingPayments(env);
    expect(summary.reconciledRefundsCount).toBe(0);
    const victim = runtimeState.orderRefunds.find((r) => r.id === 'ref-rec-victim-b');
    expect(victim?.status).toBe('unknown');
    expect(victim?.rawMeta?.heldForReview).toBe(true);
    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-P8-REC-B')?.refundedINR).toBe(0);
  });
});

// -----------------------------------------------------------------------------
// 4. Webhook Ingestion — Quarantine Deterministic Phase 8 Conflicts with HTTP 202
// -----------------------------------------------------------------------------
describe('Phase 8 webhook refund collision, ambiguity, and held-reservation protection', () => {
  it('quarantines ambiguous multi-reservation webhook match with HTTP 202 (never guesses or returns 500)', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({ orderNumber: 'MKT-P8-WH-AMBIG', gatewayPaymentId: 'pay_p8_wh_ambig' }),
    );
    const now = new Date().toISOString();
    runtimeState.orderRefunds.push(
      {
        id: 'ref-wh-ambig-1',
        orderNumber: 'MKT-P8-WH-AMBIG',
        provider: 'razorpay',
        amountINR: 250,
        refundCurrency: 'INR',
        refundAmountSubunits: 25000,
        idempotencyKey: 'idem-wh-ambig-1',
        reason: 'first pending',
        status: 'pending',
        errorMessage: null,
        createdAt: now,
      },
      {
        id: 'ref-wh-ambig-2',
        orderNumber: 'MKT-P8-WH-AMBIG',
        provider: 'razorpay',
        amountINR: 250,
        refundCurrency: 'INR',
        refundAmountSubunits: 25000,
        idempotencyKey: 'idem-wh-ambig-2',
        reason: 'second pending',
        status: 'pending',
        errorMessage: null,
        createdAt: now,
      },
    );

    const payload = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_p8_wh_ambig_1',
            payment_id: 'pay_p8_wh_ambig',
            amount: 25000,
            currency: 'INR',
            status: 'processed',
            notes: { order_number: 'MKT-P8-WH-AMBIG' },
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
        'x-razorpay-event-id': 'evt_p8_ambig_1',
      },
      body: payload,
    });

    const res = await handlePaymentRoutes(req, env, '/api/payments/webhook/razorpay');
    expect(res?.status).toBe(202);
    const body = (await res?.json()) as Record<string, unknown>;
    expect(body.quarantined).toBe(true);
    expect(body.reason).toBe('AMBIGUOUS_REFUND_RESERVATION_MATCH');

    expect(runtimeState.orderRefunds.find((r) => r.id === 'ref-wh-ambig-1')?.status).toBe('pending');
    expect(runtimeState.orderRefunds.find((r) => r.id === 'ref-wh-ambig-2')?.status).toBe('pending');
    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-P8-WH-AMBIG')?.refundedINR).toBe(0);
    const recs = await listFinancialReconciliationRecords(env, {
      orderNumber: 'MKT-P8-WH-AMBIG',
      recordType: 'ambiguous_webhook_refund_match',
    });
    expect(recs.items).toHaveLength(1);
  });

  it('preserves held reservation and quarantines webhook with HTTP 202 when webhook targets held row', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({ orderNumber: 'MKT-P8-WH-HELD', gatewayPaymentId: 'pay_p8_wh_held' }),
    );
    const now = new Date().toISOString();
    runtimeState.orderRefunds.push({
      id: 'ref-wh-held-1',
      orderNumber: 'MKT-P8-WH-HELD',
      provider: 'razorpay',
      amountINR: 200,
      refundCurrency: 'INR',
      refundAmountSubunits: 20000,
      idempotencyKey: 'idem-wh-held-1',
      reason: 'held reservation',
      status: 'unknown',
      errorMessage: null,
      rawMeta: { heldForReview: true },
      createdAt: now,
    });

    const payload = JSON.stringify({
      event: 'refund.failed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_p8_wh_held_1',
            payment_id: 'pay_p8_wh_held',
            amount: 20000,
            currency: 'INR',
            status: 'failed',
            notes: {
              order_number: 'MKT-P8-WH-HELD',
              refund_record_id: 'ref-wh-held-1',
            },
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
        'x-razorpay-event-id': 'evt_p8_held_1',
      },
      body: payload,
    });

    const res = await handlePaymentRoutes(req, env, '/api/payments/webhook/razorpay');
    expect(res?.status).toBe(202);
    const body = (await res?.json()) as Record<string, unknown>;
    expect(body.quarantined).toBe(true);
    expect(body.reason).toBe('HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION');

    const ref = runtimeState.orderRefunds.find((r) => r.id === 'ref-wh-held-1');
    expect(ref?.status).toBe('unknown');
    expect(ref?.rawMeta?.heldForReview).toBe(true);

    const recs = await listFinancialReconciliationRecords(env, {
      orderNumber: 'MKT-P8-WH-HELD',
      recordType: 'held_reservation_conflict_review',
    });
    expect(recs.items).toHaveLength(1);
  });

  it('quarantines Supabase-backed webhook deterministic Phase 8 conflict codes with HTTP 202 (not 500)', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://supabase.test',
      SUPABASE_SERVICE_ROLE_KEY: 'srv_test_key',
    });
    const order = makeStoredOrder({ orderNumber: 'MKT-P8-SB-WH', gatewayPaymentId: 'pay_rzp_sb_wh' });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/rest/v1/rpc/begin_webhook_processing')) {
        return new Response(JSON.stringify([{ outcome: 'acquired', attempt_count: 1 }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/rpc/quarantine_webhook_processing')) {
        return new Response(JSON.stringify(true), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/orders?')) {
        return new Response(JSON.stringify([toDbOrderRow(order)]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/rpc/record_webhook_refund_atomic')) {
        return new Response(
          JSON.stringify([
            {
              ok: false,
              code: 'GATEWAY_REFUND_ID_MISMATCH',
              refund_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
              status: 'unknown',
              was_existing: true,
              cumulative_refunded_subunits: 0,
              cumulative_refunded_inr: 0,
              order_payment_status: 'paid',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const payload = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_p8_sb_mismatch',
            payment_id: 'pay_rzp_sb_wh',
            amount: 20000,
            currency: 'INR',
            status: 'processed',
            notes: { order_number: 'MKT-P8-SB-WH' },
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
        'x-razorpay-event-id': 'evt_p8_sb_mismatch_1',
      },
      body: payload,
    });

    const res = await handlePaymentRoutes(req, env, '/api/payments/webhook/razorpay');
    expect(res?.status).toBe(202);
    const body = (await res?.json()) as Record<string, unknown>;
    expect(body.quarantined).toBe(true);
    expect(body.reason).toBe('GATEWAY_REFUND_ID_MISMATCH');
  });
});

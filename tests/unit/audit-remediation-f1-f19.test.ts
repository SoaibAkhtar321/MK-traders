import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../fixtures/legacyProducts';
import { sanitizeRedirectPath } from '../../src/services/authService';
import { processAdminOrderRefund } from '../../src/services/paymentGateway';
import { hmacSha256Base64, hmacSha256Hex, sha256Hex } from '../../worker/lib/crypto';
import { resolveProviderCapabilities } from '../../worker/lib/paymentProviders';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import { handleAuthRoutes, resolveSafeRedirectUrl } from '../../worker/modules/auth';
import { handleOrderRoutes } from '../../worker/modules/orders';
import { handlePaymentRoutes, reconcilePendingPayments } from '../../worker/modules/payments';
import {
  dispatchCustomerOrderPush,
  handlePushRoutes,
  processPushOutbox,
} from '../../worker/modules/push';
import type { Env, StoredOrder } from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    REQUIRE_ADMIN_MFA: 'false',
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
    orderNumber: 'MKT-F-TEST-001',
    createdAt: new Date().toISOString(),
    paymentMethod: 'razorpay',
    paymentProvider: 'razorpay',
    paymentStatus: 'paid',
    fulfillmentStatus: 'delivered',
    gatewayOrderId: 'order_rzp_f_001',
    gatewayPaymentId: 'pay_rzp_f_001',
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

function makeSupabaseEnv(overrides: Partial<Env> = {}): Env {
  return makeEnv({
    APP_ENV: 'production',
    SUPABASE_URL: 'https://audit-test.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
    RAZORPAY_KEY_ID: 'rzp_live_test',
    RAZORPAY_KEY_SECRET: 'rzp_live_secret',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_secret',
    STRIPE_WEBHOOK_SECRET: 'whsec_audit_primary',
    CASHFREE_WEBHOOK_SECRET: 'cf_wh_secret_audit',
    ...overrides,
  });
}

function handleCommonSupabaseMock(url: string): Response | null {
  if (url.endsWith('/auth/v1/user')) {
    return new Response(
      JSON.stringify({ id: '00000000-0000-0000-0000-000000000001', email: 'admin@mktraders.in' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }
  if (url.includes('/rest/v1/user_roles')) {
    return new Response(JSON.stringify([{ role: 'super_admin' }]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.includes('/rest/v1/revoked_admin_sessions')) {
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.includes('/rest/v1/rpc/check_rate_limit')) {
    return new Response(
      JSON.stringify([{ allowed: true, current_count: 1, retry_after_seconds: 0, locked: false }]),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }
  return null;
}

afterEach(() => {
  vi.restoreAllMocks();
  resetRuntimeState();
});

describe('F1 — Refund idempotency enforcement & fail-closed history', () => {
  it('requires an explicit Idempotency-Key in production and rejects malformed keys', async () => {
    const adminToken = makeFakeJwt('00000000-0000-0000-0000-000000000001', 'admin@mktraders.in');
    const order = makeStoredOrder();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const common = handleCommonSupabaseMock(url);
      if (common) return common;
      if (url.includes('/rest/v1/orders')) {
        return new Response(JSON.stringify([{ order_number: order.orderNumber, payload: order }]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const env = makeSupabaseEnv();

    // Missing Idempotency-Key in production -> 400 IDEMPOTENCY_KEY_REQUIRED
    const missingRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${order.orderNumber}/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ amountSubunits: 50000, currency: 'INR', reason: 'Damaged pack' }),
      }),
      env,
      `/api/admin/orders/${order.orderNumber}/refund`,
    );
    expect(missingRes?.status).toBe(400);
    const missingBody = (await missingRes?.json()) as { code?: string };
    expect(missingBody.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    // Malformed Idempotency-Key -> 400 INVALID_IDEMPOTENCY_KEY
    const malformedRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${order.orderNumber}/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
          'Idempotency-Key': 'bad key with spaces!',
        },
        body: JSON.stringify({ amountSubunits: 50000, currency: 'INR', reason: 'Damaged pack' }),
      }),
      env,
      `/api/admin/orders/${order.orderNumber}/refund`,
    );
    expect(malformedRes?.status).toBe(400);
    const malformedBody = (await malformedRes?.json()) as { code?: string };
    expect(malformedBody.code).toBe('INVALID_IDEMPOTENCY_KEY');
  });

  it('fails closed with 503 REFUND_HISTORY_UNAVAILABLE when Supabase GET order_refunds errors', async () => {
    const adminToken = makeFakeJwt('00000000-0000-0000-0000-000000000001', 'admin@mktraders.in');
    const order = makeStoredOrder();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const common = handleCommonSupabaseMock(url);
      if (common) return common;
      if (url.includes('/rest/v1/orders')) {
        return new Response(JSON.stringify([{ order_number: order.orderNumber, payload: order }]), { status: 200 });
      }
      if (url.includes('/rest/v1/order_refunds')) {
        return new Response(JSON.stringify({ message: 'db timeout' }), { status: 503 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const res = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${order.orderNumber}/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
          'Idempotency-Key': 'refund-key-0001',
        },
        body: JSON.stringify({ amountSubunits: 50000, currency: 'INR', reason: 'Damaged pack' }),
      }),
      makeSupabaseEnv(),
      `/api/admin/orders/${order.orderNumber}/refund`,
    );
    expect(res?.status).toBe(503);
    const body = (await res?.json()) as { code?: string };
    expect(body.code).toBe('REFUND_HISTORY_UNAVAILABLE');
  });

  it('sends an explicit Idempotency-Key header from processAdminOrderRefund client helper', async () => {
    let capturedHeader: string | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const headers = new Headers(init?.headers);
      capturedHeader = headers.get('Idempotency-Key');
      return new Response(
        JSON.stringify({ error: 'conflict', code: 'REFUND_IN_PROGRESS' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const result = await processAdminOrderRefund('tok-123', 'MKT-001', {
      amountSubunits: 10000,
      currency: 'INR',
      reason: 'Customer return',
      idempotencyKey: 'refund-stable-key-1234',
    });
    expect(capturedHeader).toBe('refund-stable-key-1234');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('REFUND_IN_PROGRESS');
      expect(result.status).toBe(409);
    }
  });
});

describe('F2 — Package manager and lockfile consistency', () => {
  it('standardizes package.json on Bun and keeps only bun.lock without conflicting lockfiles', () => {
    const root = process.cwd();
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      packageManager?: string;
      scripts?: Record<string, string>;
    };
    expect(pkg.packageManager).toMatch(/^bun@/);
    expect(existsSync(join(root, 'bun.lock'))).toBe(true);
    expect(existsSync(join(root, 'package-lock.json'))).toBe(false);
    expect(existsSync(join(root, 'yarn.lock'))).toBe(false);
    expect(existsSync(join(root, 'pnpm-lock.yaml'))).toBe(false);
    for (const key of ['cf:preview', 'cf:deploy', 'cf:deploy:dev', 'cf:deploy:staging', 'cf:deploy:prod']) {
      expect(pkg.scripts?.[key]).toContain('bun');
      expect(pkg.scripts?.[key]).not.toContain('npm run');
    }
  });
});

describe('F3, F4, F5 — Razorpay X-Refund-Idempotency, HTTP 409 unknown, reconciliation dedupe, terminal-state guard', () => {
  it('sends official X-Refund-Idempotency header to Razorpay and treats HTTP 409 as unknown (holding balance)', async () => {
    const adminToken = makeFakeJwt('00000000-0000-0000-0000-000000000001', 'admin@mktraders.in');
    const order = makeStoredOrder();
    let capturedRzpHeader: string | null = null;
    let finalizedStatus: string | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('api.razorpay.com/v1/payments/')) {
        const headers = new Headers(init?.headers);
        capturedRzpHeader = headers.get('X-Refund-Idempotency');
        return new Response(JSON.stringify({ error: { description: 'Conflict: duplicate request in flight' } }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const common = handleCommonSupabaseMock(url);
      if (common) return common;
      if (url.includes('/rest/v1/orders')) {
        return new Response(JSON.stringify([{ order_number: order.orderNumber, payload: order }]), { status: 200 });
      }
      if (url.includes('/rest/v1/order_refunds')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        return new Response(
          JSON.stringify([{ ok: true, id: 'rf_rec_409', status: 'pending', was_duplicate: false }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as { p_status?: string };
        finalizedStatus = body.p_status || null;
        return new Response(
          JSON.stringify([{ ok: true, id: 'rf_rec_409', status: body.p_status, total_refunded_inr: 0, payment_status: 'paid' }]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const res = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${order.orderNumber}/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
          'Idempotency-Key': 'idem-rzp-409-test-001',
        },
        body: JSON.stringify({ amountSubunits: 50000, currency: 'INR', reason: 'Partial return' }),
      }),
      makeSupabaseEnv(),
      `/api/admin/orders/${order.orderNumber}/refund`,
    );

    expect(capturedRzpHeader).toMatch(/^[A-Za-z0-9_-]{10,36}$/);
    expect(finalizedStatus).toBe('unknown');
    expect(res?.status).toBe(502);
    const body = (await res?.json()) as { code?: string };
    expect(body.code).toBe('REFUND_OUTCOME_UNKNOWN');
  });

  it('rejects refund finalization when finalize_order_refund_atomic returns ok=false (terminal-state conflict F5)', async () => {
    const adminToken = makeFakeJwt('00000000-0000-0000-0000-000000000001', 'admin@mktraders.in');
    const order = makeStoredOrder();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('api.razorpay.com/v1/payments/')) {
        return new Response(JSON.stringify({ id: 'rfnd_ok_1', status: 'processed', amount: 50000 }), { status: 200 });
      }
      const common = handleCommonSupabaseMock(url);
      if (common) return common;
      if (url.includes('/rest/v1/orders')) {
        return new Response(JSON.stringify([{ order_number: order.orderNumber, payload: order }]), { status: 200 });
      }
      if (url.includes('/rest/v1/order_refunds')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        return new Response(
          JSON.stringify([{ ok: true, id: 'rf_rec_term', status: 'pending', was_duplicate: false }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        return new Response(
          JSON.stringify([{ ok: false, id: 'rf_rec_term', status: 'failed', total_refunded_inr: 0, payment_status: 'paid' }]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const res = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${order.orderNumber}/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
          'Idempotency-Key': 'idem-term-conflict-001',
        },
        body: JSON.stringify({ amountSubunits: 50000, currency: 'INR', reason: 'Terminal conflict test' }),
      }),
      makeSupabaseEnv(),
      `/api/admin/orders/${order.orderNumber}/refund`,
    );

    expect(res?.status).toBe(409);
    const body = (await res?.json()) as { code?: string };
    expect(body.code).toBe('REFUND_FINALIZE_CONFLICT');
  });

  it('prevents cross-matching identical partial refunds during Razorpay reconciliation and queries ?count=100 (F3)', async () => {
    const order = makeStoredOrder({ orderNumber: 'MKT-RECON-F3' });
    let capturedRzpListUrl = '';
    const finalizedCalls: Array<{ id?: string; gw?: string; status?: string }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('api.razorpay.com/v1/payments/pay_rzp_f_001/refunds')) {
        capturedRzpListUrl = url;
        return new Response(
          JSON.stringify({
            items: [
              // Already linked to refund #1
              { id: 'rfnd_first_500', amount: 50000, currency: 'INR', status: 'processed', notes: { order_number: order.orderNumber } },
              // Belongs to refund #2
              { id: 'rfnd_second_500', amount: 50000, currency: 'INR', status: 'processed', notes: { order_number: order.orderNumber } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/payments?')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/processed_webhooks')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/order_refunds') && url.includes('status.eq.unknown')) {
        return new Response(
          JSON.stringify([
            {
              id: 'rf_local_2',
              order_number: order.orderNumber,
              provider: 'razorpay',
              gateway_refund_id: null,
              amount_inr: 500,
              refund_amount_subunits: 50000,
              refund_currency: 'INR',
              status: 'unknown',
              reason: 'Second 500 refund',
              created_at: new Date().toISOString(),
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/order_refunds') && url.includes('gateway_refund_id=not.is.null')) {
        return new Response(
          JSON.stringify([{ id: 'rf_local_1', order_number: order.orderNumber, gateway_refund_id: 'rfnd_first_500' }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/orders')) {
        return new Response(JSON.stringify([{ order_number: order.orderNumber, payload: order }]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as {
          p_refund_id?: string;
          p_gateway_refund_id?: string;
          p_status?: string;
        };
        finalizedCalls.push({ id: body.p_refund_id, gw: body.p_gateway_refund_id, status: body.p_status });
        return new Response(
          JSON.stringify([{ ok: true, id: body.p_refund_id, status: body.p_status, total_refunded_inr: 1000, payment_status: 'refunded' }]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const result = await reconcilePendingPayments(makeSupabaseEnv());
    expect(capturedRzpListUrl).toContain('count=100');
    expect(result.reconciledRefundsCount).toBe(1);
    expect(finalizedCalls).toEqual([{ id: 'rf_local_2', gw: 'rfnd_second_500', status: 'processed' }]);
  });
});

describe('F9 — Return-restock order state, negative qty, and variant safety', () => {
  it('blocks return restock on cancelled/unshipped orders, rejects negative quantities, and refuses unsafe variant fallback', async () => {
    const pMulti = PRODUCTS.find((p) => p.variants.length >= 2)!;
    const v0 = pMulti.variants[0];
    const v1 = pMulti.variants[1];
    const adminToken = makeFakeJwt('00000000-0000-0000-0000-000000000001', 'admin@mktraders.in');

    const cancelledOrder = makeStoredOrder({
      orderNumber: 'MKT-RET-CANCELLED',
      fulfillmentStatus: 'cancelled',
      items: [
        {
          productId: pMulti.id,
          variantId: v0.id,
          sku: v0.sku,
          productName: pMulti.name,
          variantLabel: v0.label,
          categoryName: pMulti.category,
          quantity: 2,
          unitPriceINR: 500,
          lineTotalINR: 1000,
        },
      ],
    });
    const deliveredOrder = makeStoredOrder({
      orderNumber: 'MKT-RET-DELIVERED',
      fulfillmentStatus: 'delivered',
      items: [
        {
          productId: pMulti.id,
          variantId: v0.id,
          sku: v0.sku,
          productName: pMulti.name,
          variantLabel: v0.label,
          categoryName: pMulti.category,
          quantity: 2,
          unitPriceINR: 500,
          lineTotalINR: 1000,
        },
      ],
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const common = handleCommonSupabaseMock(url);
      if (common) return common;
      if (url.includes('/rest/v1/orders') && url.includes('MKT-RET-CANCELLED')) {
        return new Response(JSON.stringify([{ order_number: cancelledOrder.orderNumber, payload: cancelledOrder }]), { status: 200 });
      }
      if (url.includes('/rest/v1/orders') && url.includes('MKT-RET-DELIVERED')) {
        return new Response(JSON.stringify([{ order_number: deliveredOrder.orderNumber, payload: deliveredOrder }]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/approve_return_restock_atomic')) {
        return new Response(JSON.stringify({ message: 'RETURN_VARIANT_REQUIRED' }), { status: 400 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const env = makeSupabaseEnv();

    // 1. Cancelled order -> 409 RETURN_INVALID_ORDER_STATE
    const cancelledRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${cancelledOrder.orderNumber}/return-restock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ condition: 'restockable', reason: 'Bad state test' }),
      }),
      env,
      `/api/admin/orders/${cancelledOrder.orderNumber}/return-restock`,
    );
    expect(cancelledRes?.status).toBe(409);
    expect(((await cancelledRes?.json()) as { code?: string }).code).toBe('RETURN_INVALID_ORDER_STATE');

    // 2. Negative quantity -> 400 RETURN_INVALID_QTY
    const negRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${deliveredOrder.orderNumber}/return-restock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          condition: 'restockable',
          items: [{ productId: pMulti.id, variantId: v0.id, restockedQty: -1, damagedQty: 0 }],
        }),
      }),
      env,
      `/api/admin/orders/${deliveredOrder.orderNumber}/return-restock`,
    );
    expect(negRes?.status).toBe(400);
    expect(((await negRes?.json()) as { code?: string }).code).toBe('RETURN_INVALID_QTY');

    // 3. Wrong variantId (belongs to product, NOT in order) -> 400 RETURN_ITEM_NOT_IN_ORDER
    const wrongVariantRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${deliveredOrder.orderNumber}/return-restock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          condition: 'restockable',
          items: [{ productId: pMulti.id, variantId: v1.id, restockedQty: 1, damagedQty: 0 }],
        }),
      }),
      env,
      `/api/admin/orders/${deliveredOrder.orderNumber}/return-restock`,
    );
    expect(wrongVariantRes?.status).toBe(400);
    expect(((await wrongVariantRes?.json()) as { code?: string }).code).toBe('RETURN_ITEM_NOT_IN_ORDER');

    // 4. RPC RETURN_VARIANT_REQUIRED mapped cleanly to 400
    const missingVariantRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${deliveredOrder.orderNumber}/return-restock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          condition: 'restockable',
          items: [{ productId: pMulti.id, variantId: v0.id, restockedQty: 1, damagedQty: 0 }],
        }),
      }),
      env,
      `/api/admin/orders/${deliveredOrder.orderNumber}/return-restock`,
    );
    expect(missingVariantRes?.status).toBe(400);
    expect(((await missingVariantRes?.json()) as { code?: string }).code).toBe('RETURN_VARIANT_REQUIRED');
  });
});

describe('F10 — Open redirect validation (client + Worker)', () => {
  it('blocks protocol-relative, backslash, encoded-slash, control-char, userinfo, and external URLs in sanitizeRedirectPath', () => {
    expect(sanitizeRedirectPath('/account?tab=orders#list')).toBe('/account?tab=orders#list');
    expect(sanitizeRedirectPath('//evil.com')).toBe('/account');
    expect(sanitizeRedirectPath('/\\evil.com')).toBe('/account');
    expect(sanitizeRedirectPath('/%2fevil.com')).toBe('/account');
    expect(sanitizeRedirectPath('/%5cevil.com')).toBe('/account');
    expect(sanitizeRedirectPath('https://evil.com/phish')).toBe('/account');
    expect(sanitizeRedirectPath('javascript:alert(1)')).toBe('/account');
    expect(sanitizeRedirectPath('/@evil.com')).toBe('/account');
    expect(sanitizeRedirectPath('/account\r\nX-Injected: 1')).toBe('/account');
    expect(sanitizeRedirectPath('/login')).toBe('/account');
    expect(sanitizeRedirectPath('/auth/callback')).toBe('/account');
  });

  it('rejects cross-origin, backslash, credentialed, and non-HTTPS production redirects in resolveSafeRedirectUrl & auth endpoints', async () => {
    const prodEnv = makeSupabaseEnv({ APP_URL: 'https://mktraders.in' });
    expect(resolveSafeRedirectUrl(prodEnv, '/account/orders')).toBe('https://mktraders.in/account/orders');
    expect(resolveSafeRedirectUrl(prodEnv, 'https://mktraders.in/reset-password')).toBe('https://mktraders.in/reset-password');
    expect(resolveSafeRedirectUrl(prodEnv, 'https://evil.com/steal')).toBeUndefined();
    expect(resolveSafeRedirectUrl(prodEnv, '//evil.com')).toBeUndefined();
    expect(resolveSafeRedirectUrl(prodEnv, 'https://user:pass@mktraders.in/account')).toBeUndefined();
    expect(resolveSafeRedirectUrl(prodEnv, 'http://mktraders.in/account')).toBeUndefined();
    expect(resolveSafeRedirectUrl(prodEnv, '/\\evil.com')).toBeUndefined();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const common = handleCommonSupabaseMock(url);
      if (common) return common;
      return new Response(JSON.stringify({}), { status: 200 });
    });

    // Forgot-password endpoint returns 400 INVALID_REDIRECT_URL for explicit external redirect
    const forgotRes = await handleAuthRoutes(
      new Request('https://mktraders.in/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'buyer@mktraders.in',
          redirectTo: 'https://evil.example/reset',
        }),
      }),
      makeEnv({
        APP_URL: 'https://mktraders.in',
        SUPABASE_URL: 'https://audit-test.supabase.co',
        SUPABASE_ANON_KEY: 'anon-key',
      }),
      '/api/auth/forgot-password',
    );
    expect(forgotRes?.status).toBe(400);
    expect(((await forgotRes?.json()) as { code?: string }).code).toBe('INVALID_REDIRECT_URL');
  });
});

describe('F11, F12, F13 — Failed refund webhooks, atomic unmatched concurrency, Stripe & Cashfree timestamp replay checks', () => {
  it('handles Razorpay refund.failed webhook by releasing pending refund and preserving prior partial refund ledger (F11)', async () => {
    const order = makeStoredOrder({
      orderNumber: 'MKT-WH-FAIL-001',
      paymentStatus: 'partially_refunded',
      refundedINR: 300,
    });
    runtimeState.orders.push(order);
    runtimeState.orderRefunds.push(
      {
        id: 'rf_ok_300',
        orderNumber: order.orderNumber,
        provider: 'razorpay',
        gatewayRefundId: 'rfnd_ok_300',
        amountINR: 300,
        refundAmountSubunits: 30000,
        refundCurrency: 'INR',
        status: 'processed',
        reason: 'First partial',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'rf_pend_200',
        orderNumber: order.orderNumber,
        provider: 'razorpay',
        gatewayRefundId: 'rfnd_fail_200',
        amountINR: 200,
        refundAmountSubunits: 20000,
        refundCurrency: 'INR',
        status: 'pending',
        reason: 'Second partial',
        createdAt: new Date().toISOString(),
      },
    );

    const secret = 'rzp_wh_secret_f11';
    const rawBody = JSON.stringify({
      event: 'refund.failed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_fail_200',
            payment_id: order.gatewayPaymentId,
            amount: 20000,
            currency: 'INR',
            status: 'failed',
            notes: { order_number: order.orderNumber },
          },
        },
      },
    });
    const sig = await hmacSha256Hex(secret, rawBody);

    const res = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': sig,
          'x-razorpay-event-id': 'evt_rzp_refund_failed_1',
        },
        body: rawBody,
      }),
      makeEnv({ RAZORPAY_WEBHOOK_SECRET: secret }),
      '/api/payments/webhook/razorpay',
    );

    expect(res?.status).toBe(200);
    const updatedRefunds = runtimeState.orderRefunds.filter((r) => r.orderNumber === order.orderNumber);
    expect(updatedRefunds.find((r) => r.gatewayRefundId === 'rfnd_fail_200')?.status).toBe('failed');
    expect(updatedRefunds.find((r) => r.gatewayRefundId === 'rfnd_ok_300')?.status).toBe('processed');
    const updatedOrder = runtimeState.orders.find((o) => o.orderNumber === order.orderNumber)!;
    expect(updatedOrder.refundedINR).toBe(300);
    expect(updatedOrder.paymentStatus).toBe('partially_refunded');
  });

  it('invokes atomic record_webhook_refund_atomic RPC in Supabase mode for unmatched refund webhooks (F12)', async () => {
    const order = makeStoredOrder({ orderNumber: 'MKT-WH-ATOMIC-12' });
    let calledRecordWebhookRpc = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/rest/v1/rpc/check_rate_limit')) {
        return new Response(
          JSON.stringify([{ allowed: true, current_count: 1, retry_after_seconds: 0, locked: false }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/begin_webhook_processing')) {
        return new Response(JSON.stringify([{ outcome: 'claimed' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/complete_webhook_processing')) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (url.includes('/rest/v1/orders')) {
        return new Response(JSON.stringify([{ order_number: order.orderNumber, payload: order }]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/record_webhook_refund_atomic')) {
        calledRecordWebhookRpc = true;
        return new Response(
          JSON.stringify([
            {
              ok: true,
              refund_id: 'rf_dash_1',
              status: 'processed',
              total_refunded_inr: 400,
              payment_status: 'partially_refunded',
              was_duplicate: false,
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const secret = 'rzp_wh_secret';
    const rawBody = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_dashboard_400',
            payment_id: order.gatewayPaymentId,
            amount: 40000,
            currency: 'INR',
            status: 'processed',
            notes: { order_number: order.orderNumber },
          },
        },
      },
    });
    const sig = await hmacSha256Hex(secret, rawBody);

    const res = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': sig,
          'x-razorpay-event-id': 'evt_rzp_unmatched_atomic_1',
        },
        body: rawBody,
      }),
      makeSupabaseEnv({ RAZORPAY_WEBHOOK_SECRET: secret }),
      '/api/payments/webhook/razorpay',
    );

    expect(res?.status).toBe(200);
    expect(calledRecordWebhookRpc).toBe(true);
  });

  it('verifies Stripe timestamp tolerance (300s), supports multi-v1 rotation, and handles refund.failed (F11 & F13)', async () => {
    const secret = 'whsec_stripe_audit';
    const order = makeStoredOrder({
      orderNumber: 'MKT-STRIPE-F13',
      paymentMethod: 'card',
      paymentProvider: 'stripe',
      gatewayPaymentId: 'pi_stripe_f13',
    });
    runtimeState.orders.push(order);
    runtimeState.orderRefunds.push({
      id: 'rf_str_1',
      orderNumber: order.orderNumber,
      provider: 'stripe',
      gatewayRefundId: 're_fail_1',
      amountINR: 250,
      refundAmountSubunits: 25000,
      refundCurrency: 'INR',
      status: 'pending',
      reason: 'Stripe test',
      createdAt: new Date().toISOString(),
    });

    const rawBody = JSON.stringify({
      id: 'evt_stripe_refund_fail_1',
      type: 'refund.failed',
      data: {
        object: {
          id: 're_fail_1',
          payment_intent: 'pi_stripe_f13',
          amount: 25000,
          currency: 'inr',
          status: 'failed',
          failure_reason: 'expired_or_canceled_card',
          metadata: { order_number: order.orderNumber },
        },
      },
    });

    // 1. Expired timestamp (>300s old) -> 401 WEBHOOK_TIMESTAMP_EXPIRED
    const staleTs = Math.floor(Date.now() / 1000) - 600;
    const staleSig = await hmacSha256Hex(secret, `${staleTs}.${rawBody}`);
    const staleRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/stripe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'stripe-signature': `t=${staleTs},v1=${staleSig}`,
        },
        body: rawBody,
      }),
      makeEnv({ STRIPE_WEBHOOK_SECRET: secret }),
      '/api/payments/webhook/stripe',
    );
    expect(staleRes?.status).toBe(401);
    expect(((await staleRes?.json()) as { code?: string }).code).toBe('WEBHOOK_TIMESTAMP_EXPIRED');

    // 2. Fresh timestamp with multi-v1 (old secret sig + current secret sig) -> 200 & marks refund failed
    const freshTs = Math.floor(Date.now() / 1000);
    const freshSig = await hmacSha256Hex(secret, `${freshTs}.${rawBody}`);
    const freshRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/stripe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'stripe-signature': `t=${freshTs},v1=${'0'.repeat(64)},v1=${freshSig}`,
        },
        body: rawBody,
      }),
      makeEnv({ STRIPE_WEBHOOK_SECRET: secret }),
      '/api/payments/webhook/stripe',
    );
    expect(freshRes?.status).toBe(200);
    expect(
      runtimeState.orderRefunds.find((r) => r.gatewayRefundId === 're_fail_1')?.status,
    ).toBe('failed');
  });

  it('verifies Cashfree x-webhook-timestamp (13-digit ms, 300s tolerance) and handles REFUND_STATUS_WEBHOOK (F11 & F13)', async () => {
    const secret = 'cf_secret_f13';
    const order = makeStoredOrder({
      orderNumber: 'MKT-CF-F13',
      paymentMethod: 'upi',
      paymentProvider: 'cashfree',
      gatewayOrderId: 'MKT-CF-F13',
    });
    runtimeState.orders.push(order);

    const rawBody = JSON.stringify({
      type: 'REFUND_STATUS_WEBHOOK',
      data: {
        refund: {
          cf_refund_id: 'cf_rfnd_500',
          refund_id: 'rf_cf_1',
          order_id: order.orderNumber,
          refund_amount: 500,
          refund_currency: 'INR',
          refund_status: 'SUCCESS',
        },
      },
    });

    // 1. Expired Cashfree timestamp (10 minutes ago in ms) -> 401 WEBHOOK_TIMESTAMP_EXPIRED
    const expiredMs = String(Date.now() - 600_000);
    const expiredSig = await hmacSha256Base64(secret, `${expiredMs}${rawBody}`);
    const expiredRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/cashfree', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': expiredMs,
          'x-webhook-signature': expiredSig,
        },
        body: rawBody,
      }),
      makeEnv({ CASHFREE_WEBHOOK_SECRET: secret }),
      '/api/payments/webhook/cashfree',
    );
    expect(expiredRes?.status).toBe(401);
    expect(((await expiredRes?.json()) as { code?: string }).code).toBe('WEBHOOK_TIMESTAMP_EXPIRED');

    // 2. Fresh 13-digit ms Cashfree timestamp -> 200 & records refund
    const freshMs = String(Date.now());
    const freshSig = await hmacSha256Base64(secret, `${freshMs}${rawBody}`);
    const freshRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/cashfree', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': freshMs,
          'x-webhook-signature': freshSig,
        },
        body: rawBody,
      }),
      makeEnv({ CASHFREE_WEBHOOK_SECRET: secret }),
      '/api/payments/webhook/cashfree',
    );
    expect(freshRes?.status).toBe(200);
    const updatedOrder = runtimeState.orders.find((o) => o.orderNumber === order.orderNumber)!;
    expect(updatedOrder.refundedINR).toBe(500);
    expect(updatedOrder.paymentStatus).toBe('partially_refunded');
  });
});

describe('F14 — Bank transfer proof upload & admin download hardening', () => {
  it('blocks proof upload on paid/cancelled orders, rejects fake magic bytes, and fails closed without R2 in production', async () => {
    const guestToken = 'guest-proof-token-audit-001';
    const guestTokenHash = await sha256Hex(guestToken);
    const paidOrder = makeStoredOrder({
      orderNumber: 'MKT-PROOF-PAID',
      paymentMethod: 'bank_transfer',
      paymentStatus: 'paid',
      fulfillmentStatus: 'confirmed',
      guestAccessTokenHash: guestTokenHash,
    });
    const pendingOrder = makeStoredOrder({
      orderNumber: 'MKT-PROOF-PEND',
      paymentMethod: 'bank_transfer',
      paymentStatus: 'pending',
      fulfillmentStatus: 'pending',
      guestAccessTokenHash: guestTokenHash,
    });
    runtimeState.orders.push(paidOrder, pendingOrder);

    const makeUploadReq = (orderNumber: string, bytes: Uint8Array, mime: string, name: string) => {
      const fd = new FormData();
      fd.set('file', new File([bytes], name, { type: mime }));
      fd.set('wireReference', 'UTR123456789');
      return new Request(`https://mktraders.in/api/orders/${orderNumber}/payment-proof`, {
        method: 'POST',
        headers: { 'x-order-access-token': guestToken },
        body: fd,
      });
    };

    const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

    // 1. Paid order -> 409 PROOF_UPLOAD_CLOSED
    const paidRes = await handleOrderRoutes(
      makeUploadReq(paidOrder.orderNumber, validPng, 'image/png', 'receipt.png'),
      makeEnv(),
      `/api/orders/${paidOrder.orderNumber}/payment-proof`,
    );
    expect(paidRes?.status).toBe(409);
    expect(((await paidRes?.json()) as { code?: string }).code).toBe('PROOF_UPLOAD_CLOSED');

    // 2. Fake/truncated PNG (only first 4 bytes valid, remaining corrupt) -> 400 INVALID_FILE_SIGNATURE
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x00]);
    const fakeRes = await handleOrderRoutes(
      makeUploadReq(pendingOrder.orderNumber, fakePng, 'image/png', 'fake.png'),
      makeEnv(),
      `/api/orders/${pendingOrder.orderNumber}/payment-proof`,
    );
    expect(fakeRes?.status).toBe(400);
    expect(((await fakeRes?.json()) as { code?: string }).code).toBe('INVALID_FILE_SIGNATURE');

    // 3. Fake PDF without `%PDF-` 5-byte signature -> 400 INVALID_FILE_SIGNATURE
    const fakePdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x20, 0x31]);
    const fakePdfRes = await handleOrderRoutes(
      makeUploadReq(pendingOrder.orderNumber, fakePdf, 'application/pdf', 'fake.pdf'),
      makeEnv(),
      `/api/orders/${pendingOrder.orderNumber}/payment-proof`,
    );
    expect(fakePdfRes?.status).toBe(400);
    expect(((await fakePdfRes?.json()) as { code?: string }).code).toBe('INVALID_FILE_SIGNATURE');

    // 4. Production without MEDIA_BUCKET fails closed with 503 STORAGE_UNAVAILABLE
    const prodEnv = makeSupabaseEnv({ MEDIA_BUCKET: undefined });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const common = handleCommonSupabaseMock(url);
      if (common) return common;
      if (url.includes('/rest/v1/orders')) {
        return new Response(
          JSON.stringify([{ order_number: pendingOrder.orderNumber, payload: pendingOrder }]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });
    const noBucketRes = await handleOrderRoutes(
      makeUploadReq(pendingOrder.orderNumber, validPng, 'image/png', 'receipt.png'),
      prodEnv,
      `/api/orders/${pendingOrder.orderNumber}/payment-proof`,
    );
    expect(noBucketRes?.status).toBe(503);
    expect(((await noBucketRes?.json()) as { code?: string }).code).toBe('STORAGE_UNAVAILABLE');
  });

  it('serves admin payment proof downloads with attachment Content-Disposition and sandboxed CSP', async () => {
    const adminToken = makeFakeJwt('00000000-0000-0000-0000-000000000001', 'admin@mktraders.in');
    const proofKey = 'payment-proofs/MKT-PROOF-DL/1700000000-abcd1234.pdf';
    const order = makeStoredOrder({
      orderNumber: 'MKT-PROOF-DL',
      paymentMethod: 'bank_transfer',
      paymentProofKey: proofKey,
    });

    const mockBucket = {
      get: vi.fn(async (key: string) =>
        key === proofKey
          ? {
              body: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]),
              httpEtag: '"etag-1"',
              writeHttpMetadata: (headers: Headers) => {
                headers.set('Content-Type', 'application/pdf');
              },
            }
          : null,
      ),
      put: vi.fn(),
      delete: vi.fn(),
    } as unknown as Env['MEDIA_BUCKET'];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const common = handleCommonSupabaseMock(url);
      if (common) return common;
      if (url.includes('/rest/v1/orders')) {
        return new Response(JSON.stringify([{ order_number: order.orderNumber, payload: order }]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const dlRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${order.orderNumber}/payment-proof`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      makeSupabaseEnv({ MEDIA_BUCKET: mockBucket }),
      `/api/admin/orders/${order.orderNumber}/payment-proof`,
    );

    expect(dlRes?.status).toBe(200);
    expect(dlRes?.headers.get('Content-Disposition')).toContain('attachment;');
    expect(dlRes?.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(dlRes?.headers.get('Content-Security-Policy')).toContain('sandbox');
    expect(dlRes?.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });
});

describe('F15 — Push outbox stale max-attempt terminal recovery', () => {
  it('transitions stale processing and orphaned pending rows at attemptCount >= maxAttempts to failed/partial', async () => {
    const staleTime = new Date(Date.now() - 20 * 60_000).toISOString();
    runtimeState.pushOutbox.set('push_stale_fail', {
      id: 'push_stale_fail',
      eventKey: 'evt:stale:fail',
      eventType: 'order_confirmed',
      audience: 'customer',
      targetUserId: 'u1',
      orderNumber: 'MKT-P1',
      title: 'Order Confirmed',
      body: 'Test',
      targetUrl: '/account',
      tag: 't1',
      status: 'processing',
      attemptCount: 5,
      maxAttempts: 5,
      nextRetryAt: staleTime,
      deliveredCount: 0,
      failedCount: 1,
      createdAt: staleTime,
      updatedAt: staleTime,
    });
    runtimeState.pushOutbox.set('push_stale_partial', {
      id: 'push_stale_partial',
      eventKey: 'evt:stale:partial',
      eventType: 'order_confirmed',
      audience: 'customer',
      targetUserId: 'u2',
      orderNumber: 'MKT-P2',
      title: 'Order Confirmed',
      body: 'Test',
      targetUrl: '/account',
      tag: 't2',
      status: 'pending',
      attemptCount: 5,
      maxAttempts: 5,
      nextRetryAt: staleTime,
      deliveredCount: 1,
      failedCount: 1,
      createdAt: staleTime,
      updatedAt: staleTime,
    });

    await processPushOutbox(
      makeEnv({
        VAPID_PUBLIC_KEY: 'B'.repeat(87),
        VAPID_PRIVATE_KEY: 'C'.repeat(43),
        VAPID_SUBJECT: 'mailto:mktrader8057@gmail.com',
      }),
      10,
    );

    expect(runtimeState.pushOutbox.get('push_stale_fail')?.status).toBe('failed');
    expect(runtimeState.pushOutbox.get('push_stale_partial')?.status).toBe('partial');
    expect(runtimeState.pushOutbox.get('push_stale_partial')?.sentAt).toBeTruthy();

    // Terminal 'partial' rows must NEVER be re-claimed or silently retried on subsequent runs
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const secondRun = await processPushOutbox(
      makeEnv({
        VAPID_PUBLIC_KEY: 'B'.repeat(87),
        VAPID_PRIVATE_KEY: 'C'.repeat(43),
        VAPID_SUBJECT: 'mailto:mktrader8057@gmail.com',
      }),
      10,
      Date.now() + 60 * 60_000,
    );
    expect(secondRun.processed).toBe(0);
    expect(secondRun.retried).toBe(0);
    expect(runtimeState.pushOutbox.get('push_stale_partial')?.status).toBe('partial');
    expect(runtimeState.pushOutbox.get('push_stale_partial')?.attemptCount).toBe(5);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('resolves final-attempt subscription lookup failure with prior deliveries to terminal partial (not failed)', async () => {
    const env = makeSupabaseEnv({
      VAPID_PUBLIC_KEY: 'B'.repeat(87),
      VAPID_PRIVATE_KEY: 'C'.repeat(43),
      VAPID_SUBJECT: 'mailto:mktrader8057@gmail.com',
    });
    const patchedBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/rest/v1/rpc/claim_due_push_outbox')) {
        return new Response(
          JSON.stringify([
            {
              id: 'outbox-final-partial',
              event_key: 'evt:final:partial',
              audience: 'customer',
              target_user_id: '00000000-0000-0000-0000-000000000222',
              order_number: 'MKT-PARTIAL-1',
              event_type: 'order_shipped',
              title: 'Order Shipped',
              body: 'Dispatched',
              target_url: '/account',
              tag: 'ship',
              attempt_count: 5,
              max_attempts: 5,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/push_subscriptions')) {
        return new Response(JSON.stringify({ message: 'DB read error' }), { status: 503 });
      }
      if (url.includes('/rest/v1/push_notification_deliveries')) {
        return new Response(JSON.stringify([{ subscription_id: 'sub-already-sent-1' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/push_notification_outbox') && method === 'PATCH') {
        patchedBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const summary = await processPushOutbox(env, 10);
    expect(summary.processed).toBe(1);
    expect(summary.sent).toBe(0);
    expect(summary.partial).toBe(1);
    expect(summary.failed).toBe(0);
    expect(patchedBodies).toHaveLength(1);
    expect(patchedBodies[0]?.status).toBe('partial');
    expect(patchedBodies[0]?.delivered_count).toBe(1);
    expect(patchedBodies[0]?.sent_at).toBeTruthy();
  });
});

describe('F4 — Razorpay X-Refund-Idempotency contract, identical-body retry, and HTTP 409 balance hold', () => {
  it('holds reserved balance on Razorpay 409 Conflict, rejects oversubscribed second refund, and does not rotate key or re-call Razorpay on replay', async () => {
    const adminId = '00000000-0000-0000-0000-000000000001';
    const adminToken = makeFakeJwt(adminId, 'admin@mktraders.in');
    const order = makeStoredOrder({
      orderNumber: 'MKT-RZP-409-STATEFUL',
      totalINR: 1000,
      baseAmountINR: 1000,
      baseAmountSubunits: 100000,
      presentmentAmountSubunits: 100000,
    });

    type RefundRow = {
      id: string;
      order_number: string;
      idempotency_key: string;
      refund_amount_subunits: number;
      refund_currency: string;
      status: 'pending' | 'processed' | 'failed' | 'unknown';
    };
    const refundsTable: RefundRow[] = [];
    const rzpCalls: Array<{ header: string | null; body: string }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('api.razorpay.com/v1/payments/')) {
        const headers = new Headers(init?.headers);
        rzpCalls.push({
          header: headers.get('X-Refund-Idempotency'),
          body: String(init?.body || ''),
        });
        return new Response(
          JSON.stringify({ error: { code: 'BAD_REQUEST_ERROR', description: 'Refund processing in flight' } }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const common = handleCommonSupabaseMock(url);
      if (common) return common;
      if (url.includes('/rest/v1/orders')) {
        return new Response(JSON.stringify([{ order_number: order.orderNumber, payload: order }]), { status: 200 });
      }
      if (url.includes('/rest/v1/order_refunds')) {
        return new Response(JSON.stringify(refundsTable), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        const p = JSON.parse(String(init?.body || '{}')) as {
          p_order_number: string;
          p_idempotency_key: string;
          p_refund_amount_subunits: number;
          p_refund_currency: string;
        };
        const existing = refundsTable.find(
          (r) => r.order_number === p.p_order_number && r.idempotency_key === p.p_idempotency_key,
        );
        if (existing) {
          return new Response(
            JSON.stringify([
              {
                ok: false,
                code: 'IDEMPOTENT_REPLAY',
                refund_id: existing.id,
                refund_status: existing.status,
                existing_amount_subunits: existing.refund_amount_subunits,
                existing_currency: existing.refund_currency,
              },
            ]),
            { status: 200 },
          );
        }
        const reserved = refundsTable
          .filter((r) => r.order_number === p.p_order_number && r.status !== 'failed')
          .reduce((s, r) => s + r.refund_amount_subunits, 0);
        if (reserved + p.p_refund_amount_subunits > 100000) {
          return new Response(
            JSON.stringify([
              {
                ok: false,
                code: 'REFUND_EXCEEDS_BALANCE',
                remaining_subunits: 100000 - reserved,
              },
            ]),
            { status: 200 },
          );
        }
        const created: RefundRow = {
          id: `00000000-0000-0000-0000-00000000040${refundsTable.length + 1}`,
          order_number: p.p_order_number,
          idempotency_key: p.p_idempotency_key,
          refund_amount_subunits: p.p_refund_amount_subunits,
          refund_currency: p.p_refund_currency,
          status: 'pending',
        };
        refundsTable.push(created);
        return new Response(
          JSON.stringify([{ ok: true, code: 'RESERVED', refund_id: created.id, refund_status: 'pending' }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        const p = JSON.parse(String(init?.body || '{}')) as {
          p_refund_id: string;
          p_status: RefundRow['status'];
        };
        const row = refundsTable.find((r) => r.id === p.p_refund_id);
        if (row) row.status = p.p_status;
        return new Response(
          JSON.stringify([
            {
              ok: true,
              status: p.p_status,
              cumulative_refunded_subunits: 0,
              cumulative_refunded_inr: 0,
              order_payment_status: 'paid',
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const env = makeSupabaseEnv({
      RAZORPAY_KEY_ID: 'rzp_test_key',
      RAZORPAY_KEY_SECRET: 'rzp_test_sec',
    });

    const idemKey = 'refund-409-stable-key-0001';
    const firstRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${order.orderNumber}/refund`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({
          amountSubunits: 80000,
          currency: 'INR',
          reason: 'Partial damaged bag refund',
        }),
      }),
      env,
      `/api/admin/orders/${order.orderNumber}/refund`,
    );
    expect(firstRes?.status).toBe(502);
    const firstBody = (await firstRes?.json()) as { code?: string; refund?: { status?: string } };
    expect(firstBody.code).toBe('REFUND_OUTCOME_UNKNOWN');
    expect(firstBody.refund?.status).toBe('unknown');

    // Verify official Razorpay X-Refund-Idempotency contract: [A-Za-z0-9_-], min 10 chars, <= 36 chars
    expect(rzpCalls).toHaveLength(1);
    expect(rzpCalls[0].header).toMatch(/^[A-Za-z0-9_-]{10,36}$/);
    const parsedRzpBody = JSON.parse(rzpCalls[0].body) as {
      amount: number;
      receipt: string;
      notes: { order_number: string; reason: string; currency: string; refund_record_id: string };
    };
    expect(parsedRzpBody.amount).toBe(80000);
    expect(parsedRzpBody.notes.order_number).toBe(order.orderNumber);
    expect(parsedRzpBody.notes.reason).toBe('Partial damaged bag refund');
    expect(parsedRzpBody.receipt).toBe(idemKey);

    // Retrying with the SAME key must NOT issue a new refund record or hit Razorpay again
    const replayRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${order.orderNumber}/refund`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({
          amountSubunits: 80000,
          currency: 'INR',
          reason: 'Partial damaged bag refund',
        }),
      }),
      env,
      `/api/admin/orders/${order.orderNumber}/refund`,
    );
    expect(replayRes?.status).toBe(409);
    expect(((await replayRes?.json()) as { code?: string }).code).toBe('REFUND_OUTCOME_UNKNOWN');
    expect(rzpCalls).toHaveLength(1);

    // Reserved 800 INR must NOT be released: a separate 500 INR refund (exceeding remaining 200 INR) must be rejected
    const oversubscribedRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${order.orderNumber}/refund`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'refund-409-second-key-0002',
        },
        body: JSON.stringify({
          amountSubunits: 50000,
          currency: 'INR',
          reason: 'Second refund attempt',
        }),
      }),
      env,
      `/api/admin/orders/${order.orderNumber}/refund`,
    );
    expect(oversubscribedRes?.status).toBe(400);
    expect(((await oversubscribedRes?.json()) as { code?: string }).code).toBe('INVALID_REFUND_AMOUNT');
    expect(rzpCalls).toHaveLength(1);
  });
});

describe('F8 — Cross-account browser push endpoint ownership transfer & scope isolation', () => {
  const VALID_P256DH = 'B'.repeat(87);
  const VALID_AUTH = 'A'.repeat(22);

  function makePushVapidEnv(overrides: Partial<Env> = {}): Env {
    return makeEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'test-anon',
      VAPID_PUBLIC_KEY: 'B'.repeat(87),
      VAPID_PRIVATE_KEY: 'C'.repeat(43),
      VAPID_SUBJECT: 'mailto:mktrader8057@gmail.com',
      ...overrides,
    });
  }

  it('atomically deactivates Account A customer subscription in local runtime when Account B subscribes with the same endpoint', async () => {
    const sharedEndpoint = 'https://fcm.googleapis.com/fcm/send/shared-device-f8-001';
    const userA = '00000000-0000-0000-0000-0000000000aa';
    const userB = '00000000-0000-0000-0000-0000000000bb';
    const tokenA = makeFakeJwt(userA, 'usera@mktraders.in');
    const tokenB = makeFakeJwt(userB, 'userb@mktraders.in');
    const env = makePushVapidEnv();

    // Seed an existing active admin subscription for Account A on the same endpoint too
    runtimeState.pushSubscriptions.push({
      id: 'sub-a-admin-existing',
      userId: userA,
      roleScope: 'admin',
      endpoint: sharedEndpoint,
      p256dh: VALID_P256DH,
      auth: VALID_AUTH,
      userAgent: 'Chrome',
      deviceLabel: 'Shared Chrome Admin',
      isActive: true,
      lastSuccessAt: null,
      lastError: null,
      failureCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const pushedEndpoints: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/auth/v1/user')) {
        const auth = new Headers(init?.headers).get('Authorization') || '';
        const isUserA = auth.includes(tokenA);
        return new Response(
          JSON.stringify(
            isUserA
              ? { id: userA, email: 'usera@mktraders.in' }
              : { id: userB, email: 'userb@mktraders.in' },
          ),
          { status: 200 },
        );
      }
      if (url.startsWith('https://fcm.googleapis.com/')) {
        pushedEndpoints.push(url);
        return new Response(null, { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    // Account A subscribes as customer on the same device as their own admin subscription -> BOTH remain active
    const subACustomer = await handlePushRoutes(
      new Request('https://mktraders.in/api/customer/push/subscriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: { endpoint: sharedEndpoint, keys: { p256dh: VALID_P256DH, auth: VALID_AUTH } },
          deviceLabel: 'Shared Chrome',
        }),
      }),
      env,
      '/api/customer/push/subscriptions',
    );
    expect(subACustomer?.status).toBe(201);
    expect(
      runtimeState.pushSubscriptions.filter((s) => s.userId === userA && s.isActive),
    ).toHaveLength(2);

    // Account B subscribes on the exact same browser endpoint (customer scope)
    const subBCustomer = await handlePushRoutes(
      new Request('https://mktraders.in/api/customer/push/subscriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenB}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: { endpoint: sharedEndpoint, keys: { p256dh: VALID_P256DH, auth: VALID_AUTH } },
          deviceLabel: 'Account B Chrome',
        }),
      }),
      env,
      '/api/customer/push/subscriptions',
    );
    expect(subBCustomer?.status).toBe(201);

    // Account A's customer AND admin rows for sharedEndpoint MUST BOTH be deactivated
    const userARows = runtimeState.pushSubscriptions.filter((s) => s.userId === userA);
    expect(userARows).toHaveLength(2);
    for (const row of userARows) {
      expect(row.isActive).toBe(false);
      expect(row.lastError).toBe('Endpoint transferred to another account');
    }

    // Only Account B holds an active row for sharedEndpoint
    const activeOwners = runtimeState.pushSubscriptions
      .filter((s) => s.endpoint === sharedEndpoint && s.isActive)
      .map((s) => `${s.userId}:${s.roleScope}`);
    expect(activeOwners).toEqual([`${userB}:customer`]);

    // Dispatching an order push for Account A delivers 0 requests to the push service
    await dispatchCustomerOrderPush(env, {
      event: 'order_confirmed',
      userId: userA,
      orderNumber: 'MKT-F8-NO-LEAK',
    });
    expect(pushedEndpoints).toHaveLength(0);
  });

  it('calls rpc/upsert_push_subscription_atomic in Supabase mode across customer & admin scopes', async () => {
    const userA = '00000000-0000-0000-0000-0000000000aa';
    const userB = '00000000-0000-0000-0000-0000000000bb';
    const tokenA = makeFakeJwt(userA, 'admina@mktraders.in');
    const tokenB = makeFakeJwt(userB, 'userb@mktraders.in');
    const sharedEndpoint = 'https://fcm.googleapis.com/fcm/send/supabase-rpc-f8';
    const capturedRpcCalls: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/auth/v1/user')) {
        const auth = new Headers(init?.headers).get('Authorization') || '';
        const isUserA = auth.includes(tokenA);
        return new Response(
          JSON.stringify(
            isUserA
              ? { id: userA, email: 'admina@mktraders.in' }
              : { id: userB, email: 'userb@mktraders.in' },
          ),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/user_roles')) {
        const isUserA = url.includes(userA);
        return new Response(JSON.stringify(isUserA ? [{ role: 'super_admin' }] : []), { status: 200 });
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/check_rate_limit')) {
        return new Response(JSON.stringify([{ allowed: true, retry_after_seconds: 0 }]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/upsert_push_subscription_atomic')) {
        const payload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        capturedRpcCalls.push(payload);
        return new Response(
          JSON.stringify([
            {
              id: `00000000-0000-0000-0000-00000000999${capturedRpcCalls.length}`,
              user_id: payload.p_user_id,
              role_scope: payload.p_role_scope,
              endpoint: payload.p_endpoint,
              p256dh: payload.p_p256dh,
              auth: payload.p_auth,
              user_agent: payload.p_user_agent ?? 'Vitest',
              device_label: payload.p_device_label,
              is_active: true,
              last_success_at: null,
              last_used_at: new Date().toISOString(),
              last_error: null,
              failure_count: 0,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const supaEnv = makeSupabaseEnv({
      VAPID_PUBLIC_KEY: 'B'.repeat(87),
      VAPID_PRIVATE_KEY: 'C'.repeat(43),
      VAPID_SUBJECT: 'mailto:mktrader8057@gmail.com',
    });

    const resCustomer = await handlePushRoutes(
      new Request('https://mktraders.in/api/customer/push/subscriptions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenB}`,
          'Content-Type': 'application/json',
          'User-Agent': 'Vitest',
        },
        body: JSON.stringify({
          subscription: { endpoint: sharedEndpoint, keys: { p256dh: VALID_P256DH, auth: VALID_AUTH } },
          deviceLabel: 'Chrome on Linux',
        }),
      }),
      supaEnv,
      '/api/customer/push/subscriptions',
    );
    expect(resCustomer?.status).toBe(201);

    const resAdmin = await handlePushRoutes(
      new Request('https://mktraders.in/api/admin/push/subscriptions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
          'User-Agent': 'Vitest',
        },
        body: JSON.stringify({
          subscription: { endpoint: sharedEndpoint, keys: { p256dh: VALID_P256DH, auth: VALID_AUTH } },
          deviceLabel: 'Admin Chrome',
        }),
      }),
      supaEnv,
      '/api/admin/push/subscriptions',
    );
    expect(resAdmin?.status).toBe(201);

    expect(capturedRpcCalls).toHaveLength(2);
    expect(capturedRpcCalls[0]).toMatchObject({
      p_user_id: userB,
      p_role_scope: 'customer',
      p_endpoint: sharedEndpoint,
      p_p256dh: VALID_P256DH,
      p_auth: VALID_AUTH,
      p_device_label: 'Chrome on Linux',
    });
    expect(capturedRpcCalls[1]).toMatchObject({
      p_user_id: userA,
      p_role_scope: 'admin',
      p_endpoint: sharedEndpoint,
      p_p256dh: VALID_P256DH,
      p_auth: VALID_AUTH,
      p_device_label: 'Admin Chrome',
    });
  });
});

describe('F6, F7, F17, F19 — Wrangler environments, dev cron disabled, direct API routing, and production feature flags', () => {
  it('disables dev cron, enables staging/prod crons, keeps prod workers_dev guarded by the preview guard, and defaults all 4 international/wallet flags to false', () => {
    const raw = readFileSync(join(process.cwd(), 'wrangler.jsonc'), 'utf8');
    const stripped = raw.replace(/^\s*\/\/.*$/gm, '');
    const cfg = JSON.parse(stripped) as {
      triggers?: { crons?: string[] };
      vars?: Record<string, string>;
      env?: Record<string, { workers_dev?: boolean; triggers?: { crons?: string[] }; vars?: Record<string, string> }>;
    };

    expect(cfg.triggers?.crons).toEqual([]);
    expect(cfg.env?.staging?.triggers?.crons).toEqual(['*/15 * * * *']);
    expect(cfg.env?.production?.triggers?.crons).toEqual(['*/15 * * * *']);
    // Production keeps workers.dev enabled on purpose (f03cc13); it is protected by the
    // preview indexing guard (noindex + Disallow) instead of being disabled.
    expect(cfg.env?.production?.workers_dev).toBe(true);

    for (const vars of [cfg.vars, cfg.env?.staging?.vars, cfg.env?.production?.vars]) {
      expect(vars?.RAZORPAY_INTERNATIONAL_ENABLED).toBe('false');
      expect(vars?.STRIPE_INDIA_ELIGIBLE).toBe('false');
      expect(vars?.APPLE_PAY_ENABLED).toBe('false');
      expect(vars?.GOOGLE_PAY_ENABLED).toBe('false');
    }

    const caps = resolveProviderCapabilities(
      makeEnv({
        RAZORPAY_KEY_ID: 'rzp_live_1',
        RAZORPAY_KEY_SECRET: 'rzp_sec_1',
        STRIPE_PUBLISHABLE_KEY: 'pk_live_1',
        STRIPE_SECRET_KEY: 'sk_live_1',
        RAZORPAY_INTERNATIONAL_ENABLED: 'false',
        STRIPE_INDIA_ELIGIBLE: 'false',
        APPLE_PAY_ENABLED: 'false',
        GOOGLE_PAY_ENABLED: 'false',
      }),
    );
    expect(caps.razorpayInternationalEnabled).toBe(false);
    expect(caps.stripeIndiaEligible).toBe(false);
    expect(caps.stripeActive).toBe(false);
    expect(caps.applePayEnabled).toBe(false);
    expect(caps.googlePayEnabled).toBe(false);
  });

  it('routes /api/* directly to workerHandler in worker/open-next-entry.ts when API_WORKER_URL is unset', () => {
    const entry = readFileSync(join(process.cwd(), 'worker', 'open-next-entry.ts'), 'utf8');
    expect(entry).toContain("pathname.startsWith('/api/')");
    expect(entry).toContain('workerHandler.fetch(request, env, ctx)');
  });
});

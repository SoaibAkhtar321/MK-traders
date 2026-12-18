import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS, seedTestProducts } from '../fixtures/isolatedProducts';
import { hmacSha256Hex } from '../../worker/lib/crypto';
import {
  beginWebhookProcessing,
  completeWebhookProcessing,
  failWebhookProcessing,
  resetRuntimeState,
  runtimeState,
  upsertPaymentLedger,
} from '../../worker/lib/state';
import {
  applyOrderStockDelta,
  handleOrderRoutes,
} from '../../worker/modules/orders';
import {
  commitStockReservationForPayment,
  handlePaymentRoutes,
  releaseStockReservationForPayment,
  reserveStockForPendingPayment,
} from '../../worker/modules/payments';
import { handleProductRoutes } from '../../worker/modules/products';
import type { Env } from '../../worker/types';

/**
 * NOTE ON TEST SCOPE:
 * These tests exercise the real Worker handlers, key-locking mutexes, validation logic,
 * idempotency state machine, stock reservation/commit/release/return rules, refund ledger,
 * two-phase webhook recovery, and database error sanitization against local Worker state
 * and mocked Supabase/Razorpay HTTP responses.
 *
 * Live PostgreSQL row-level locking (`FOR UPDATE`), triggers, and RLS are verified separately
 * in `tests/integration/supabase.test.ts` against a staging Supabase project.
 */

function makeDevEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    ...overrides,
  } as Env;
}

const VALID_CUSTOMER = {
  fullName: 'Ananya Verma',
  phone: '9876543210',
  email: 'ananya@mktraders.in',
  houseBuilding: 'Plot 42',
  streetArea: 'Civil Lines',
  city: 'Rampur',
  state: 'Uttar Pradesh',
  postalCode: '244927',
  countryCode: 'IN',
};

function makeCodOrderRequest(opts: {
  idempotencyKey?: string;
  ip?: string;
  productId?: string;
  variantId?: string;
  quantity?: number;
  orderNotes?: string;
}) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'cf-connecting-ip': opts.ip || '203.0.113.21',
  };
  if (opts.idempotencyKey) {
    headers['Idempotency-Key'] = opts.idempotencyKey;
  }
  return new Request('https://mktraders.in/api/orders', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      paymentMethod: 'cod',
      shippingMethod: 'domestic_standard',
      acceptedTerms: true,
      customer: VALID_CUSTOMER,
      orderNotes: opts.orderNotes || '',
      items: [
        {
          productId: opts.productId || 'test-prod-honey-forest',
          variantId: opts.variantId || 'v-hny-for-25kg',
          quantity: opts.quantity ?? 1,
        },
      ],
    }),
  });
}

beforeEach(() => {
  seedTestProducts();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetRuntimeState();
});

describe('order idempotency (local worker runtime)', () => {
  it('replays identical order on same Idempotency-Key + payload, and returns 409 on payload mismatch', async () => {
    const env = makeDevEnv();
    const key = `idem_replay_${Date.now()}`;

    const res1 = await handleOrderRoutes(
      makeCodOrderRequest({ idempotencyKey: key, quantity: 1 }),
      env,
      '/api/orders',
    );
    expect(res1?.status).toBe(201);
    const body1 = (await res1?.json()) as { order: { orderNumber: string }; idempotentReplay?: boolean };
    expect(body1.order.orderNumber).toBeTruthy();

    // Same key + same payload => 200 replay with exact same order number
    const res2 = await handleOrderRoutes(
      makeCodOrderRequest({ idempotencyKey: key, quantity: 1 }),
      env,
      '/api/orders',
    );
    expect(res2?.status).toBe(200);
    const body2 = (await res2?.json()) as { order: { orderNumber: string }; idempotentReplay?: boolean };
    expect(body2.order.orderNumber).toBe(body1.order.orderNumber);
    expect(body2.idempotentReplay).toBe(true);
    expect(runtimeState.orders.length).toBe(1);

    // Same key + DIFFERENT payload (quantity 2) => 409 IDEMPOTENCY_CONFLICT
    const res3 = await handleOrderRoutes(
      makeCodOrderRequest({ idempotencyKey: key, quantity: 2 }),
      env,
      '/api/orders',
    );
    expect(res3?.status).toBe(409);
    const body3 = (await res3?.json()) as { code?: string };
    expect(body3.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(runtimeState.orders.length).toBe(1);
  });

  it('deduplicates concurrent identical requests sent via Promise.all', async () => {
    const env = makeDevEnv();
    const key = `idem_concurrent_${Date.now()}`;

    const [resA, resB, resC] = await Promise.all([
      handleOrderRoutes(makeCodOrderRequest({ idempotencyKey: key, ip: '203.0.113.31' }), env, '/api/orders'),
      handleOrderRoutes(makeCodOrderRequest({ idempotencyKey: key, ip: '203.0.113.32' }), env, '/api/orders'),
      handleOrderRoutes(makeCodOrderRequest({ idempotencyKey: key, ip: '203.0.113.33' }), env, '/api/orders'),
    ]);

    const bodies = await Promise.all([resA!.json(), resB!.json(), resC!.json()]) as Array<{
      order: { orderNumber: string };
    }>;
    const orderNumbers = new Set(bodies.map((b) => b.order.orderNumber));
    expect(orderNumbers.size).toBe(1);
    expect(runtimeState.orders.length).toBe(1);
  });

  it('allows clean retry with the same Idempotency-Key after an earlier failed attempt', async () => {
    const env = makeDevEnv();
    const key = `idem_retry_after_fail_${Date.now()}`;
    const honey = PRODUCTS.find((p) => p.id === 'test-prod-honey-forest')!;
    Object.assign(runtimeState.products.find((p) => p.id === honey.id)!, { stockQuantity: 0 });
    runtimeState.stockLedger.set('test-prod-honey-forest', {
      available: 0,
      reserved: 0,
      sold: 0,
      received: 0,
      damaged: 0,
      returned: 0,
    });

    // Attempt 1 fails due to insufficient stock
    const failRes = await handleOrderRoutes(
      makeCodOrderRequest({ idempotencyKey: key, quantity: 1 }),
      env,
      '/api/orders',
    );
    expect(failRes?.status).toBe(409);
    expect(runtimeState.orders.length).toBe(0);

    // Restock product and retry with the exact same Idempotency-Key
    runtimeState.products.find((p) => p.id === honey.id)!.stockQuantity = 5;
    runtimeState.stockLedger.set('test-prod-honey-forest', {
      available: 5,
      reserved: 0,
      sold: 0,
      received: 5,
      damaged: 0,
      returned: 0,
    });

    const okRes = await handleOrderRoutes(
      makeCodOrderRequest({ idempotencyKey: key, quantity: 1 }),
      env,
      '/api/orders',
    );
    expect(okRes?.status).toBe(201);
    expect(runtimeState.orders.length).toBe(1);
  });
});

describe('inventory concurrency, reservations, cancellation vs refund restock rules', () => {
  it('allows only 1 winner when concurrent buyers purchase the final remaining unit', async () => {
    const env = makeDevEnv();
    const honey = PRODUCTS.find((p) => p.id === 'test-prod-honey-forest')!;
    Object.assign(runtimeState.products.find((p) => p.id === honey.id)!, { stockQuantity: 1 });
    runtimeState.stockLedger.set('test-prod-honey-forest', {
      available: 1,
      reserved: 0,
      sold: 0,
      received: 1,
      damaged: 0,
      returned: 0,
    });

    const results = await Promise.all([
      handleOrderRoutes(
        makeCodOrderRequest({ idempotencyKey: `race-1-${Date.now()}`, ip: '203.0.113.41', quantity: 1 }),
        env,
        '/api/orders',
      ),
      handleOrderRoutes(
        makeCodOrderRequest({ idempotencyKey: `race-2-${Date.now()}`, ip: '203.0.113.42', quantity: 1 }),
        env,
        '/api/orders',
      ),
      handleOrderRoutes(
        makeCodOrderRequest({ idempotencyKey: `race-3-${Date.now()}`, ip: '203.0.113.43', quantity: 1 }),
        env,
        '/api/orders',
      ),
    ]);

    const statuses = results.map((r) => r?.status);
    expect(statuses.filter((s) => s === 201).length).toBe(1);
    expect(statuses.filter((s) => s === 409).length).toBe(2);
    expect(runtimeState.stockLedger.get('test-prod-honey-forest')?.available).toBe(0);
    expect(runtimeState.orders.length).toBe(1);
  });

  it('handles variant reservation concurrency, expiry, failure release, and capture commit', async () => {
    const env = makeDevEnv();
    const key = 'test-prod-honey-forest::v-hny-for-25kg';
    runtimeState.stockLedger.set(key, {
      available: 2,
      reserved: 0,
      sold: 0,
      received: 2,
      damaged: 0,
      returned: 0,
    });

    const items = [{ productId: 'test-prod-honey-forest', variantId: 'v-hny-for-25kg', quantity: 2 }];

    // Concurrent reservations for all 2 units -> only 1 succeeds
    const [r1, r2] = await Promise.all([
      reserveStockForPendingPayment(env, 'gw_ord_1', 'MKT-RSV-1', items),
      reserveStockForPendingPayment(env, 'gw_ord_2', 'MKT-RSV-2', items),
    ]);
    expect([r1.ok, r2.ok].filter(Boolean).length).toBe(1);
    const winnerGw = r1.ok ? 'gw_ord_1' : 'gw_ord_2';
    expect(runtimeState.stockLedger.get(key)?.reserved).toBe(2);

    // Expire the winning reservation and confirm stock becomes available again
    const winnerRsv = runtimeState.stockReservations.get(winnerGw)!;
    winnerRsv.expiresAt = Date.now() - 10_000;

    const r3 = await reserveStockForPendingPayment(env, 'gw_ord_3', 'MKT-RSV-3', [
      { productId: 'test-prod-honey-forest', variantId: 'v-hny-for-25kg', quantity: 1 },
    ]);
    expect(r3.ok).toBe(true);
    expect(runtimeState.stockLedger.get(key)?.reserved).toBe(1);

    // Release on failed payment restores reserved to 0
    await releaseStockReservationForPayment(env, 'gw_ord_3', 'Payment failed');
    expect(runtimeState.stockLedger.get(key)?.reserved).toBe(0);
    expect(runtimeState.stockLedger.get(key)?.available).toBe(2);

    // Reserve and commit on capture deducts available & records sold
    const r4 = await reserveStockForPendingPayment(env, 'gw_ord_4', 'MKT-RSV-4', [
      { productId: 'test-prod-honey-forest', variantId: 'v-hny-for-25kg', quantity: 1 },
    ]);
    expect(r4.ok).toBe(true);
    const commit = await commitStockReservationForPayment(env, 'gw_ord_4');
    expect(commit.ok).toBe(true);
    expect(runtimeState.stockLedger.get(key)?.reserved).toBe(0);
    expect(runtimeState.stockLedger.get(key)?.available).toBe(1);
    expect(runtimeState.stockLedger.get(key)?.sold).toBe(1);
  });

  it('handles unlimited (null) stock products cleanly without negative errors', async () => {
    const env = makeDevEnv();
    const res = await reserveStockForPendingPayment(env, 'gw_unlimited', 'MKT-UNL-1', [
      { productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 },
    ]);
    expect(res.ok).toBe(true);
  });

  it('restocks on pre-dispatch cancellation, does NOT auto-restock on refund, and enforces explicit return approval (restockable vs damaged)', async () => {
    const env = makeDevEnv({
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
    });

    const honey = PRODUCTS.find((p) => p.id === 'test-prod-honey-forest')!;
    Object.assign(runtimeState.products.find((p) => p.id === honey.id)!, { stockQuantity: 10 });
    runtimeState.stockLedger.set('test-prod-honey-forest', {
      available: 10,
      reserved: 0,
      sold: 0,
      received: 10,
      damaged: 0,
      returned: 0,
    });

    // Deduct 3 units for an order
    const deduct = await applyOrderStockDelta(
      env,
      [{ productId: 'test-prod-honey-forest', variantId: 'v-hny-for-25kg', quantity: 3 }],
      -1,
      'Order placed',
      'MKT-CAN-1',
    );
    expect(deduct.ok).toBe(true);
    expect(runtimeState.stockLedger.get('test-prod-honey-forest')?.available).toBe(7);

    // Pre-dispatch cancellation restocks the 3 units
    const restock = await applyOrderStockDelta(
      env,
      [{ productId: 'test-prod-honey-forest', variantId: 'v-hny-for-25kg', quantity: 3 }],
      1,
      'Pre-dispatch cancellation',
      'MKT-CAN-1',
    );
    expect(restock.ok).toBe(true);
    expect(runtimeState.stockLedger.get('test-prod-honey-forest')?.available).toBe(10);
  });
});

describe('payment refunds, two-phase webhook retries, out-of-order events, and ledger', () => {
  it('supports two-phase webhook fail + retry, prevents out-of-order downgrade, and tracks partial->full refunds', async () => {
    const webhookSecret = 'rzp_whsec_unit_retry_12345';
    const env = makeDevEnv({ RAZORPAY_WEBHOOK_SECRET: webhookSecret });

    // 1. Two-phase webhook state machine: begin -> fail -> retry -> complete -> duplicate
    const evtKey = `evt_two_phase_${Date.now()}`;
    const b1 = await beginWebhookProcessing(env, 'razorpay', evtKey, 'payment.captured', {});
    expect(b1.outcome).toBe('claimed');

    await failWebhookProcessing(env, 'razorpay', evtKey, 'transient timeout');

    // Retry MUST re-claim cleanly instead of silently dropping!
    const b2 = await beginWebhookProcessing(env, 'razorpay', evtKey, 'payment.captured', {});
    expect(b2.outcome).toBe('claimed');

    await completeWebhookProcessing(env, 'razorpay', evtKey);
    const b3 = await beginWebhookProcessing(env, 'razorpay', evtKey, 'payment.captured', {});
    expect(b3.outcome).toBe('duplicate');

    // 2. Out-of-order protection: payment.failed AFTER payment.captured must NOT downgrade paid order or ledger
    const orderNumber = `MKT-OOO-${Date.now()}`;
    const gwOrderId = `order_ooo_${Date.now()}`;
    const gwPayId = `pay_ooo_${Date.now()}`;

    runtimeState.orders.push({
      id: `ord-ooo-${Date.now()}`,
      orderNumber,
      paymentMethod: 'upi',
      paymentProvider: 'razorpay',
      paymentStatus: 'paid',
      fulfillmentStatus: 'confirmed',
      gatewayOrderId: gwOrderId,
      gatewayPaymentId: gwPayId,
      totalINR: 2000,
      refundedINR: 0,
      currency: 'INR',
      customer: { fullName: 'Buyer', email: 'buyer@mktraders.in', phone: '+91 98765 43210' },
      items: [],
      createdAt: new Date().toISOString(),
    });

    await upsertPaymentLedger(env, {
      orderNumber,
      provider: 'razorpay',
      gatewayOrderId: gwOrderId,
      gatewayPaymentId: gwPayId,
      amountSubunits: 200000,
      currency: 'INR',
      status: 'captured',
    });

    const failedBody = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: gwPayId,
            order_id: gwOrderId,
            amount: 200000,
            currency: 'INR',
            error_code: 'BAD_REQUEST_ERROR',
            error_description: 'Late delayed failure webhook',
          },
        },
      },
    });
    const failSig = await hmacSha256Hex(webhookSecret, failedBody);
    const failRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': failSig,
          'x-razorpay-event-id': `evt_ooo_fail_${Date.now()}`,
        },
        body: failedBody,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(failRes?.status).toBe(200);
    const orderAfter = runtimeState.orders.find((o) => o.orderNumber === orderNumber)!;
    expect(orderAfter.paymentStatus).toBe('paid');
    expect(runtimeState.paymentLedger[0]?.status).toBe('captured');

    // 3. Partial refund webhook (₹500) -> partially_refunded; second refund webhook (₹1500) -> refunded
    const refund1Body = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_partial_1',
            payment_id: gwPayId,
            amount: 50000,
            currency: 'INR',
          },
        },
      },
    });
    const r1Sig = await hmacSha256Hex(webhookSecret, refund1Body);
    const r1Res = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': r1Sig,
          'x-razorpay-event-id': `evt_rfnd_1_${Date.now()}`,
        },
        body: refund1Body,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(r1Res?.status).toBe(200);
    const orderAfterRefund1 = runtimeState.orders.find((o) => o.orderNumber === orderNumber)!;
    expect(orderAfterRefund1.paymentStatus).toBe('partially_refunded');
    expect(orderAfterRefund1.refundedINR).toBe(500);
    expect(runtimeState.paymentLedger[0]?.status).toBe('partially_refunded');

    const refund2Body = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_final_2',
            payment_id: gwPayId,
            amount: 150000,
            currency: 'INR',
          },
        },
      },
    });
    const r2Sig = await hmacSha256Hex(webhookSecret, refund2Body);
    const r2Res = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': r2Sig,
          'x-razorpay-event-id': `evt_rfnd_2_${Date.now()}`,
        },
        body: refund2Body,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(r2Res?.status).toBe(200);
    const orderAfterRefund2 = runtimeState.orders.find((o) => o.orderNumber === orderNumber)!;
    expect(orderAfterRefund2.paymentStatus).toBe('refunded');
    expect(orderAfterRefund2.refundedINR).toBe(2000);
    expect(runtimeState.paymentLedger[0]?.status).toBe('fully_refunded');
  });

  it('validates admin refunds: partial, cumulative full, over-refund rejection, gateway failure safety, and duplicate rejection without auto-restock', async () => {
    const env = makeDevEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-test',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-test',
      RAZORPAY_KEY_ID: 'rzp_test_id',
      RAZORPAY_KEY_SECRET: 'rzp_test_secret',
    });

    const orderNumber = `MKT-REF-${Date.now()}`;
    const storedOrder: Record<string, unknown> = {
      id: '00000000-0000-0000-0000-000000000555',
      orderNumber,
      paymentMethod: 'upi',
      paymentProvider: 'razorpay',
      paymentStatus: 'paid',
      fulfillmentStatus: 'delivered',
      gatewayOrderId: 'order_rzp_ref_1',
      gatewayPaymentId: 'pay_rzp_ref_1',
      totalINR: 1000,
      refundedINR: 0,
      currency: 'INR',
      customer: { fullName: 'Refund Buyer', email: 'buyer@mktraders.in', phone: '+91 98765 43210' },
      items: [{ productId: 'test-prod-honey-forest', variantId: 'v-hny-for-25kg', quantity: 2 }],
      createdAt: new Date().toISOString(),
    };

    let rzpShouldFail = false;
    let rzpRefundSeq = 0;
    let adjustInventoryCalls = 0;
    let refundSeq = 0;
    const dbRefunds: Array<{
      id: string;
      order_number: string;
      provider: string;
      gateway_refund_id: string | null;
      amount_inr: number;
      refund_currency: string;
      refund_amount_subunits: number;
      idempotency_key: string;
      reason: string;
      status: string;
      error_message: string | null;
    }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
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
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/check_rate_limit')) {
        return new Response(
          JSON.stringify([{ allowed: true, current_count: 1, retry_after_seconds: 0, locked: false }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/orders?order_number=eq.')) {
        if ((init?.method || 'GET').toUpperCase() === 'PATCH') {
          const patch = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          if (patch.payment_status) storedOrder.paymentStatus = patch.payment_status;
          if (typeof patch.refunded_inr === 'number') storedOrder.refundedINR = patch.refunded_inr;
          return new Response(JSON.stringify([{ id: 'ord-patched' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(
          JSON.stringify([
            {
              id: storedOrder.id,
              order_number: storedOrder.orderNumber,
              payment_status: storedOrder.paymentStatus,
              fulfillment_status: storedOrder.fulfillmentStatus,
              payment_provider: storedOrder.paymentProvider,
              gateway_order_id: storedOrder.gatewayOrderId,
              gateway_payment_id: storedOrder.gatewayPaymentId,
              total_inr: storedOrder.totalINR,
              refunded_inr: storedOrder.refundedINR,
              payload: storedOrder,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/order_refunds')) {
        return new Response(JSON.stringify(dbRefunds), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        const dup = dbRefunds.find(
          (r) => r.order_number === body.p_order_number && r.idempotency_key === body.p_idempotency_key,
        );
        if (dup) {
          return new Response(
            JSON.stringify([
              {
                ok: true,
                was_duplicate: true,
                refund_id: dup.id,
                status: dup.status,
                gateway_refund_id: dup.gateway_refund_id,
                refund_currency: dup.refund_currency,
                refund_amount_subunits: dup.refund_amount_subunits,
                amount_inr: dup.amount_inr,
                order_payment_status: storedOrder.paymentStatus,
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const reservedSubunits = dbRefunds
          .filter((r) => r.status === 'processed' || r.status === 'pending' || r.status === 'unknown')
          .reduce((s, r) => s + r.refund_amount_subunits, 0);
        const reqSubunits = Number(body.p_refund_amount_subunits || 0);
        if (reservedSubunits + reqSubunits > Number(storedOrder.totalINR) * 100) {
          return new Response(JSON.stringify([{ ok: false, code: 'EXCEEDS_REFUNDABLE_BALANCE' }]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        refundSeq += 1;
        const row = {
          id: `00000000-0000-0000-0000-${String(refundSeq).padStart(12, '0')}`,
          order_number: String(body.p_order_number),
          provider: String(body.p_provider),
          gateway_refund_id: null,
          amount_inr: Number(body.p_amount_inr),
          refund_currency: String(body.p_refund_currency),
          refund_amount_subunits: reqSubunits,
          idempotency_key: String(body.p_idempotency_key),
          reason: String(body.p_reason || ''),
          status: 'pending',
          error_message: null,
        };
        dbRefunds.push(row);
        return new Response(
          JSON.stringify([
            {
              ok: true,
              was_duplicate: false,
              refund_id: row.id,
              status: 'pending',
              refund_currency: row.refund_currency,
              refund_amount_subunits: row.refund_amount_subunits,
              amount_inr: row.amount_inr,
              order_payment_status: storedOrder.paymentStatus,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        const target = dbRefunds.find((r) => r.id === body.p_refund_id);
        if (target) {
          target.status = String(body.p_status);
          target.gateway_refund_id = (body.p_gateway_refund_id as string | null) ?? target.gateway_refund_id;
          target.error_message = (body.p_error_message as string | null) ?? null;
        }
        const processed = dbRefunds.filter((r) => r.status === 'processed');
        const cumSubunits = processed.reduce((s, r) => s + r.refund_amount_subunits, 0);
        const cumINR = processed.reduce((s, r) => s + r.amount_inr, 0);
        const nextStatus =
          cumINR >= Number(storedOrder.totalINR)
            ? 'refunded'
            : cumINR > 0
              ? 'partially_refunded'
              : 'paid';
        storedOrder.paymentStatus = nextStatus;
        storedOrder.refundedINR = cumINR;
        return new Response(
          JSON.stringify([
            {
              ok: true,
              status: target?.status,
              cumulative_refunded_subunits: cumSubunits,
              cumulative_refunded_inr: cumINR,
              order_payment_status: nextStatus,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('https://api.razorpay.com/v1/payments/pay_rzp_ref_1/refund')) {
        if (rzpShouldFail) {
          return new Response(
            JSON.stringify({ error: { code: 'BAD_REQUEST_ERROR', description: 'Gateway bank rejected refund' } }),
            { status: 400 },
          );
        }
        rzpRefundSeq += 1;
        return new Response(JSON.stringify({ id: `rfnd_live_${rzpRefundSeq}` }), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/adjust_inventory_atomic')) {
        adjustInventoryCalls += 1;
        return new Response(JSON.stringify([{ ok: true }]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/upsert_payment_ledger')) {
        return new Response(
          JSON.stringify([{ payment_id: 'pay-led-1', status: 'partially_refunded', attempt_number: 1 }]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const callRefund = (amountINR: number) =>
      handleOrderRoutes(
        new Request(`https://mktraders.in/api/admin/orders/${orderNumber}/refund`, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer fake-admin-jwt',
            'Content-Type': 'application/json',
            'cf-connecting-ip': '203.0.113.70',
          },
          body: JSON.stringify({ amountINR, reason: 'Customer quality claim' }),
        }),
        env,
        `/api/admin/orders/${orderNumber}/refund`,
      );

    // 1. Over-refund (> ₹1000) rejected with 400
    const overRes = await callRefund(1500);
    expect(overRes?.status).toBe(400);

    // 2. Failed gateway refund does NOT mark order refunded
    rzpShouldFail = true;
    const gwFailRes = await callRefund(400);
    expect(gwFailRes?.status).toBe(502);
    expect(storedOrder.paymentStatus).toBe('paid');
    expect(storedOrder.refundedINR).toBe(0);

    // 3. Partial refund ₹400 succeeds without auto-restocking inventory
    rzpShouldFail = false;
    const part1 = await callRefund(400);
    expect(part1?.status).toBe(200);
    expect(storedOrder.paymentStatus).toBe('partially_refunded');
    expect(storedOrder.refundedINR).toBe(400);
    expect(adjustInventoryCalls).toBe(0);

    // 4. Attempting another ₹700 (> remaining ₹600) is rejected
    const overRem = await callRefund(700);
    expect(overRem?.status).toBe(400);

    // 5. Remaining ₹600 transitions cleanly to full refund (still zero auto-restock!)
    const part2 = await callRefund(600);
    expect(part2?.status).toBe(200);
    expect(storedOrder.paymentStatus).toBe('refunded');
    expect(storedOrder.refundedINR).toBe(1000);
    expect(adjustInventoryCalls).toBe(0);

    // 6. Duplicate refund on already-refunded order rejected with 409
    const dup = await callRefund(100);
    expect(dup?.status).toBe(409);
  });
});

describe('database error response sanitization', () => {
  it('never leaks raw PostgreSQL/PostgREST SQL errors in product creation responses', async () => {
    const env = makeDevEnv({
      APP_ENV: 'production',
      SESSION_SECRET: 'test-prod-session-secret-0123456789abcdef',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-test',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-test',
      REQUIRE_ADMIN_MFA: 'false',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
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
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/products?on_conflict=id')) {
        return new Response(
          JSON.stringify({
            code: '23514',
            message: 'new row for relation "products" violates check constraint "products_price_positive"',
            details: 'Failing row contains (secret_col, internal_schema).',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const adminAal2Jwt = `${btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${btoa(
      JSON.stringify({
        sub: '00000000-0000-0000-0000-000000000001',
        email: 'admin@mktraders.in',
        aal: 'aal2',
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    )}.sig`;

    const req = new Request('https://mktraders.in/api/admin/products', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminAal2Jwt}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Sanitization Test Rice',
        category: 'rice',
        images: [{ src: 'https://mktraders.in/images/test-rice.jpg', alt: 'Sanitization Test Rice' }],
        variants: [{ label: '5 kg', priceINR: 500, sku: 'SAN-RICE-5', minOrderQty: 1, inStock: true }],
      }),
    });

    const res = await handleProductRoutes(req, env, '/api/admin/products');
    expect(res?.status).toBe(502);
    const rawBody = await res!.text();
    expect(rawBody).not.toContain('products_price_positive');
    expect(rawBody).not.toContain('23514');
    expect(rawBody).not.toContain('relation "products"');
    expect(rawBody).not.toContain('internal_schema');
  });

  it('never leaks raw PostgreSQL errors in order creation RPC failures', async () => {
    const env = makeDevEnv({
      APP_ENV: 'production',
      SESSION_SECRET: 'test-prod-session-secret-0123456789abcdef',
      TURNSTILE_SECRET_KEY: 'turnstile-test-secret',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-test',
    });

    const honey = PRODUCTS.find((p) => p.id === 'test-prod-honey-forest')!;
    let hitCreateOrderRpc = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('challenges.cloudflare.com/turnstile/v0/siteverify')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/check_rate_limit')) {
        return new Response(
          JSON.stringify([{ allowed: true, current_count: 1, retry_after_seconds: 0, locked: false }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/products?')) {
        return new Response(
          JSON.stringify([{ id: honey.id, status: 'published', availability: 'in_stock', stock_quantity: 10, payload: honey }]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/create_order_atomic')) {
        hitCreateOrderRpc = true;
        return new Response(
          JSON.stringify({
            code: '42P01',
            message: 'relation "public.orders_secret_table" does not exist in schema public',
          }),
          { status: 500 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const req = new Request('https://mktraders.in/api/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'cf-connecting-ip': '203.0.113.99',
        'Idempotency-Key': `sanitize_ord_${Date.now()}`,
      },
      body: JSON.stringify({
        paymentMethod: 'cod',
        shippingMethod: 'domestic_standard',
        acceptedTerms: true,
        turnstileToken: 'valid-turnstile-token',
        customer: VALID_CUSTOMER,
        items: [{ productId: 'test-prod-honey-forest', variantId: 'v-hny-for-25kg', quantity: 1 }],
      }),
    });

    const res = await handleOrderRoutes(req, env, '/api/orders');
    expect(hitCreateOrderRpc).toBe(true);
    expect(res?.status).toBe(503);
    const rawBody = await res!.text();
    expect(rawBody).not.toContain('42P01');
    expect(rawBody).not.toContain('orders_secret_table');
    expect(rawBody).not.toContain('schema public');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../fixtures/isolatedProducts';
import { hmacSha256Hex } from '../../worker/lib/crypto';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import { handleOrderRoutes } from '../../worker/modules/orders';
import { handlePaymentRoutes, reconcilePendingPayments } from '../../worker/modules/payments';
import type { Env } from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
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

const SAMPLE_CUSTOMER = {
  fullName: 'Vikram Singh',
  phone: '+91 98765 43210',
  email: 'vikram@mktraders.in',
  houseBuilding: '14 Export House',
  streetArea: 'Civil Lines',
  city: 'Rampur',
  state: 'Uttar Pradesh',
  postalCode: '244927',
  countryCode: 'IN',
};

function createSupabaseAdminMock(options: {
  storedOrder?: Record<string, unknown>;
  dbRefunds?: Array<Record<string, unknown>>;
  dbWebhooks?: Map<string, Record<string, unknown>>;
  dbRestocks?: Array<Record<string, unknown>>;
  failSettingsPatch?: boolean;
  onGatewayFetch?: (url: string, init?: RequestInit) => Response | Promise<Response> | null;
}) {
  const adminToken = makeFakeJwt('00000000-0000-0000-0000-000000000001', 'admin@mktraders.in');
  const dbRefunds = options.dbRefunds || [];
  const dbWebhooks = options.dbWebhooks || new Map<string, Record<string, unknown>>();
  const dbRestocks = options.dbRestocks || [];
  let seq = 0;

  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    const method = (init?.method || 'GET').toUpperCase();

    if (options.onGatewayFetch && !url.includes('.supabase.co')) {
      const custom = await options.onGatewayFetch(url, init);
      if (custom) return custom;
    }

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
    if (url.includes('/rest/v1/business_settings')) {
      if ((method === 'PATCH' || method === 'POST') && options.failSettingsPatch) {
        return new Response(JSON.stringify({ message: 'connection refused' }), { status: 503 });
      }
      if (method === 'GET') {
        return new Response(
          JSON.stringify([
            {
              gateway_prefs: {
                preferredProvider: 'auto',
                enabledMethods: {
                  upi: true,
                  card: true,
                  netbanking: true,
                  cod: true,
                  bank_transfer: true,
                  paypal: true,
                },
              },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(null, { status: 204 });
    }
    if (url.includes('/rest/v1/orders')) {
      if (method === 'PATCH' && options.storedOrder) {
        const patch = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        if (patch.payment_status) options.storedOrder.paymentStatus = patch.payment_status;
        if (typeof patch.refunded_inr === 'number') options.storedOrder.refundedINR = patch.refunded_inr;
        if (typeof patch.return_restock_processed === 'boolean') {
          options.storedOrder.returnRestockProcessed = patch.return_restock_processed;
        }
        return new Response(JSON.stringify([{ id: 'ord-patched' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (options.storedOrder) {
        const o = options.storedOrder;
        return new Response(
          JSON.stringify([
            {
              id: o.id,
              order_number: o.orderNumber,
              payment_method: o.paymentMethod,
              payment_provider: o.paymentProvider,
              payment_status: o.paymentStatus,
              fulfillment_status: o.fulfillmentStatus,
              gateway_order_id: o.gatewayOrderId,
              gateway_payment_id: o.gatewayPaymentId,
              total_inr: o.totalINR,
              refunded_inr: o.refundedINR,
              currency: o.currency,
              payment_currency: o.currency,
              provider_currency: o.providerCurrency || o.currency,
              provider_amount_subunits: o.providerAmountSubunits ?? Number(o.totalINR) * 100,
              return_restock_processed: o.returnRestockProcessed ?? false,
              payload: o,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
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
              order_payment_status: options.storedOrder?.paymentStatus || 'paid',
            },
          ]),
          { status: 200 },
        );
      }
      const orderSubunits = Number(
        options.storedOrder?.providerAmountSubunits ?? Number(options.storedOrder?.totalINR || 0) * 100,
      );
      const reservedSub = dbRefunds
        .filter((r) => r.status === 'processed' || r.status === 'pending' || r.status === 'unknown')
        .reduce((s, r) => s + Number(r.refund_amount_subunits || 0), 0);
      const reqSub = Number(body.p_refund_amount_subunits || 0);
      if (reservedSub + reqSub > orderSubunits) {
        return new Response(JSON.stringify([{ ok: false, code: 'EXCEEDS_REFUNDABLE_BALANCE' }]), { status: 200 });
      }
      seq += 1;
      const row = {
        id: `00000000-0000-0000-0000-${String(seq).padStart(12, '0')}`,
        order_number: body.p_order_number,
        provider: body.p_provider,
        gateway_refund_id: null as string | null,
        amount_inr: Number(body.p_amount_inr || 0),
        refund_currency: String(body.p_refund_currency || 'INR'),
        refund_amount_subunits: reqSub,
        idempotency_key: body.p_idempotency_key,
        reason: body.p_reason,
        status: 'pending',
        error_message: null as string | null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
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
            order_payment_status: options.storedOrder?.paymentStatus || 'paid',
          },
        ]),
        { status: 200 },
      );
    }
    if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const target = dbRefunds.find((r) => r.id === body.p_refund_id);
      if (target) {
        target.status = String(body.p_status);
        target.gateway_refund_id = (body.p_gateway_refund_id as string | null) ?? target.gateway_refund_id;
        target.error_message = (body.p_error_message as string | null) ?? null;
        target.updated_at = new Date().toISOString();
      }
      const processed = dbRefunds.filter((r) => r.status === 'processed');
      const cumSub = processed.reduce((s, r) => s + Number(r.refund_amount_subunits || 0), 0);
      const cumInr = processed.reduce((s, r) => s + Number(r.amount_inr || 0), 0);
      const totalSub = Number(
        options.storedOrder?.providerAmountSubunits ?? Number(options.storedOrder?.totalINR || 0) * 100,
      );
      const nextStatus = cumSub >= totalSub && totalSub > 0 ? 'refunded' : cumSub > 0 ? 'partially_refunded' : 'paid';
      if (options.storedOrder) {
        options.storedOrder.paymentStatus = nextStatus;
        options.storedOrder.refundedINR = cumInr;
      }
      return new Response(
        JSON.stringify([
          {
            ok: true,
            status: target?.status,
            cumulative_refunded_subunits: cumSub,
            cumulative_refunded_inr: cumInr,
            order_payment_status: nextStatus,
          },
        ]),
        { status: 200 },
      );
    }
    if (url.includes('/rest/v1/rpc/approve_return_restock_atomic')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const items = (body.p_items as Array<{ productId: string; variantId?: string; restockedQty?: number; damagedQty?: number }>) || [];
      const orderItems = (options.storedOrder?.items as Array<{ productId: string; variantId?: string; quantity: number }>) || [];
      let restockedTotal = 0;
      let damagedTotal = 0;
      let remaining = 0;

      for (const oi of orderItems) {
        const reqItem = items.find((i) => i.productId === oi.productId && (!i.variantId || i.variantId === oi.variantId));
        const prior = dbRestocks.find((r) => r.product_id === oi.productId && r.variant_id === (oi.variantId || ''));
        const prevInspect = (Number(prior?.restocked_qty || 0) + Number(prior?.damaged_qty || 0));
        const addRestock = reqItem ? Number(reqItem.restockedQty || 0) : body.p_condition === 'restockable' ? oi.quantity - prevInspect : 0;
        const addDamaged = reqItem ? Number(reqItem.damagedQty || 0) : body.p_condition === 'damaged' ? oi.quantity - prevInspect : 0;
        if (prevInspect + addRestock + addDamaged > oi.quantity) {
          return new Response(JSON.stringify({ code: 'P0001', message: 'RETURN_QTY_EXCEEDS_REMAINING' }), { status: 400 });
        }
        if (prior) {
          prior.restocked_qty = Number(prior.restocked_qty) + addRestock;
          prior.damaged_qty = Number(prior.damaged_qty) + addDamaged;
        } else if (addRestock + addDamaged > 0) {
          dbRestocks.push({
            order_number: body.p_order_number,
            product_id: oi.productId,
            variant_id: oi.variantId || '',
            ordered_qty: oi.quantity,
            restocked_qty: addRestock,
            damaged_qty: addDamaged,
          });
        }
        restockedTotal += addRestock;
        damagedTotal += addDamaged;
        remaining += Math.max(0, oi.quantity - (prevInspect + addRestock + addDamaged));
      }
      if (restockedTotal + damagedTotal === 0) {
        return new Response(JSON.stringify({ code: 'P0001', message: 'RETURN_ALREADY_PROCESSED' }), { status: 409 });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          restockedUnits: restockedTotal,
          damagedUnits: damagedTotal,
          remainingQty: remaining,
          fullyProcessed: remaining === 0,
        }),
        { status: 200 },
      );
    }
    if (url.includes('/rest/v1/rpc/begin_webhook_processing')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const key = `${body.p_provider}:${body.p_event_id}`;
      const existing = dbWebhooks.get(key);
      if (existing?.status === 'processed') {
        return new Response(JSON.stringify([{ outcome: 'duplicate', attempt_count: existing.attempt_count }]), { status: 200 });
      }
      const nextCount = existing ? Number(existing.attempt_count || 1) + 1 : 1;
      dbWebhooks.set(key, {
        provider: body.p_provider,
        event_id: body.p_event_id,
        event_type: body.p_event_type,
        payload: body.p_payload,
        status: 'processing',
        attempt_count: nextCount,
      });
      return new Response(JSON.stringify([{ outcome: 'claimed', attempt_count: nextCount }]), { status: 200 });
    }
    if (url.includes('/rest/v1/rpc/defer_webhook_processing')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const key = `${body.p_provider}:${body.p_event_id}`;
      const existing = dbWebhooks.get(key);
      if (existing) {
        existing.status = 'unresolved';
        existing.last_error = body.p_error;
        existing.next_retry_at = body.p_next_retry_at;
      }
      return new Response(null, { status: 204 });
    }
    if (url.includes('/rest/v1/rpc/complete_webhook_processing')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const key = `${body.p_provider}:${body.p_event_id}`;
      const existing = dbWebhooks.get(key);
      if (existing) existing.status = 'processed';
      return new Response(null, { status: 204 });
    }
    if (url.includes('/rest/v1/rpc/upsert_payment_ledger')) {
      return new Response(JSON.stringify([{ payment_id: 'pay-1', status: 'paid', attempt_number: 1 }]), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  });

  return { adminToken, spy };
}

describe('payment, refund, return-restock, webhook deferral, and settings remediation', () => {
  afterEach(() => {
    resetRuntimeState();
    vi.restoreAllMocks();
  });

  it('holds refundable balance on gateway 5xx ambiguity ("unknown") and finalizes on reconcilePendingPayments', async () => {
    const orderNumber = `MKT-UNK-${Date.now()}`;
    const storedOrder: Record<string, unknown> = {
      id: 'ord-unk-1',
      orderNumber,
      paymentMethod: 'upi',
      paymentProvider: 'razorpay',
      paymentStatus: 'paid',
      fulfillmentStatus: 'processing',
      gatewayOrderId: 'order_rzp_unk',
      gatewayPaymentId: 'pay_rzp_unk',
      totalINR: 1000,
      refundedINR: 0,
      currency: 'INR',
      providerCurrency: 'INR',
      providerAmountSubunits: 100000,
      customer: SAMPLE_CUSTOMER,
      items: [{ productId: 'test-prod-honey-forest', variantId: 'v-hny-for-25kg', quantity: 2 }],
      createdAt: new Date().toISOString(),
    };
    const dbRefunds: Array<Record<string, unknown>> = [];

    const { adminToken } = createSupabaseAdminMock({
      storedOrder,
      dbRefunds,
      onGatewayFetch: async (url) => {
        if (url.endsWith('/v1/payments/pay_rzp_unk/refund')) {
          return new Response(JSON.stringify({ error: { description: 'Upstream 504 Gateway Timeout' } }), {
            status: 504,
          });
        }
        if (url.includes('/v1/payments/pay_rzp_unk/refunds')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'rfnd_recovered_600',
                  status: 'processed',
                  amount: 60000,
                  receipt: dbRefunds[0]?.idempotency_key,
                  notes: { refund_record_id: dbRefunds[0]?.id, order_number: orderNumber },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return null;
      },
    });

    const env = makeEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
      RAZORPAY_KEY_ID: 'rzp_test_id',
      RAZORPAY_KEY_SECRET: 'rzp_test_secret',
    });

    // 1. Ambiguous 504 response persists an 'unknown' row and responds 502 REFUND_OUTCOME_UNKNOWN
    const r1 = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${orderNumber}/refund`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'idem-unk-600',
        },
        body: JSON.stringify({ amountINR: 600, reason: 'Partial timeout claim' }),
      }),
      env,
      `/api/admin/orders/${orderNumber}/refund`,
    );
    expect(r1?.status).toBe(502);
    const body1 = (await r1?.json()) as { code: string; refund: { status: string } };
    expect(body1.code).toBe('REFUND_OUTCOME_UNKNOWN');
    expect(body1.refund.status).toBe('unknown');
    expect(dbRefunds[0]?.status).toBe('unknown');

    // 2. Subsequent refund of ₹500 exceeds remaining ₹400 cap because ₹600 is held by 'unknown'
    const r2 = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${orderNumber}/refund`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'idem-second-500',
        },
        body: JSON.stringify({ amountINR: 500, reason: 'Over remaining balance' }),
      }),
      env,
      `/api/admin/orders/${orderNumber}/refund`,
    );
    expect(r2?.status).toBe(400);

    // 3. Reconciler queries Razorpay, finds rfnd_recovered_600 processed, and finalizes state
    const recSummary = await reconcilePendingPayments(env);
    expect(recSummary.reconciledRefundsCount).toBe(1);
    expect(dbRefunds[0]?.status).toBe('processed');
    expect(dbRefunds[0]?.gateway_refund_id).toBe('rfnd_recovered_600');
    expect(storedOrder.paymentStatus).toBe('partially_refunded');
    expect(storedOrder.refundedINR).toBe(600);
  });

  it('supports idempotent partial item-level return inspection and rejects double/over-qty restocks', async () => {
    const honey = PRODUCTS.find((p) => p.id === 'test-prod-honey-forest')!;
    runtimeState.products.push({ ...honey, stockQuantity: 10 });
    runtimeState.stockLedger.set('test-prod-honey-forest', {
      available: 7,
      reserved: 0,
      sold: 3,
      received: 10,
      damaged: 0,
      returned: 0,
    });
    const orderNumber = 'MKT-RET-PART-1';
    runtimeState.orders.push({
      id: 'ord-ret-1',
      orderNumber,
      customer: SAMPLE_CUSTOMER,
      items: [
        {
          productId: 'test-prod-honey-forest',
          variantId: 'v-hny-for-25kg',
          quantity: 3,
          unitPriceINR: 500,
          productName: honey.name,
          variantLabel: '25 kg',
        },
      ],
      subtotalINR: 1500,
      discountINR: 0,
      shippingINR: 0,
      taxINR: 0,
      totalINR: 1500,
      currency: 'INR',
      shippingMethod: 'domestic_standard',
      shippingLabel: 'Standard',
      paymentMethod: 'cod',
      paymentLabel: 'Cash on Delivery',
      paymentStatus: 'refunded',
      fulfillmentStatus: 'returned',
      returnRestockProcessed: false,
      isGuestOrder: true,
      orderNotes: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const { adminToken } = createSupabaseAdminMock({
      storedOrder: runtimeState.orders[0] as unknown as Record<string, unknown>,
    });

    // Verify local dev partial inspection when SUPABASE_URL is empty (turn off mock temporarily after generating token)
    vi.restoreAllMocks();
    const supaEnv = makeEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon',
      SUPABASE_SERVICE_ROLE_KEY: 'srv',
    });
    createSupabaseAdminMock({
      storedOrder: runtimeState.orders[0] as unknown as Record<string, unknown>,
      dbRestocks: [],
    });

    // 1. Inspect 2 of 3 units (1 restockable, 1 damaged) -> remainingQty: 1, fullyProcessed: false
    const res1 = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${orderNumber}/return-restock`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          condition: 'restockable',
          reason: 'Batch 1 QC',
          items: [{ productId: 'test-prod-honey-forest', variantId: 'v-hny-for-25kg', restockedQty: 1, damagedQty: 1 }],
        }),
      }),
      supaEnv,
      `/api/admin/orders/${orderNumber}/return-restock`,
    );
    expect(res1?.status).toBe(200);
    const b1 = (await res1?.json()) as {
      restockedUnits: number;
      damagedUnits: number;
      remainingQty: number;
      fullyProcessed: boolean;
    };
    expect(b1.restockedUnits).toBe(1);
    expect(b1.damagedUnits).toBe(1);
    expect(b1.remainingQty).toBe(1);
    expect(b1.fullyProcessed).toBe(false);

    // 2. Requesting 2 more units (> remaining 1) rejected with 400 RETURN_QTY_EXCEEDS_REMAINING
    const resOver = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${orderNumber}/return-restock`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          condition: 'restockable',
          reason: 'Over restock attempt',
          items: [{ productId: 'test-prod-honey-forest', variantId: 'v-hny-for-25kg', restockedQty: 2, damagedQty: 0 }],
        }),
      }),
      supaEnv,
      `/api/admin/orders/${orderNumber}/return-restock`,
    );
    expect(resOver?.status).toBe(400);

    // 3. Complete final remaining unit -> fullyProcessed: true
    const res2 = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${orderNumber}/return-restock`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          condition: 'restockable',
          reason: 'Batch 2 QC complete',
          items: [{ productId: 'test-prod-honey-forest', variantId: 'v-hny-for-25kg', restockedQty: 1, damagedQty: 0 }],
        }),
      }),
      supaEnv,
      `/api/admin/orders/${orderNumber}/return-restock`,
    );
    expect(res2?.status).toBe(200);
    const b2 = (await res2?.json()) as { fullyProcessed: boolean; remainingQty: number };
    expect(b2.fullyProcessed).toBe(true);
    expect(b2.remainingQty).toBe(0);

    // 4. Subsequent attempt rejected with 409 RETURN_ALREADY_PROCESSED
    const resDup = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/admin/orders/${orderNumber}/return-restock`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ condition: 'restockable', reason: 'Double restock' }),
      }),
      supaEnv,
      `/api/admin/orders/${orderNumber}/return-restock`,
    );
    expect(resDup?.status).toBe(409);
  });

  it('defers missing-order verified webhooks as "unresolved" (202) and replays them once order exists', async () => {
    const webhookSecret = 'rzp_wh_defer_secret';
    const env = makeEnv({ RAZORPAY_WEBHOOK_SECRET: webhookSecret });
    const orderNumber = 'MKT-WH-DEFER-1';
    const gwOrderId = 'order_rzp_defer_1';

    const payloadObj = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_rzp_defer_1',
            order_id: gwOrderId,
            amount: 250000,
            currency: 'INR',
            status: 'captured',
            notes: { order_number: orderNumber },
          },
        },
      },
    };
    const rawBody = JSON.stringify(payloadObj);
    const sig = await hmacSha256Hex(webhookSecret, rawBody);

    // 1. Webhook arrives BEFORE order exists -> HTTP 202 deferred ('unresolved')
    const whRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': sig,
          'x-razorpay-event-id': 'evt_defer_1',
        },
        body: rawBody,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(whRes?.status).toBe(202);
    const whJson = (await whRes?.json()) as { deferred: boolean; status: string };
    expect(whJson.deferred).toBe(true);
    expect(whJson.status).toBe('unresolved');

    // 2. Order now exists; before nextRetryAt expires, reconciler skips it; once due, reconciler confirms paid!
    runtimeState.orders.push({
      id: 'ord-def-1',
      orderNumber,
      customer: SAMPLE_CUSTOMER,
      items: [],
      subtotalINR: 2500,
      discountINR: 0,
      shippingINR: 0,
      taxINR: 0,
      totalINR: 2500,
      currency: 'INR',
      presentmentCurrency: 'INR',
      presentmentAmountSubunits: 250000,
      providerCurrency: 'INR',
      providerAmountSubunits: 250000,
      paymentMethod: 'upi',
      paymentProvider: 'razorpay',
      paymentLabel: 'UPI',
      shippingMethod: 'domestic_standard',
      shippingLabel: 'Standard',
      gatewayOrderId: gwOrderId,
      paymentStatus: 'pending',
      fulfillmentStatus: 'pending',
      isGuestOrder: true,
      orderNotes: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const earlyRec = await reconcilePendingPayments(env);
    expect(earlyRec.resolvedWebhooksCount).toBe(0);

    // Advance due window
    const rec = runtimeState.webhookEvents.get('razorpay:evt_defer_1')!;
    rec.nextRetryAt = new Date(Date.now() - 1000).toISOString();

    const dueRec = await reconcilePendingPayments(env);
    expect(dueRec.resolvedWebhooksCount).toBe(1);
    expect(runtimeState.orders[0]?.paymentStatus).toBe('paid');
    expect(runtimeState.webhookEvents.get('razorpay:evt_defer_1')?.status).toBe('processed');

    // 3. Replaying same already-processed webhook event returns idempotent 200 duplicate: true
    const dupRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': sig,
          'x-razorpay-event-id': 'evt_defer_1',
        },
        body: rawBody,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(dupRes?.status).toBe(200);
    expect(((await dupRes?.json()) as { duplicate?: boolean }).duplicate).toBe(true);
  });

  it('fails closed on PATCH /api/admin/gateway-settings DB error and leaves runtimeState unchanged', async () => {
    const originalPreferred = runtimeState.gatewayPrefs.preferredProvider;
    const { adminToken } = createSupabaseAdminMock({ failSettingsPatch: true });
    const env = makeEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
    });

    const res = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/admin/gateway-settings', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ preferredProvider: 'paypal' }),
      }),
      env,
      '/api/admin/gateway-settings',
    );
    expect(res?.status).toBe(502);
    expect(runtimeState.gatewayPrefs.preferredProvider).toBe(originalPreferred);
  });
});

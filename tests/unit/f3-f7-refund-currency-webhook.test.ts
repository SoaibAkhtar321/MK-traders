import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../fixtures/legacyProducts';
import { hmacSha256Base64, hmacSha256Hex } from '../../worker/lib/crypto';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import { handleOrderRoutes } from '../../worker/modules/orders';
import {
  handlePaymentRoutes,
  parseProviderAmountStrict,
  reconcilePendingPayments,
} from '../../worker/modules/payments';
import type { Env, StoredOrder, WebhookProcessingRecord } from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    REQUIRE_ADMIN_MFA: 'false',
    RAZORPAY_KEY_ID: 'rzp_live_f3f7',
    RAZORPAY_KEY_SECRET: 'rzp_sec_f3f7',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_secret_f3f7',
    STRIPE_SECRET_KEY: 'sk_live_f3f7',
    STRIPE_WEBHOOK_SECRET: 'whsec_f3f7_secret',
    CASHFREE_CLIENT_ID: 'cf_id_f3f7',
    CASHFREE_CLIENT_SECRET: 'cf_sec_f3f7',
    CASHFREE_WEBHOOK_SECRET: 'cf_wh_secret_f3f7',
    PAYPAL_CLIENT_ID: 'pp_client_f3f7',
    PAYPAL_CLIENT_SECRET: 'pp_secret_f3f7',
    PAYPAL_WEBHOOK_ID: 'wh_paypal_f3f7',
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
    orderNumber: 'MKT-F37-ORDER-001',
    createdAt: new Date().toISOString(),
    paymentMethod: 'razorpay',
    paymentProvider: 'razorpay',
    paymentStatus: 'paid',
    fulfillmentStatus: 'delivered',
    gatewayOrderId: 'order_rzp_f37_001',
    gatewayPaymentId: 'pay_rzp_f37_001',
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
      fullName: 'Aarav Patel',
      phone: '+91 98765 43210',
      email: 'aarav@mktraders.in',
      houseBuilding: '10 Mandi Rd',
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

async function sendSignedStripeWebhook(env: Env, bodyObj: Record<string, unknown>) {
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

async function sendVerifiedPayPalWebhook(env: Env, bodyObj: Record<string, unknown>) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    if (url.includes('/v1/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'pp_tok_f37' }), {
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
      'paypal-transmission-id': 'tx-f37-1',
      'paypal-transmission-time': new Date().toISOString(),
      'paypal-cert-url': 'https://api.sandbox.paypal.com/cert',
      'paypal-auth-algo': 'SHA256withRSA',
      'paypal-transmission-sig': 'sig-f37',
    },
    body: rawBody,
  });
  return (await handlePaymentRoutes(req, env, '/api/payments/webhook/paypal'))!;
}

/**
 * Stateful in-memory Supabase REST mock supporting RBAC, orders, payments, order_refunds, and processed_webhooks RPCs.
 */
function createSupabaseBackendMock(options: {
  role?: 'super_admin' | 'admin' | 'customer';
  orders?: StoredOrder[];
  webhooks?: Map<string, WebhookProcessingRecord>;
  onExternalFetch?: (url: string, init?: RequestInit) => Response | Promise<Response> | null;
}) {
  const orders = options.orders || [];
  const refunds: Array<Record<string, unknown>> = [];
  const webhooks = options.webhooks || new Map<string, WebhookProcessingRecord>();
  const role = options.role ?? 'super_admin';
  let seq = 0;

  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    const method = (init?.method || 'GET').toUpperCase();

    if (!url.includes('.supabase.co')) {
      if (options.onExternalFetch) {
        const custom = await options.onExternalFetch(url, init);
        if (custom) return custom;
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }

    if (url.endsWith('/auth/v1/user')) {
      return new Response(
        JSON.stringify({ id: '00000000-0000-0000-0000-000000000099', email: 'staff@mktraders.in' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/rest/v1/user_roles')) {
      return new Response(JSON.stringify(role === 'customer' ? [] : [{ role }]), {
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
    if (url.includes('/rest/v1/orders')) {
      const parsed = new URL(url);
      const ordNumFilter = parsed.searchParams.get('order_number')?.replace(/^eq\./, '');
      const gwOrdFilter = parsed.searchParams.get('gateway_order_id')?.replace(/^eq\./, '');
      const matched = orders.filter((o) => {
        if (ordNumFilter && o.orderNumber !== ordNumFilter) return false;
        if (gwOrdFilter && o.gatewayOrderId !== gwOrdFilter) return false;
        return true;
      });
      if (method === 'PATCH') {
        const patch = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        for (const m of matched) {
          if (patch.payment_status) m.paymentStatus = String(patch.payment_status) as StoredOrder['paymentStatus'];
          if (patch.fulfillment_status) m.fulfillmentStatus = String(patch.fulfillment_status) as StoredOrder['fulfillmentStatus'];
          if (typeof patch.refunded_inr === 'number') m.refundedINR = patch.refunded_inr;
          if (patch.gateway_payment_id) m.gatewayPaymentId = String(patch.gateway_payment_id);
        }
        return new Response(JSON.stringify([{ id: 'ord-patched' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(
        JSON.stringify(
          matched.map((o) => ({
            id: o.id || `ord-uuid-${o.orderNumber}`,
            order_number: o.orderNumber,
            payment_method: o.paymentMethod,
            payment_provider: o.paymentProvider,
            payment_status: o.paymentStatus,
            fulfillment_status: o.fulfillmentStatus,
            gateway_order_id: o.gatewayOrderId,
            gateway_payment_id: o.gatewayPaymentId,
            total_inr: o.totalINR,
            refunded_inr: o.refundedINR || 0,
            currency: o.currency || 'INR',
            payment_currency: o.paymentCurrency || o.currency || 'INR',
            presentment_currency: o.presentmentCurrency || o.currency || 'INR',
            presentment_amount_subunits: o.presentmentAmountSubunits ?? Number(o.totalINR) * 100,
            provider_currency: o.providerCurrency || o.currency || 'INR',
            provider_amount_subunits: o.providerAmountSubunits ?? Number(o.totalINR) * 100,
            payload: o,
          })),
        ),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/rest/v1/payments')) {
      return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes('/rest/v1/order_refunds')) {
      return new Response(JSON.stringify(refunds), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const ord = orders.find((o) => o.orderNumber === body.p_order_number);
      if (!ord) {
        return new Response(JSON.stringify([{ ok: false, code: 'ORDER_NOT_FOUND' }]), { status: 200 });
      }
      const orderCurrency = String(ord.providerCurrency || ord.currency || 'INR').toUpperCase();
      if (String(body.p_refund_currency || '').toUpperCase() !== orderCurrency) {
        return new Response(JSON.stringify([{ ok: false, code: 'REFUND_CURRENCY_MISMATCH' }]), { status: 200 });
      }
      const existingSub = refunds
        .filter(
          (r) =>
            r.order_number === body.p_order_number &&
            String(r.refund_currency || orderCurrency).toUpperCase() === orderCurrency &&
            (r.status === 'processed' || r.status === 'pending' || r.status === 'unknown'),
        )
        .reduce((s, r) => s + Number(r.refund_amount_subunits || 0), 0);
      const id = `rfnd-mock-${++seq}`;
      refunds.push({
        id,
        order_number: body.p_order_number,
        provider: body.p_provider,
        gateway_refund_id: null,
        amount_inr: Number(body.p_amount_inr),
        refund_currency: body.p_refund_currency,
        refund_amount_subunits: Number(body.p_refund_amount_subunits),
        idempotency_key: body.p_idempotency_key,
        reason: body.p_reason,
        status: 'pending',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      return new Response(
        JSON.stringify([
          {
            ok: true,
            code: 'RESERVED',
            refund_id: id,
            is_duplicate: false,
            reserved_status: 'pending',
            cumulative_refunded_subunits: existingSub + Number(body.p_refund_amount_subunits),
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const nextStatus = String(body.p_status || body.p_target_status || 'processed');
      const row = refunds.find((r) => r.id === body.p_refund_id);
      if (row) {
        row.status = nextStatus;
        row.gateway_refund_id = body.p_gateway_refund_id || row.gateway_refund_id;
      }
      const ord = orders.find((o) => o.orderNumber === body.p_order_number);
      const orderCurrency = String(ord?.providerCurrency || ord?.currency || 'INR').toUpperCase();
      const processedRows = refunds.filter(
        (r) =>
          r.order_number === body.p_order_number &&
          String(r.refund_currency || orderCurrency).toUpperCase() === orderCurrency &&
          r.status === 'processed',
      );
      const cumSub = processedRows.reduce((s, r) => s + Number(r.refund_amount_subunits || 0), 0);
      const cumInr = Number(
        processedRows.reduce((s, r) => s + Number(r.amount_inr || 0), 0).toFixed(2),
      );
      const expectedSub = Number(ord?.providerAmountSubunits ?? Number(ord?.totalINR || 0) * 100);
      const payStatus =
        cumSub >= expectedSub && cumSub > 0
          ? 'refunded'
          : cumSub > 0
          ? 'partially_refunded'
          : 'paid';
      if (ord) {
        ord.refundedINR = cumInr;
        ord.refundedSubunits = cumSub;
        ord.paymentStatus = payStatus;
      }
      return new Response(
        JSON.stringify([
          {
            ok: true,
            code: 'FINALIZED',
            refund_id: body.p_refund_id,
            status: nextStatus,
            cumulative_refunded_inr: cumInr,
            cumulative_refunded_subunits: cumSub,
            order_payment_status: payStatus,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/rest/v1/processed_webhooks')) {
      const parsed = new URL(url);
      let rows = Array.from(webhooks.values());
      const provEq = parsed.searchParams.get('provider')?.replace(/^eq\./, '');
      const evtEq = parsed.searchParams.get('event_id')?.replace(/^eq\./, '');
      const statusEq = parsed.searchParams.get('status')?.replace(/^eq\./, '');
      const orFilter = parsed.searchParams.get('or') || '';
      if (provEq) rows = rows.filter((r) => r.provider === provEq);
      if (evtEq) rows = rows.filter((r) => r.eventId === evtEq);
      if (statusEq) rows = rows.filter((r) => r.status === statusEq);
      if (orFilter.includes('review_required.is.true')) {
        rows = rows.filter((r) => Boolean(r.reviewRequired) || r.status !== 'processed');
      }
      if (parsed.searchParams.get('resolved_action') === 'not.is.null') {
        rows = rows.filter((r) => r.status === 'processed' && Boolean(r.resolvedAction));
      } else if (orFilter.includes('status.eq.processed')) {
        rows = rows.filter((r) => r.status === 'processed' || Boolean(r.resolvedAt));
      }
      const mapped = rows.map((r) => ({
        provider: r.provider,
        event_id: r.eventId,
        event_type: r.eventType,
        status: r.status,
        attempt_count: r.attemptCount,
        review_required: Boolean(r.reviewRequired),
        quarantine_reason: r.quarantineReason || null,
        last_error: r.lastError || null,
        next_retry_at: r.nextRetryAt || null,
        order_number: r.orderNumber || null,
        resolved_at: r.resolvedAt || null,
        resolved_by: r.resolvedBy || null,
        resolved_action: r.resolvedAction || null,
        resolution_notes: r.resolutionNotes || null,
        started_at: r.startedAt,
        processed_at: r.processedAt || null,
        updated_at: r.updatedAt,
        payload: r.payload || null,
      }));
      return new Response(JSON.stringify(mapped), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'content-range': `0-${Math.max(0, mapped.length - 1)}/${mapped.length}`,
        },
      });
    }
    if (url.includes('/rest/v1/rpc/begin_webhook_processing')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const key = `${body.p_provider}:${body.p_event_id}`;
      const cur = webhooks.get(key);
      if (cur && cur.status === 'processed') {
        return new Response(JSON.stringify([{ outcome: 'duplicate', attempt_count: cur.attemptCount }]), {
          status: 200,
        });
      }
      if (cur && cur.reviewRequired && body.p_allow_quarantined_retry !== true) {
        return new Response(JSON.stringify([{ outcome: 'quarantined', attempt_count: cur.attemptCount }]), {
          status: 200,
        });
      }
      const nextCount = (cur?.attemptCount || 0) + 1;
      if (cur) {
        cur.status = 'processing';
        cur.attemptCount = nextCount;
      } else {
        webhooks.set(key, {
          provider: String(body.p_provider),
          eventId: String(body.p_event_id),
          eventType: body.p_event_type ? String(body.p_event_type) : null,
          status: 'processing',
          attemptCount: nextCount,
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          payload: (body.p_payload as Record<string, unknown>) || null,
        });
      }
      return new Response(JSON.stringify([{ outcome: 'claimed', attempt_count: nextCount }]), {
        status: 200,
      });
    }
    if (url.includes('/rest/v1/rpc/complete_webhook_processing')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const key = `${body.p_provider}:${body.p_event_id}`;
      const cur = webhooks.get(key);
      if (cur) {
        const nowIso = new Date().toISOString();
        cur.status = 'processed';
        cur.reviewRequired = false;
        cur.processedAt = nowIso;
        cur.updatedAt = nowIso;
        if (body.p_resolved_action) {
          cur.resolvedAction = String(body.p_resolved_action);
          cur.resolvedAt = cur.resolvedAt || nowIso;
          if (body.p_actor_user_id) {
            cur.resolvedBy = String(body.p_actor_user_id);
          }
        }
      }
      return new Response(null, { status: 204 });
    }
    if (url.includes('/rest/v1/rpc/resolve_unresolved_webhook_event_atomic')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const key = `${body.p_provider}:${body.p_event_id}`;
      const cur = webhooks.get(key);
      if (!cur) {
        return new Response(JSON.stringify([{ ok: false, code: 'WEBHOOK_NOT_FOUND' }]), { status: 200 });
      }
      if (cur.status === 'processed') {
        return new Response(JSON.stringify([{ ok: false, code: 'ALREADY_RESOLVED' }]), { status: 200 });
      }
      const nowIso = new Date().toISOString();
      cur.status = 'processed';
      cur.reviewRequired = false;
      cur.resolvedAt = nowIso;
      cur.resolvedBy = body.p_actor_user_id ? String(body.p_actor_user_id) : null;
      cur.resolvedAction = body.p_action ? String(body.p_action) : null;
      cur.resolutionNotes = body.p_resolution_notes ? String(body.p_resolution_notes) : null;
      cur.processedAt = nowIso;
      cur.updatedAt = nowIso;
      return new Response(
        JSON.stringify([
          {
            ok: true,
            code: 'RESOLVED',
            status: 'processed',
            resolved_at: nowIso,
            resolved_action: cur.resolvedAction,
            order_number: cur.orderNumber || null,
          },
        ]),
        { status: 200 },
      );
    }
    if (url.includes('/rest/v1/rpc/apply_webhook_payment_transition_atomic')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const ord = orders.find((o) => o.orderNumber === body.p_order_number);
      if (!ord) {
        return new Response(JSON.stringify([{ ok: false, code: 'ORDER_NOT_FOUND', applied: false }]), {
          status: 200,
        });
      }
      if (body.p_action === 'captured') {
        ord.paymentStatus = 'paid';
        ord.status = 'confirmed_live';
        if (ord.fulfillmentStatus === 'pending') ord.fulfillmentStatus = 'confirmed';
        if (body.p_gateway_payment_id) ord.gatewayPaymentId = String(body.p_gateway_payment_id);
      } else if (body.p_action === 'failed' && ord.paymentStatus === 'pending') {
        ord.paymentStatus = 'failed';
      }
      return new Response(
        JSON.stringify([
          {
            ok: true,
            code: 'APPLIED',
            applied: true,
            order_id: ord.id || `ord-uuid-${ord.orderNumber}`,
            order_number: ord.orderNumber,
            payment_status: ord.paymentStatus,
            order_status: ord.status,
            fulfillment_status: ord.fulfillmentStatus,
            gateway_payment_id: ord.gatewayPaymentId,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify([]), { status: 200 });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  resetRuntimeState();
});

describe('F3 — Global cross-order (provider, gatewayRefundId) collision protection', () => {
  it('quarantines cross-order gateway_refund_id webhook collisions without mutating either order', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-F3-ORDER-A',
        gatewayOrderId: 'order_rzp_f3_a',
        gatewayPaymentId: 'pay_rzp_f3_a',
        paymentStatus: 'partially_refunded',
        refundedINR: 200,
        refundedSubunits: 20000,
      }),
      makeStoredOrder({
        orderNumber: 'MKT-F3-ORDER-B',
        gatewayOrderId: 'order_rzp_f3_b',
        gatewayPaymentId: 'pay_rzp_f3_b',
        paymentStatus: 'paid',
        refundedINR: 0,
        refundedSubunits: 0,
      }),
    );

    runtimeState.orderRefunds.push({
      id: 'rfnd-row-a-1',
      orderNumber: 'MKT-F3-ORDER-A',
      provider: 'razorpay',
      gatewayRefundId: 'rfnd_shared_collision_1',
      amountINR: 200,
      refundCurrency: 'INR',
      refundAmountSubunits: 20000,
      idempotencyKey: 'admin:f3:a:1',
      reason: 'Order A refund',
      status: 'processed',
      errorMessage: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const res = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_shared_collision_1',
              payment_id: 'pay_rzp_f3_b',
              amount: 20000,
              currency: 'INR',
            },
          },
          payment: {
            entity: {
              id: 'pay_rzp_f3_b',
              order_id: 'order_rzp_f3_b',
            },
          },
        },
      },
      'evt_rzp_f3_collision_b',
    );

    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.quarantined).toBe(true);
    expect(body.reason).toBe('CROSS_ORDER_GATEWAY_REFUND_CONFLICT');

    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-F3-ORDER-A')?.refundedINR).toBe(200);
    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-F3-ORDER-B')?.refundedINR).toBe(0);
    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-F3-ORDER-B')?.paymentStatus).toBe('paid');
    expect(runtimeState.orderRefunds.filter((r) => r.orderNumber === 'MKT-F3-ORDER-B')).toHaveLength(0);

    const wh = runtimeState.webhookEvents.get('razorpay:evt_rzp_f3_collision_b');
    expect(wh?.status).toBe('unresolved');
    expect(wh?.reviewRequired).toBe(true);
    expect(wh?.quarantineReason).toBe('CROSS_ORDER_GATEWAY_REFUND_CONFLICT');
  });
});

describe('F4 — Exact 2-decimal sub-rupee refund precision & non-fabrication', () => {
  it('processes sub-rupee admin refunds accurately (40 paise -> 0.4 INR) and rejects < 0.01 INR without rounding up to 1', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://f4-admin.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-role-secret',
    });
    const adminToken = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'staff@mktraders.in');

    const orders = [
      makeStoredOrder({
        orderNumber: 'MKT-F4-ADMIN-PAISE',
        gatewayOrderId: 'order_rzp_f4_admin',
        gatewayPaymentId: 'pay_rzp_f4_admin',
        totalINR: 1000,
        refundedINR: 0,
      }),
    ];

    let refundCallSeq = 0;
    createSupabaseBackendMock({
      role: 'super_admin',
      orders,
      onExternalFetch: async (url, init) => {
        if (url.includes('api.razorpay.com/v1/payments/pay_rzp_f4_admin/refund')) {
          refundCallSeq += 1;
          const reqBody = JSON.parse(String(init?.body || '{}')) as { amount?: number };
          return new Response(
            JSON.stringify({
              id: `rfnd_rzp_f4_${refundCallSeq}`,
              amount: reqBody.amount ?? 40,
              currency: 'INR',
              status: 'processed',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return null;
      },
    });

    // Sub-0.01 INR rejected cleanly without ₹1 fabrication
    const tooTinyRes = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-F4-ADMIN-PAISE/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          amountINR: 0.004,
          reason: 'Sub-paisa invalid test',
          idempotencyKey: 'f4-tiny-invalid-1',
        }),
      }),
      env,
      '/api/admin/orders/MKT-F4-ADMIN-PAISE/refund',
    );
    expect(tooTinyRes?.status).toBe(400);

    // 40 paise refund -> exact 0.4 INR
    const okRes = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-F4-ADMIN-PAISE/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          amountSubunits: 40,
          currency: 'INR',
          reason: 'Exact 40 paise fee adjustment',
          idempotencyKey: 'f4-40paise-1',
        }),
      }),
      env,
      '/api/admin/orders/MKT-F4-ADMIN-PAISE/refund',
    );
    expect(okRes?.status).toBe(200);
    const okBody = (await okRes!.json()) as {
      refund: { amountINR: number; refundAmountSubunits: number };
      order: { refundedINR: number; refundedSubunits: number; paymentStatus: string };
    };
    expect(okBody.refund.amountINR).toBe(0.4);
    expect(okBody.refund.refundAmountSubunits).toBe(40);
    expect(okBody.order.refundedINR).toBe(0.4);
    expect(okBody.order.refundedSubunits).toBe(40);
    expect(okBody.order.paymentStatus).toBe('partially_refunded');

    // Second 60 paise refund -> cumulative 1.00 INR
    const okRes2 = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-F4-ADMIN-PAISE/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          amountSubunits: 60,
          currency: 'INR',
          reason: 'Second 60 paise adjustment',
          idempotencyKey: 'f4-60paise-2',
        }),
      }),
      env,
      '/api/admin/orders/MKT-F4-ADMIN-PAISE/refund',
    );
    expect(okRes2?.status).toBe(200);
    const okBody2 = (await okRes2!.json()) as {
      order: { refundedINR: number; refundedSubunits: number };
    };
    expect(okBody2.order.refundedSubunits).toBe(100);
    expect(okBody2.order.refundedINR).toBe(1);
  });
});

describe('F5 — Admin unresolved/quarantined webhook queue, RBAC, manual retry/resolve & cron exclusion', () => {
  it('excludes review_required quarantined webhooks from reconcilePendingPayments auto-replay', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-F5-QUARANTINE-SKIP',
        gatewayOrderId: 'order_rzp_f5_skip',
        gatewayPaymentId: 'pay_rzp_f5_skip',
        paymentStatus: 'pending',
      }),
    );

    runtimeState.webhookEvents.set('razorpay:evt_quarantined_1', {
      provider: 'razorpay',
      eventId: 'evt_quarantined_1',
      eventType: 'payment.captured',
      status: 'unresolved',
      attemptCount: 1,
      reviewRequired: true,
      quarantineReason: 'WEBHOOK_CURRENCY_MISMATCH',
      lastError: 'Currency mismatch quarantined',
      nextRetryAt: new Date(Date.now() - 60_000).toISOString(),
      orderNumber: 'MKT-F5-QUARANTINE-SKIP',
      payload: {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_rzp_f5_skip',
              order_id: 'order_rzp_f5_skip',
              amount: 100000,
              currency: 'USD',
            },
          },
        },
      },
      startedAt: new Date().toISOString(),
      processedAt: null,
      updatedAt: new Date().toISOString(),
    });

    const summary = await reconcilePendingPayments(env);
    expect(summary.resolvedWebhooksCount || 0).toBe(0);
    const wh = runtimeState.webhookEvents.get('razorpay:evt_quarantined_1');
    expect(wh?.status).toBe('unresolved');
    expect(wh?.reviewRequired).toBe(true);
    expect(wh?.attemptCount).toBe(1);
  });

  it('enforces RBAC on list/retry/resolve endpoints and supports retry -> processed as well as dismiss/already-resolved guard', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://f5-rbac.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-role-secret',
    });
    const token = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'staff@mktraders.in');

    const dbOrders: StoredOrder[] = [];
    const dbWebhooks = new Map<string, WebhookProcessingRecord>([
      [
        'razorpay:evt_f5_retryable',
        {
          provider: 'razorpay',
          eventId: 'evt_f5_retryable',
          eventType: 'payment.captured',
          status: 'unresolved',
          attemptCount: 1,
          reviewRequired: true,
          quarantineReason: 'DEFERRED_MANUAL_CHECK',
          lastError: 'Order initially missing',
          nextRetryAt: new Date(Date.now() + 300_000).toISOString(),
          orderNumber: 'MKT-F5-RETRY-ORD',
          payload: {
            event: 'payment.captured',
            payload: {
              payment: {
                entity: {
                  id: 'pay_rzp_f5_retry',
                  order_id: 'order_rzp_f5_retry',
                  amount: 100000,
                  currency: 'INR',
                },
              },
            },
          },
          startedAt: new Date().toISOString(),
          processedAt: null,
          updatedAt: new Date().toISOString(),
        },
      ],
      [
        'stripe:evt_f5_dismiss',
        {
          provider: 'stripe',
          eventId: 'evt_f5_dismiss',
          eventType: 'refund.updated',
          status: 'unresolved',
          attemptCount: 1,
          reviewRequired: true,
          quarantineReason: 'MALFORMED_WEBHOOK_AMOUNT',
          lastError: 'Invalid negative refund amount',
          nextRetryAt: null,
          orderNumber: 'MKT-F5-DISMISS-ORD',
          payload: { id: 'evt_f5_dismiss', type: 'refund.updated' },
          startedAt: new Date().toISOString(),
          processedAt: null,
          updatedAt: new Date().toISOString(),
        },
      ],
    ]);

    // 1. Unauthenticated GET -> 401
    const unauthRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/admin/payments/unresolved-webhooks'),
      env,
      '/api/admin/payments/unresolved-webhooks',
    );
    expect(unauthRes?.status).toBe(401);

    // 2. Non-admin customer GET -> 403
    createSupabaseBackendMock({ role: 'customer', orders: dbOrders, webhooks: dbWebhooks });
    const custRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/admin/payments/unresolved-webhooks', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      '/api/admin/payments/unresolved-webhooks',
    );
    expect(custRes?.status).toBe(403);
    vi.restoreAllMocks();

    // 3. Super admin GET action_required -> lists both items
    createSupabaseBackendMock({ role: 'super_admin', orders: dbOrders, webhooks: dbWebhooks });
    const listRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/admin/payments/unresolved-webhooks?queue=action_required', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      '/api/admin/payments/unresolved-webhooks',
    );
    expect(listRes?.status).toBe(200);
    const listBody = (await listRes!.json()) as { items: Array<{ eventId: string }> };
    expect(listBody.items.map((i) => i.eventId).sort()).toEqual([
      'evt_f5_dismiss',
      'evt_f5_retryable',
    ]);

    // 4. Order appears and admin retries evt_f5_retryable -> processed
    dbOrders.push(
      makeStoredOrder({
        orderNumber: 'MKT-F5-RETRY-ORD',
        gatewayOrderId: 'order_rzp_f5_retry',
        gatewayPaymentId: null,
        paymentStatus: 'pending',
        fulfillmentStatus: 'pending',
      }),
    );

    const retryRes = await handlePaymentRoutes(
      new Request(
        'https://mktraders.in/api/admin/payments/unresolved-webhooks/razorpay/evt_f5_retryable/retry',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        },
      ),
      env,
      '/api/admin/payments/unresolved-webhooks/razorpay/evt_f5_retryable/retry',
    );
    expect(retryRes?.status).toBe(200);
    const retryBody = (await retryRes!.json()) as { ok: boolean; kind: string };
    expect(retryBody.ok).toBe(true);
    expect(retryBody.kind).toBe('processed');
    expect(dbWebhooks.get('razorpay:evt_f5_retryable')?.status).toBe('processed');
    expect(dbOrders.find((o) => o.orderNumber === 'MKT-F5-RETRY-ORD')?.paymentStatus).toBe('paid');

    // 5. Dismiss evt_f5_dismiss cleanly with notes
    const dismissRes = await handlePaymentRoutes(
      new Request(
        'https://mktraders.in/api/admin/payments/unresolved-webhooks/stripe/evt_f5_dismiss/resolve',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'dismiss',
            resolutionNotes: 'Confirmed sandbox test corruption; safe to discard.',
          }),
        },
      ),
      env,
      '/api/admin/payments/unresolved-webhooks/stripe/evt_f5_dismiss/resolve',
    );
    expect(dismissRes?.status).toBe(200);
    const dismissBody = (await dismissRes!.json()) as {
      ok: boolean;
      status: string;
      resolvedAction: string;
    };
    expect(dismissBody.ok).toBe(true);
    expect(dismissBody.status).toBe('processed');
    expect(dismissBody.resolvedAction).toBe('dismiss');
    expect(dbWebhooks.get('stripe:evt_f5_dismiss')?.reviewRequired).toBe(false);

    // 6. Re-resolving already processed event -> 409 ALREADY_RESOLVED
    const repeatResolve = await handlePaymentRoutes(
      new Request(
        'https://mktraders.in/api/admin/payments/unresolved-webhooks/stripe/evt_f5_dismiss/resolve',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action: 'mark_resolved' }),
        },
      ),
      env,
      '/api/admin/payments/unresolved-webhooks/stripe/evt_f5_dismiss/resolve',
    );
    expect(repeatResolve?.status).toBe(409);

    // 7. Queue filtering reflects resolution
    const resolvedListRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/admin/payments/unresolved-webhooks?queue=resolved', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      '/api/admin/payments/unresolved-webhooks',
    );
    const resolvedListBody = (await resolvedListRes!.json()) as { items: Array<{ eventId: string }> };
    expect(resolvedListBody.items.map((i) => i.eventId).sort()).toEqual([
      'evt_f5_dismiss',
      'evt_f5_retryable',
    ]);

    const actionListRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/admin/payments/unresolved-webhooks?queue=action_required', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      '/api/admin/payments/unresolved-webhooks',
    );
    const actionListBody = (await actionListRes!.json()) as { items: Array<{ eventId: string }> };
    expect(actionListBody.items).toHaveLength(0);
  });
});

describe('F6 — Strict provider amount parsing, pre-response durable quarantine & fail-closed 503', () => {
  it('validates provider amounts strictly across integer minor-unit and major-decimal providers', () => {
    expect(parseProviderAmountStrict({ rawAmount: 1000, rawCurrency: 'INR', unitMode: 'subunits', required: true }).ok).toBe(true);
    expect(parseProviderAmountStrict({ rawAmount: 0, rawCurrency: 'INR', unitMode: 'subunits', required: true }).ok).toBe(true);
    expect(parseProviderAmountStrict({ rawAmount: -10, rawCurrency: 'INR', unitMode: 'subunits', required: true }).ok).toBe(false);
    expect(parseProviderAmountStrict({ rawAmount: 12.5, rawCurrency: 'INR', unitMode: 'subunits', required: true }).ok).toBe(false);
    expect(parseProviderAmountStrict({ rawAmount: 'NaN', rawCurrency: 'INR', unitMode: 'subunits', required: true }).ok).toBe(false);
    expect(parseProviderAmountStrict({ rawAmount: 'not-a-number', rawCurrency: 'INR', unitMode: 'subunits', required: true }).ok).toBe(false);

    const usdOk = parseProviderAmountStrict({ rawAmount: '12.34', rawCurrency: 'USD', unitMode: 'major', required: true });
    expect(usdOk.ok).toBe(true);
    expect(usdOk.subunits).toBe(1234);

    // Excess fractional digits beyond currency minorUnitExponent (USD 12.345 or JPY 100.5) rejected
    expect(parseProviderAmountStrict({ rawAmount: '12.345', rawCurrency: 'USD', unitMode: 'major', required: true }).ok).toBe(false);
    expect(parseProviderAmountStrict({ rawAmount: '100.5', rawCurrency: 'JPY', unitMode: 'major', required: true }).ok).toBe(false);
    expect(parseProviderAmountStrict({ rawAmount: '100', rawCurrency: 'JPY', unitMode: 'major', required: true }).ok).toBe(true);
    // Unsupported currency rejected
    expect(parseProviderAmountStrict({ rawAmount: '100.00', rawCurrency: 'ZZZ', unitMode: 'major', required: true }).ok).toBe(false);
    // KWD allows 3 decimals
    const kwdOk = parseProviderAmountStrict({ rawAmount: '1.235', rawCurrency: 'KWD', unitMode: 'major', required: true });
    expect(kwdOk.ok).toBe(true);
    expect(kwdOk.subunits).toBe(1235);
  });

  it('durably quarantines malformed refund amounts instead of dropping them cleanly as 200', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-F6-MALFORMED-CF',
        paymentMethod: 'cashfree',
        paymentProvider: 'cashfree',
        gatewayOrderId: 'MKT-F6-MALFORMED-CF',
        gatewayPaymentId: 'cf_pay_f6_1',
      }),
    );

    const res = await sendSignedCashfreeWebhook(env, {
      type: 'REFUND_STATUS_WEBHOOK',
      event_time: new Date().toISOString(),
      data: {
        refund: {
          order_id: 'MKT-F6-MALFORMED-CF',
          cf_refund_id: 'cf_rfnd_bad_amt',
          refund_amount: 'abc-corrupt',
          refund_currency: 'INR',
          refund_status: 'SUCCESS',
        },
      },
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.quarantined).toBe(true);
    expect(body.reason).toBe('MALFORMED_WEBHOOK_AMOUNT');

    const whEntries = Array.from(runtimeState.webhookEvents.values());
    expect(whEntries).toHaveLength(1);
    expect(whEntries[0].status).toBe('unresolved');
    expect(whEntries[0].reviewRequired).toBe(true);
    expect(whEntries[0].quarantineReason).toBe('MALFORMED_WEBHOOK_AMOUNT');
  });

  it('fails closed with HTTP 503 if durable DB quarantine persistence fails', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://f6-failclosed.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-role-secret',
    });

    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/rest/v1/rpc/begin_webhook_processing')) {
        return new Response(JSON.stringify([{ outcome: 'claimed', attempt_count: 1 }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/orders')) {
        return new Response(
          JSON.stringify([
            {
              id: 'ord-uuid-1',
              order_number: 'MKT-F6-DB-503',
              payment_method: 'razorpay',
              payment_provider: 'razorpay',
              payment_status: 'pending',
              fulfillment_status: 'pending',
              gateway_order_id: 'order_rzp_f6_503',
              gateway_payment_id: null,
              currency: 'INR',
              provider_currency: 'INR',
              provider_amount_subunits: 100000,
              total_inr: 1000,
              payload: makeStoredOrder({
                orderNumber: 'MKT-F6-DB-503',
                gatewayOrderId: 'order_rzp_f6_503',
                paymentStatus: 'pending',
              }),
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/rpc/quarantine_webhook_processing')) {
        return new Response(JSON.stringify({ message: 'connection lost' }), { status: 500 });
      }
      if (url.includes('/rest/v1/rpc/defer_webhook_processing')) {
        return new Response(JSON.stringify({ message: 'connection lost' }), { status: 500 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const res = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_rzp_f6_badcurr',
              order_id: 'order_rzp_f6_503',
              amount: 100000,
              currency: 'USD',
            },
          },
        },
      },
      'evt_rzp_f6_503',
    );

    expect(spy).toHaveBeenCalled();
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe('WEBHOOK_QUARANTINE_PERSIST_FAILED');
  });
});

describe('F7 — Cashfree capture validation, captured payment currency enforcement & currency-scoped refund totals', () => {
  it('rejects and quarantines Cashfree PAYMENT_SUCCESS_WEBHOOK with mismatched currency or amount', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-F7-CF-CAPTURE',
        paymentMethod: 'cashfree',
        paymentProvider: 'cashfree',
        paymentStatus: 'pending',
        fulfillmentStatus: 'pending',
        gatewayOrderId: 'MKT-F7-CF-CAPTURE',
        gatewayPaymentId: null,
        currency: 'INR',
        providerCurrency: 'INR',
        providerAmountSubunits: 100000,
        totalINR: 1000,
      }),
    );

    const badCurrRes = await sendSignedCashfreeWebhook(env, {
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      event_time: new Date().toISOString(),
      data: {
        order: { order_id: 'MKT-F7-CF-CAPTURE', order_currency: 'USD' },
        payment: { cf_payment_id: 'cf_pay_f7_bad', payment_amount: 1000, payment_currency: 'USD' },
      },
    });
    expect(badCurrRes.status).toBe(400);
    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-F7-CF-CAPTURE')?.paymentStatus).toBe('pending');
    expect(
      Array.from(runtimeState.webhookEvents.values()).some(
        (w) => w.quarantineReason === 'WEBHOOK_CURRENCY_MISMATCH',
      ),
    ).toBe(true);

    const badAmtRes = await sendSignedCashfreeWebhook(env, {
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      event_time: new Date().toISOString(),
      data: {
        order: { order_id: 'MKT-F7-CF-CAPTURE', order_currency: 'INR' },
        payment: { cf_payment_id: 'cf_pay_f7_short', payment_amount: 500, payment_currency: 'INR' },
      },
    });
    expect(badAmtRes.status).toBe(400);
    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-F7-CF-CAPTURE')?.paymentStatus).toBe('pending');
    expect(
      Array.from(runtimeState.webhookEvents.values()).some(
        (w) => w.quarantineReason === 'WEBHOOK_AMOUNT_MISMATCH',
      ),
    ).toBe(true);
  });

  it('rejects PayPal/admin refunds when currency disagrees with order or captured payment ledger currency', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://f7-currency.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-role-secret',
    });
    const adminToken = makeFakeJwt('00000000-0000-0000-0000-000000000099', 'staff@mktraders.in');

    const orders = [
      makeStoredOrder({
        orderNumber: 'MKT-F7-USD-ORD',
        paymentMethod: 'paypal',
        paymentProvider: 'paypal',
        gatewayOrderId: 'pp_ord_f7_usd',
        gatewayPaymentId: 'pp_cap_f7_usd',
        currency: 'USD',
        presentmentCurrency: 'USD',
        presentmentAmountSubunits: 5000,
        providerCurrency: 'USD',
        providerAmountSubunits: 5000,
        totalINR: 4200,
      }),
    ];

    // 1. Admin refund with mismatched currency (EUR vs USD) -> 400 REFUND_CURRENCY_MISMATCH
    createSupabaseBackendMock({ role: 'super_admin', orders });
    const adminMismatch = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-F7-USD-ORD/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          amountSubunits: 1000,
          currency: 'EUR',
          reason: 'Currency mismatch check',
          idempotencyKey: 'f7-admin-mismatch-1',
        }),
      }),
      env,
      '/api/admin/orders/MKT-F7-USD-ORD/refund',
    );
    expect(adminMismatch?.status).toBe(400);
    const adminBody = (await adminMismatch!.json()) as { code?: string };
    expect(adminBody.code).toBe('REFUND_CURRENCY_MISMATCH');
    vi.restoreAllMocks();

    // 2. PayPal webhook refund arriving in EUR for a USD order -> quarantined 202
    const localEnv = makeEnv();
    runtimeState.orders.push(orders[0]);
    const ppMismatch = await sendVerifiedPayPalWebhook(localEnv, {
      id: 'WH-F7-PP-MISMATCH',
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource: {
        id: 'pp_rfnd_f7_eur',
        custom_id: 'MKT-F7-USD-ORD',
        amount: { currency_code: 'EUR', value: '10.00' },
        supplementary_data: { related_ids: { order_id: 'pp_ord_f7_usd' } },
      },
    });
    expect(ppMismatch.status).toBe(202);
    const ppBody = (await ppMismatch.json()) as { quarantined?: boolean; reason?: string };
    expect(ppBody.quarantined).toBe(true);
    expect(ppBody.reason).toBe('WEBHOOK_REFUND_CURRENCY_MISMATCH');
    expect(runtimeState.orders.find((o) => o.orderNumber === 'MKT-F7-USD-ORD')?.refundedINR).toBe(0);
  });

  it('filters cumulative refund subunits by expected order currency even if legacy mixed-currency rows exist', async () => {
    const env = makeEnv();
    runtimeState.orders.push(
      makeStoredOrder({
        orderNumber: 'MKT-F7-SCOPED-SUM',
        paymentMethod: 'stripe',
        paymentProvider: 'stripe',
        gatewayOrderId: 'pi_f7_scoped_1',
        gatewayPaymentId: 'pi_f7_scoped_1',
        currency: 'USD',
        presentmentCurrency: 'USD',
        presentmentAmountSubunits: 5000,
        providerCurrency: 'USD',
        providerAmountSubunits: 5000,
        totalINR: 4000,
      }),
    );

    runtimeState.orderRefunds.push({
      id: 'rfnd-legacy-inr',
      orderNumber: 'MKT-F7-SCOPED-SUM',
      provider: 'stripe',
      gatewayRefundId: 're_legacy_inr',
      amountINR: 100,
      refundCurrency: 'INR',
      refundAmountSubunits: 10000,
      idempotencyKey: 'legacy:1',
      reason: 'Legacy off-currency row',
      status: 'processed',
      errorMessage: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const res = await sendSignedStripeWebhook(env, {
      id: 'evt_stripe_f7_scoped',
      type: 'refund.updated',
      data: {
        object: {
          id: 're_f7_usd_1',
          payment_intent: 'pi_f7_scoped_1',
          amount: 1000,
          currency: 'usd',
          status: 'succeeded',
          metadata: { order_number: 'MKT-F7-SCOPED-SUM' },
        },
      },
    });
    expect(res.status).toBe(200);

    const ord = runtimeState.orders.find((o) => o.orderNumber === 'MKT-F7-SCOPED-SUM')!;
    expect(ord.refundedSubunits).toBe(1000);
    expect(ord.paymentStatus).toBe('partially_refunded');
  });
});

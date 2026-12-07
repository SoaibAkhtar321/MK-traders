import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hmacSha256Base64, hmacSha256Hex } from '../../worker/lib/crypto';
import {
  beginWebhookProcessing,
  completeWebhookProcessing,
  deferWebhookProcessing,
  failWebhookProcessing,
  quarantineWebhookProcessing,
  runtimeState,
} from '../../worker/lib/state';
import { handlePaymentRoutes } from '../../worker/modules/payments';
import type { Env } from '../../worker/types';

function makeLocalEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    SESSION_SECRET: 'p9-test-session-secret-0123456789',
    RAZORPAY_KEY_ID: 'rzp_test_p9',
    RAZORPAY_KEY_SECRET: 'rzp_sec_p9',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_secret_p9',
    STRIPE_SECRET_KEY: 'sk_test_p9',
    STRIPE_WEBHOOK_SECRET: 'whsec_p9_test_secret',
    CASHFREE_CLIENT_ID: 'cf_id_p9',
    CASHFREE_CLIENT_SECRET: 'cf_sec_p9',
    CASHFREE_WEBHOOK_SECRET: 'cf_wh_secret_p9',
    PAYPAL_CLIENT_ID: 'pp_client_p9',
    PAYPAL_CLIENT_SECRET: 'pp_secret_p9',
    PAYPAL_WEBHOOK_ID: 'WH-P9-TEST-ID',
    PAYPAL_ENV: 'sandbox',
    ...overrides,
  };
}

function resetState() {
  runtimeState.orders = [];
  runtimeState.orderEvents = [];
  runtimeState.auditLogs = [];
  runtimeState.paymentLedger = [];
  runtimeState.paymentDisputes = [];
  runtimeState.orderRefunds = [];
  runtimeState.providerRefundLedger = [];
  runtimeState.financialReconciliationRecords = [];
  runtimeState.stockReservations.clear();
  runtimeState.pendingPayments.clear();
  runtimeState.processedWebhookIds.clear();
  runtimeState.webhookEvents.clear();
  runtimeState.pushOutbox = [];
}

function seedOrder(overrides: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  const order = {
    id: `ord_id_${Math.random().toString(16).slice(2, 10)}`,
    orderNumber: 'ORD-P9-100',
    status: 'pending_payment',
    paymentMethod: 'card',
    paymentProvider: 'razorpay',
    paymentStatus: 'pending',
    fulfillmentStatus: 'pending',
    disputeStatus: 'none',
    currency: 'INR',
    providerCurrency: 'INR',
    providerAmountSubunits: 50000,
    subtotalINR: 500,
    totalINR: 500,
    refundedINR: 0,
    refundedSubunits: 0,
    gatewayOrderId: 'order_rzp_p9_100',
    gatewayPaymentId: null as string | null,
    transactionRef: null as string | null,
    userId: 'user_p9_1',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  runtimeState.orders.push(order);
  return order;
}

async function sendRazorpayWebhook(
  env: Env,
  payload: Record<string, unknown>,
  opts?: { eventId?: string; signature?: string },
): Promise<Response> {
  const raw = JSON.stringify(payload);
  const sig = opts?.signature ?? (await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, raw));
  const req = new Request('https://mktraders.in/api/payments/webhook/razorpay', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-razorpay-signature': sig,
      ...(opts?.eventId ? { 'x-razorpay-event-id': opts.eventId } : {}),
    },
    body: raw,
  });
  return (await handlePaymentRoutes(req, env, '/api/payments/webhook/razorpay'))!;
}

async function sendStripeWebhook(
  env: Env,
  payload: Record<string, unknown>,
  opts?: { timestampSec?: number; signatureHeader?: string },
): Promise<Response> {
  const raw = JSON.stringify(payload);
  const ts = String(opts?.timestampSec ?? Math.floor(Date.now() / 1000));
  const v1 = await hmacSha256Hex(env.STRIPE_WEBHOOK_SECRET!, `${ts}.${raw}`);
  const req = new Request('https://mktraders.in/api/payments/webhook/stripe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'stripe-signature': opts?.signatureHeader ?? `t=${ts},v1=${v1}`,
    },
    body: raw,
  });
  return (await handlePaymentRoutes(req, env, '/api/payments/webhook/stripe'))!;
}

async function sendCashfreeWebhook(
  env: Env,
  payload: Record<string, unknown>,
  opts?: { timestampMs?: string; signature?: string; idempotencyKey?: string },
): Promise<Response> {
  const raw = JSON.stringify(payload);
  const ts = opts?.timestampMs ?? String(Date.now());
  const sig = opts?.signature ?? (await hmacSha256Base64(env.CASHFREE_WEBHOOK_SECRET!, `${ts}${raw}`));
  const req = new Request('https://mktraders.in/api/payments/webhook/cashfree', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-webhook-timestamp': ts,
      'x-webhook-signature': sig,
      ...(opts?.idempotencyKey ? { 'x-idempotency-key': opts.idempotencyKey } : {}),
    },
    body: raw,
  });
  return (await handlePaymentRoutes(req, env, '/api/payments/webhook/cashfree'))!;
}

async function sendPayPalWebhook(
  env: Env,
  payload: Record<string, unknown>,
  opts?: { certUrl?: string; transmissionTime?: string; transmissionSig?: string },
): Promise<Response> {
  const raw = JSON.stringify(payload);
  const req = new Request('https://mktraders.in/api/payments/webhook/paypal', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'paypal-transmission-id': 'tx-p9-1',
      'paypal-transmission-time': opts?.transmissionTime ?? new Date().toISOString(),
      'paypal-cert-url': opts?.certUrl ?? 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-P9',
      'paypal-auth-algo': 'SHA256withRSA',
      'paypal-transmission-sig': opts?.transmissionSig ?? 'valid_sig_p9',
    },
    body: raw,
  });
  return (await handlePaymentRoutes(req, env, '/api/payments/webhook/paypal'))!;
}

describe('Phase 9 — Payment & Refund Webhook Conflict Remediation', () => {
  beforeEach(() => {
    resetState();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ---------------------------------------------------------------------------
  // 1. Migration 0031 static security & structural contract
  // ---------------------------------------------------------------------------
  describe('Migration 0031 contract', () => {
    const sql = readFileSync(
      join(process.cwd(), 'supabase/migrations/0031_remediate_payment_and_refund_webhook_conflicts.sql'),
      'utf8',
    );

    it('uses SECURITY DEFINER + SET search_path = public, pg_temp and service_role-only grants', () => {
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.begin_webhook_processing');
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fail_webhook_processing');
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.apply_webhook_payment_transition_atomic');
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.apply_webhook_dispute_transition_atomic');
      expect(sql).toContain('SET search_path = public, pg_temp');
      expect(sql).not.toMatch(/SET search_path = public\s*$/m);
      expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.apply_webhook_payment_transition_atomic');
      expect(sql).toContain('FROM PUBLIC, anon, authenticated');
      expect(sql).not.toMatch(/\b(float4|float8|double precision|real)\b/i);
      expect(sql).not.toMatch(/\bDROP TABLE\b/i);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Signature verification & replay/header hardening across all 4 providers
  // ---------------------------------------------------------------------------
  describe('Webhook signature & replay verification', () => {
    it('rejects invalid Razorpay HMAC signatures with 401 before mutating state', async () => {
      const env = makeLocalEnv();
      seedOrder();
      const res = await sendRazorpayWebhook(
        env,
        {
          event: 'payment.captured',
          payload: {
            payment: {
              entity: { id: 'pay_bad_sig', order_id: 'order_rzp_p9_100', amount: 50000, currency: 'INR' },
            },
          },
        },
        { eventId: 'evt_bad_rzp', signature: '0'.repeat(64) },
      );
      expect(res.status).toBe(401);
      expect(runtimeState.orders[0].paymentStatus).toBe('pending');
      expect(runtimeState.webhookEvents.size).toBe(0);
    });

    it('rejects expired and tampered Stripe signatures with 401', async () => {
      const env = makeLocalEnv();
      seedOrder({ paymentProvider: 'stripe', gatewayOrderId: 'pi_p9_1' });
      const payload = {
        id: 'evt_str_expired',
        type: 'payment_intent.succeeded',
        data: { object: { id: 'pi_p9_1', amount: 50000, currency: 'inr' } },
      };

      const expiredRes = await sendStripeWebhook(env, payload, {
        timestampSec: Math.floor(Date.now() / 1000) - 600,
      });
      expect(expiredRes.status).toBe(401);

      const badSigRes = await sendStripeWebhook(env, payload, {
        signatureHeader: `t=${Math.floor(Date.now() / 1000)},v1=${'a'.repeat(64)}`,
      });
      expect(badSigRes.status).toBe(401);
      expect(runtimeState.orders[0].paymentStatus).toBe('pending');
    });

    it('rejects expired and invalid Cashfree webhook signatures with 401', async () => {
      const env = makeLocalEnv();
      seedOrder({ paymentProvider: 'cashfree', gatewayOrderId: 'ORD-P9-100' });
      const payload = {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: { order_id: 'ORD-P9-100', order_amount: 500, order_currency: 'INR' },
          payment: { cf_payment_id: 'cf_pay_1', payment_amount: 500, payment_currency: 'INR' },
        },
      };

      const expiredRes = await sendCashfreeWebhook(env, payload, {
        timestampMs: String(Date.now() - 400_000),
      });
      expect(expiredRes.status).toBe(401);

      const badSigRes = await sendCashfreeWebhook(env, payload, { signature: 'invalid_base64==' });
      expect(badSigRes.status).toBe(401);
      expect(runtimeState.orders[0].paymentStatus).toBe('pending');
    });

    it('rejects untrusted PayPal cert_url, expired transmission-time, and FAILURE verify status with 401', async () => {
      const env = makeLocalEnv();
      seedOrder({ paymentProvider: 'paypal', gatewayOrderId: 'PP-ORD-1', providerCurrency: 'USD', providerAmountSubunits: 1000 });
      const payload = {
        id: 'WH-PP-BAD-1',
        event_type: 'PAYMENT.CAPTURE.COMPLETED',
        resource: {
          id: 'CAP-1',
          custom_id: 'ORD-P9-100',
          supplementary_data: { related_ids: { order_id: 'PP-ORD-1' } },
          amount: { currency_code: 'USD', value: '10.00' },
        },
      };

      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const spoofedCertRes = await sendPayPalWebhook(env, payload, {
        certUrl: 'https://attacker.example.com/paypal-cert.pem',
      });
      expect(spoofedCertRes.status).toBe(401);
      expect(fetchSpy).not.toHaveBeenCalled();

      const httpCertRes = await sendPayPalWebhook(env, payload, {
        certUrl: 'http://api.paypal.com/cert.pem',
      });
      expect(httpCertRes.status).toBe(401);
      expect(fetchSpy).not.toHaveBeenCalled();

      const expiredTimeRes = await sendPayPalWebhook(env, payload, {
        transmissionTime: new Date(Date.now() - 600_000).toISOString(),
      });
      expect(expiredTimeRes.status).toBe(401);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Upstream verification returns FAILURE -> 401
      fetchSpy.mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/v1/oauth2/token')) {
          return new Response(JSON.stringify({ access_token: 'tok_p9', expires_in: 300 }), { status: 200 });
        }
        return new Response(JSON.stringify({ verification_status: 'FAILURE' }), { status: 200 });
      });

      const failedVerifyRes = await sendPayPalWebhook(env, payload);
      expect(failedVerifyRes.status).toBe(401);
      expect(runtimeState.orders[0].paymentStatus).toBe('pending');
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Duplicate events & Cashfree retry timestamp deduplication
  // ---------------------------------------------------------------------------
  describe('Durable event-level idempotency & duplicate delivery', () => {
    it('deduplicates Cashfree gateway retries even when x-webhook-timestamp changes', async () => {
      const env = makeLocalEnv();
      seedOrder({
        orderNumber: 'ORD-P9-CF-1',
        paymentProvider: 'cashfree',
        gatewayOrderId: 'ORD-P9-CF-1',
      });
      const payload = {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: { order_id: 'ORD-P9-CF-1', order_amount: 500, order_currency: 'INR' },
          payment: { cf_payment_id: 'cf_pay_dedup_1', payment_amount: 500, payment_currency: 'INR' },
        },
      };

      const ts1 = String(Date.now() - 2000);
      const ts2 = String(Date.now());

      const first = await sendCashfreeWebhook(env, payload, { timestampMs: ts1 });
      expect(first.status).toBe(200);
      expect(runtimeState.orders[0].paymentStatus).toBe('paid');
      const eventsAfterFirst = runtimeState.orderEvents.length;

      // Second delivery with DIFFERENT x-webhook-timestamp and newly computed signature
      const second = await sendCashfreeWebhook(env, payload, { timestampMs: ts2 });
      expect(second.status).toBe(200);
      const secondBody = (await second.json()) as { duplicate?: boolean };
      expect(secondBody.duplicate).toBe(true);
      expect(runtimeState.orderEvents.length).toBe(eventsAfterFirst);
    });

    it('prevents duplicate order events and side effects when two distinct event IDs deliver the same capture', async () => {
      const env = makeLocalEnv();
      seedOrder({ orderNumber: 'ORD-P9-DUP-CAP', gatewayOrderId: 'order_rzp_dup' });
      const payload = {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: { id: 'pay_dup_same', order_id: 'order_rzp_dup', amount: 50000, currency: 'INR' },
          },
        },
      };

      const r1 = await sendRazorpayWebhook(env, payload, { eventId: 'evt_cap_1' });
      expect(r1.status).toBe(200);
      const eventCountAfterFirst = runtimeState.orderEvents.length;

      const r2 = await sendRazorpayWebhook(env, payload, { eventId: 'evt_cap_2' });
      expect(r2.status).toBe(200);
      expect(runtimeState.orders[0].paymentStatus).toBe('paid');
      expect(runtimeState.orders[0].gatewayPaymentId).toBe('pay_dup_same');
      expect(runtimeState.orderEvents.length).toBe(eventCountAfterFirst);
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Concurrent delivery protection
  // ---------------------------------------------------------------------------
  describe('Concurrent webhook delivery', () => {
    it('allows only one worker to process identical concurrent events while the other gets 409 or duplicate', async () => {
      const env = makeLocalEnv();
      seedOrder({ orderNumber: 'ORD-P9-CONC', gatewayOrderId: 'order_rzp_conc' });
      const payload = {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: { id: 'pay_conc_1', order_id: 'order_rzp_conc', amount: 50000, currency: 'INR' },
          },
        },
      };

      const [resA, resB] = await Promise.all([
        sendRazorpayWebhook(env, payload, { eventId: 'evt_conc_same' }),
        sendRazorpayWebhook(env, payload, { eventId: 'evt_conc_same' }),
      ]);

      const statuses = [resA.status, resB.status].sort();
      expect(statuses[0]).toBe(200);
      expect([200, 409]).toContain(statuses[1]);
      expect(runtimeState.orders[0].paymentStatus).toBe('paid');
      expect(runtimeState.orderEvents.filter((e) => e.eventType === 'webhook_payment_captured')).toHaveLength(1);
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Out-of-order events (payments & disputes)
  // ---------------------------------------------------------------------------
  describe('Out-of-order payment and dispute webhook events', () => {
    it('ignores late payment.failed and payment.authorized arriving after payment.captured', async () => {
      const env = makeLocalEnv();
      seedOrder({ orderNumber: 'ORD-P9-OOO', gatewayOrderId: 'order_rzp_ooo' });

      const capRes = await sendRazorpayWebhook(
        env,
        {
          event: 'payment.captured',
          payload: {
            payment: {
              entity: { id: 'pay_ooo_1', order_id: 'order_rzp_ooo', amount: 50000, currency: 'INR' },
            },
          },
        },
        { eventId: 'evt_ooo_cap' },
      );
      expect(capRes.status).toBe(200);
      expect(runtimeState.orders[0].paymentStatus).toBe('paid');
      const eventsAfterCap = runtimeState.orderEvents.length;

      const lateFailRes = await sendRazorpayWebhook(
        env,
        {
          event: 'payment.failed',
          payload: {
            payment: {
              entity: {
                id: 'pay_ooo_1',
                order_id: 'order_rzp_ooo',
                amount: 50000,
                currency: 'INR',
                error_code: 'LATE_FAIL',
              },
            },
          },
        },
        { eventId: 'evt_ooo_fail' },
      );
      expect(lateFailRes.status).toBe(200);
      expect(runtimeState.orders[0].paymentStatus).toBe('paid');
      expect(runtimeState.paymentLedger[0].status).toBe('captured');
      expect(runtimeState.orderEvents.length).toBe(eventsAfterCap);

      const lateAuthRes = await sendRazorpayWebhook(
        env,
        {
          event: 'payment.authorized',
          payload: {
            payment: {
              entity: { id: 'pay_ooo_1', order_id: 'order_rzp_ooo', amount: 50000, currency: 'INR' },
            },
          },
        },
        { eventId: 'evt_ooo_auth' },
      );
      expect(lateAuthRes.status).toBe(200);
      expect(runtimeState.orders[0].paymentStatus).toBe('paid');
      expect(runtimeState.paymentLedger[0].status).toBe('captured');
    });

    it('prevents out-of-order dispute.created from regressing terminal dispute.won', async () => {
      const env = makeLocalEnv();
      seedOrder({
        orderNumber: 'ORD-P9-DISP',
        paymentStatus: 'paid',
        gatewayOrderId: 'order_rzp_disp',
        gatewayPaymentId: 'pay_disp_1',
      });

      const wonRes = await sendRazorpayWebhook(
        env,
        {
          event: 'payment.dispute.won',
          payload: {
            dispute: {
              entity: { id: 'disp_1', payment_id: 'pay_disp_1', amount: 50000, currency: 'INR' },
            },
          },
        },
        { eventId: 'evt_disp_won' },
      );
      expect(wonRes.status).toBe(200);
      expect(runtimeState.orders[0].disputeStatus).toBe('won');
      const eventsAfterWon = runtimeState.orderEvents.length;

      const lateCreatedRes = await sendRazorpayWebhook(
        env,
        {
          event: 'payment.dispute.created',
          payload: {
            dispute: {
              entity: { id: 'disp_1', payment_id: 'pay_disp_1', amount: 50000, currency: 'INR' },
            },
          },
        },
        { eventId: 'evt_disp_created_late' },
      );
      expect(lateCreatedRes.status).toBe(200);
      expect(runtimeState.orders[0].disputeStatus).toBe('won');
      expect(runtimeState.paymentDisputes[0].status).toBe('won');
      expect(runtimeState.orderEvents.length).toBe(eventsAfterWon);
    });
  });

  // ---------------------------------------------------------------------------
  // 6. Conflicting identifiers (event payload, payment ID, cross-order payment/dispute/refund)
  // ---------------------------------------------------------------------------
  describe('Conflicting webhook identifiers & durable audit evidence', () => {
    it('detects conflicting payload redelivered under an existing eventId without mutating processed state', async () => {
      const env = makeLocalEnv();
      seedOrder({ orderNumber: 'ORD-P9-PAYCONF', gatewayOrderId: 'order_rzp_pc' });

      const first = await sendRazorpayWebhook(
        env,
        {
          event: 'payment.captured',
          payload: {
            payment: {
              entity: { id: 'pay_pc_1', order_id: 'order_rzp_pc', amount: 50000, currency: 'INR' },
            },
          },
        },
        { eventId: 'evt_same_id_conflict' },
      );
      expect(first.status).toBe(200);

      // Same eventId, DIFFERENT payload body
      const conflicting = await sendRazorpayWebhook(
        env,
        {
          event: 'payment.captured',
          payload: {
            payment: {
              entity: { id: 'pay_pc_TAMPERED', order_id: 'order_rzp_pc', amount: 50000, currency: 'INR' },
            },
          },
        },
        { eventId: 'evt_same_id_conflict' },
      );
      expect(conflicting.status).toBe(202);
      const body = (await conflicting.json()) as { code?: string; conflict?: boolean };
      expect(body.conflict).toBe(true);
      expect(body.code).toBe('WEBHOOK_EVENT_PAYLOAD_CONFLICT');
      expect(runtimeState.orders[0].gatewayPaymentId).toBe('pay_pc_1');
      expect(
        runtimeState.financialReconciliationRecords.some(
          (r) => r.recordType === 'webhook_event_payload_conflict',
        ),
      ).toBe(true);
      expect(runtimeState.webhookEvents.get('razorpay:evt_same_id_conflict')?.status).toBe('processed');
    });

    it('quarantines conflicting gatewayPaymentId on an already-captured order and preserves original ID', async () => {
      const env = makeLocalEnv();
      seedOrder({
        orderNumber: 'ORD-P9-GWCONF',
        paymentStatus: 'paid',
        gatewayOrderId: 'order_rzp_gwc',
        gatewayPaymentId: 'pay_original_1',
      });

      const res = await sendRazorpayWebhook(
        env,
        {
          event: 'payment.captured',
          payload: {
            payment: {
              entity: { id: 'pay_conflicting_2', order_id: 'order_rzp_gwc', amount: 50000, currency: 'INR' },
            },
          },
        },
        { eventId: 'evt_gw_conflict' },
      );
      expect(res.status).toBe(202);
      expect(runtimeState.orders[0].gatewayPaymentId).toBe('pay_original_1');
      expect(runtimeState.webhookEvents.get('razorpay:evt_gw_conflict')?.quarantineReason).toBe(
        'CONFLICTING_GATEWAY_PAYMENT_ID',
      );
      expect(
        runtimeState.financialReconciliationRecords.some(
          (r) => r.recordType === 'webhook_payment_identifier_conflict',
        ),
      ).toBe(true);
    });

    it('quarantines cross-order gatewayPaymentId collision without mutating either order', async () => {
      const env = makeLocalEnv();
      seedOrder({
        orderNumber: 'ORD-P9-OWNER',
        paymentStatus: 'paid',
        gatewayOrderId: 'order_rzp_owner',
        gatewayPaymentId: 'pay_owned_by_a',
      });
      seedOrder({
        orderNumber: 'ORD-P9-VICTIM',
        paymentStatus: 'pending',
        gatewayOrderId: 'order_rzp_victim',
        gatewayPaymentId: null,
      });

      const res = await sendRazorpayWebhook(
        env,
        {
          event: 'payment.captured',
          payload: {
            payment: {
              entity: { id: 'pay_owned_by_a', order_id: 'order_rzp_victim', amount: 50000, currency: 'INR' },
            },
          },
        },
        { eventId: 'evt_cross_order_pay' },
      );
      expect(res.status).toBe(202);
      expect(runtimeState.orders[0].gatewayPaymentId).toBe('pay_owned_by_a');
      expect(runtimeState.orders[1].paymentStatus).toBe('pending');
      expect(runtimeState.orders[1].gatewayPaymentId).toBeNull();
      expect(runtimeState.webhookEvents.get('razorpay:evt_cross_order_pay')?.quarantineReason).toBe(
        'CROSS_ORDER_GATEWAY_PAYMENT_CONFLICT',
      );
      expect(
        runtimeState.financialReconciliationRecords.some(
          (r) =>
            r.recordType === 'cross_order_payment_conflict' &&
            r.orderNumber === 'ORD-P9-VICTIM' &&
            r.relatedOrderNumber === 'ORD-P9-OWNER',
        ),
      ).toBe(true);
    });

    it('quarantines cross-order gateway refund ID conflict end-to-end while preserving both orders', async () => {
      const env = makeLocalEnv();
      seedOrder({
        orderNumber: 'ORD-P9-REF-A',
        paymentStatus: 'paid',
        gatewayOrderId: 'order_rzp_ref_a',
        gatewayPaymentId: 'pay_ref_a',
      });
      seedOrder({
        orderNumber: 'ORD-P9-REF-B',
        paymentStatus: 'paid',
        gatewayOrderId: 'order_rzp_ref_b',
        gatewayPaymentId: 'pay_ref_b',
      });

      const firstRefund = await sendRazorpayWebhook(
        env,
        {
          event: 'refund.processed',
          payload: {
            payment: { entity: { id: 'pay_ref_a', order_id: 'order_rzp_ref_a' } },
            refund: { entity: { id: 'rfnd_p9_collide', amount: 10000, currency: 'INR' } },
          },
        },
        { eventId: 'evt_ref_a' },
      );
      expect(firstRefund.status).toBe(200);
      expect(runtimeState.orders[0].refundedINR).toBe(100);

      const crossOrderRefund = await sendRazorpayWebhook(
        env,
        {
          event: 'refund.processed',
          payload: {
            payment: { entity: { id: 'pay_ref_b', order_id: 'order_rzp_ref_b' } },
            refund: { entity: { id: 'rfnd_p9_collide', amount: 10000, currency: 'INR' } },
          },
        },
        { eventId: 'evt_ref_b_collide' },
      );
      expect(crossOrderRefund.status).toBe(202);
      expect(runtimeState.orders[1].refundedINR).toBe(0);
      expect(runtimeState.webhookEvents.get('razorpay:evt_ref_b_collide')?.quarantineReason).toBe(
        'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 7. Partial failures, terminal processed protection, and safe recovery
  // ---------------------------------------------------------------------------
  describe('Partial failures, terminal state immutability, and retry recovery', () => {
    it('prevents fail/defer/quarantine from reverting an already-processed webhook event', async () => {
      const env = makeLocalEnv();
      const begin = await beginWebhookProcessing(env, 'stripe', 'evt_term_1', 'payment_intent.succeeded', {
        id: 'evt_term_1',
      });
      expect(begin.outcome).toBe('claimed');
      expect(await completeWebhookProcessing(env, 'stripe', 'evt_term_1')).toBe(true);

      expect(await failWebhookProcessing(env, 'stripe', 'evt_term_1', 'late crash')).toBe(false);
      expect(await deferWebhookProcessing(env, 'stripe', 'evt_term_1', 'late defer')).toBe(false);
      expect(
        await quarantineWebhookProcessing(env, 'stripe', 'evt_term_1', 'LATE_Q', 'late quarantine'),
      ).toBe(false);

      const rec = runtimeState.webhookEvents.get('stripe:evt_term_1');
      expect(rec?.status).toBe('processed');
      expect(rec?.processedAt).toBeTruthy();
    });

    it('fails with 500 when Supabase completion RPC fails and recovers cleanly on subsequent retry', async () => {
      const env = makeLocalEnv({
        SUPABASE_URL: 'https://p9-test.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-p9-key',
      });

      let completeFailOnce = true;
      let webhookStatus: 'none' | 'processing' | 'failed' | 'processed' = 'none';
      let attemptCount = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes('/rpc/begin_webhook_processing')) {
          if (webhookStatus === 'processed') {
            return new Response(JSON.stringify([{ outcome: 'duplicate', attempt_count: attemptCount }]), { status: 200 });
          }
          attemptCount += 1;
          webhookStatus = 'processing';
          return new Response(JSON.stringify([{ outcome: 'claimed', attempt_count: attemptCount }]), { status: 200 });
        }
        if (url.includes('/rest/v1/orders?')) {
          return new Response(
            JSON.stringify([
              {
                id: '11111111-1111-1111-1111-111111111111',
                order_number: 'ORD-P9-STR-REC',
                status: 'pending_payment',
                payment_provider: 'stripe',
                payment_status: 'pending',
                fulfillment_status: 'pending',
                currency: 'INR',
                provider_currency: 'INR',
                provider_amount_subunits: 50000,
                subtotal_inr: 500,
                total_inr: 500,
                refunded_inr: 0,
                refunded_subunits: 0,
                gateway_order_id: 'pi_p9_rec',
                payload: {
                  orderNumber: 'ORD-P9-STR-REC',
                  paymentMethod: 'card',
                  paymentProvider: 'stripe',
                  currency: 'INR',
                  providerCurrency: 'INR',
                  providerAmountSubunits: 50000,
                  totalINR: 500,
                },
              },
            ]),
            { status: 200 },
          );
        }
        if (url.includes('/rpc/apply_webhook_payment_transition_atomic')) {
          return new Response(
            JSON.stringify([
              {
                ok: true,
                code: attemptCount === 1 ? 'APPLIED' : 'ALREADY_APPLIED',
                applied: attemptCount === 1,
                order_id: '11111111-1111-1111-1111-111111111111',
                order_number: 'ORD-P9-STR-REC',
                payment_status: 'paid',
                order_status: 'confirmed_live',
                fulfillment_status: 'confirmed',
                gateway_payment_id: 'pi_p9_rec',
              },
            ]),
            { status: 200 },
          );
        }
        if (url.includes('/rpc/commit_stock_reservation_atomic')) {
          return new Response(JSON.stringify([{ ok: true }]), { status: 200 });
        }
        if (url.includes('/rpc/complete_webhook_processing')) {
          if (completeFailOnce) {
            completeFailOnce = false;
            return new Response(JSON.stringify({ message: 'transient db blip' }), { status: 500 });
          }
          webhookStatus = 'processed';
          return new Response(JSON.stringify(true), { status: 200 });
        }
        if (url.includes('/rpc/fail_webhook_processing')) {
          webhookStatus = 'failed';
          return new Response(JSON.stringify(true), { status: 200 });
        }
        // Any secondary logging / push / pending-session cleanup call
        return new Response(JSON.stringify(init?.method === 'POST' ? [] : []), { status: 200 });
      });

      const payload = {
        id: 'evt_str_recover_1',
        type: 'payment_intent.succeeded',
        data: { object: { id: 'pi_p9_rec', amount: 50000, currency: 'inr' } },
      };

      // Attempt 1: completion fails -> MUST return 500 and mark failed (never swallow failure as 200)
      const firstRes = await sendStripeWebhook(env, payload);
      expect(firstRes.status).toBe(500);
      expect(webhookStatus).toBe('failed');

      // Attempt 2: retry succeeds cleanly (DB transition returns ALREADY_APPLIED, webhook completes -> 200)
      const retryRes = await sendStripeWebhook(env, payload);
      expect(retryRes.status).toBe(200);
      expect(webhookStatus).toBe('processed');

      // Attempt 3: subsequent duplicate delivery -> 200 duplicate
      const dupRes = await sendStripeWebhook(env, payload);
      expect(dupRes.status).toBe(200);
      const dupBody = (await dupRes.json()) as { duplicate?: boolean };
      expect(dupBody.duplicate).toBe(true);
    });
  });
});

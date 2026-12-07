import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleAdminRoutes } from '../../worker/modules/admin';
import { handleAdminHeldRefundRoutes } from '../../worker/modules/heldRefunds';
import { sendOrderNotification } from '../../worker/modules/notifications';
import {
  handleOrderRoutes,
  ORDER_STALE_WRITE_CODE,
  syncOrderSnapshotAfterRefund,
} from '../../worker/modules/orders';
import { handleStorefrontRoutes } from '../../worker/modules/storefront';
import type { Env } from '../../worker/types';

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_USER_ID = '22222222-2222-4222-8222-222222222222';
const CUSTOMER_ID = '33333333-3333-4333-8333-333333333333';
const REFUND_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeSupabaseEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'production',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'post-phase9-session-secret-0123456789abcdef',
    REQUIRE_ADMIN_MFA: 'false',
    SUPABASE_URL: 'https://postphase9.supabase.co',
    SUPABASE_ANON_KEY: 'test-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
    RAZORPAY_KEY_ID: 'rzp_test_postp9',
    RAZORPAY_KEY_SECRET: 'rzp_sec_postp9',
    EMAIL_API_KEY: 're_test_key',
    EMAIL_FROM: 'MK Traders <orders@mktraders.in>',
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

function mockAuthFetch(
  roleByUserId: Record<string, 'admin' | 'super_admin' | 'customer'>,
  extraHandler: (url: string, init?: RequestInit) => Response | Promise<Response> | null,
) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes('/auth/v1/user')) {
      const authHeader = new Headers(init?.headers).get('Authorization') || '';
      const token = authHeader.replace(/^Bearer\s+/i, '');
      const payloadPart = token.split('.')[1] || '';
      const parsed = JSON.parse(atob(payloadPart)) as { sub?: string; email?: string };
      return new Response(
        JSON.stringify({
          id: parsed.sub,
          email: parsed.email || 'user@mktraders.in',
          user_metadata: { full_name: 'Test User' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    const method = (init?.method || 'GET').toUpperCase();
    if (method === 'GET' && url.includes('/rest/v1/user_roles?')) {
      const match = url.match(/user_id=eq\.([^&]+)/);
      const uid = match ? decodeURIComponent(match[1]) : '';
      const role = roleByUserId[uid];
      return new Response(JSON.stringify(role ? [{ role }] : []), {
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

    if (url.includes('/rest/v1/audit_logs') || url.includes('/rest/v1/order_events')) {
      return new Response(JSON.stringify([]), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const custom = await extraHandler(url, init);
    if (custom) return custom;

    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Post-Phase-9 Audit Remediation', () => {
  describe('1. Held refund conflict code mapping (migration 0030 parity)', () => {
    it.each([
      {
        code: 'GATEWAY_REFUND_LEDGER_CONFLICT',
        expectedSnippet: 'Provider refund ledger records a conflicting outcome',
      },
      {
        code: 'GATEWAY_REFUND_AMOUNT_MISMATCH',
        expectedSnippet: 'Provider refund ledger amount or currency disagrees',
      },
      {
        code: 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION',
        expectedSnippet: 'Reservation is held for admin review',
      },
    ])(
      'returns HTTP 409 conflict with actionable copy for $code',
      async ({ code, expectedSnippet }) => {
        const env = makeSupabaseEnv();
        const adminJwt = makeFakeJwt(ADMIN_ID, 'admin@mktraders.in');

        mockAuthFetch({ [ADMIN_ID]: 'admin' }, (url) => {
          if (url.includes('/rest/v1/rpc/resolve_held_refund_reservation')) {
            return new Response(
              JSON.stringify([
                {
                  ok: false,
                  code,
                  refund_id: REFUND_ID,
                  order_number: 'MKT-2026-9001',
                  refund_status: 'unknown',
                  action: 'confirm_processed',
                  gateway_refund_id: null,
                  idempotent_replay: false,
                  cumulative_refunded_subunits: 0,
                  cumulative_refunded_inr: 0,
                  order_payment_status: 'paid',
                  audit_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                },
              ]),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return null;
        });

        const res = await handleAdminHeldRefundRoutes(
          new Request(`https://mktraders.in/api/admin/payments/held-refunds/${REFUND_ID}/resolve`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminJwt}`,
            },
            body: JSON.stringify({
              action: 'confirm_processed',
              notes: 'Confirming refund settlement',
              gatewayRefundId: 'rfnd_test_ledger_check',
              idempotencyKey: `idem-${code}`,
            }),
          }),
          env,
          `/api/admin/payments/held-refunds/${REFUND_ID}/resolve`,
        );

        expect(res?.status).toBe(409);
        const body = (await res!.json()) as {
          ok: boolean;
          outcome: string;
          code: string;
          message: string;
          error: string;
        };
        expect(body.ok).toBe(false);
        expect(body.outcome).toBe('conflict');
        expect(body.code).toBe(code);
        expect(body.message).toContain(expectedSnippet);
        expect(body.error).toContain(expectedSnippet);
      },
    );
  });

  describe('2. Explicit PostgREST ?on_conflict= targets for secondary UNIQUE keys', () => {
    it('emits ?on_conflict=product_id,email, product_id,user_id, and user_id,product_id in storefront routes', async () => {
      const env = makeSupabaseEnv();
      const customerJwt = makeFakeJwt(CUSTOMER_ID, 'buyer@mktraders.in');
      const postedPaths: string[] = [];

      mockAuthFetch({ [CUSTOMER_ID]: 'customer' }, (url, init) => {
        const parsedUrl = new URL(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (method === 'POST' && parsedUrl.pathname.startsWith('/rest/v1/')) {
          postedPaths.push(`${parsedUrl.pathname}${parsedUrl.search}`);
        }
        if (url.includes('/rest/v1/orders?')) {
          return new Response(
            JSON.stringify([
              {
                order_number: 'MKT-VERIFIED-1',
                user_id: CUSTOMER_ID,
                payment_status: 'paid',
                fulfillment_status: 'delivered',
                payload: {
                  orderNumber: 'MKT-VERIFIED-1',
                  userId: CUSTOMER_ID,
                  paymentStatus: 'paid',
                  fulfillmentStatus: 'delivered',
                  customer: { email: 'buyer@mktraders.in' },
                  items: [{ productId: 'prod-turmeric-1' }],
                },
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/rest/v1/product_reviews') && method === 'POST') {
          return new Response(
            JSON.stringify([
              {
                id: 'rev-1',
                product_id: 'prod-turmeric-1',
                user_id: CUSTOMER_ID,
                reviewer_name: 'Buyer',
                rating: 5,
                title: 'Great quality',
                body: 'Fresh and aromatic whole spices, arrived sealed.',
                verified_purchase: true,
                status: 'pending',
                created_at: new Date().toISOString(),
              },
            ]),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return null;
      });

      const wishlistRes = await handleStorefrontRoutes(
        new Request('https://mktraders.in/api/customer/wishlist', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${customerJwt}`,
          },
          body: JSON.stringify({ productId: 'prod-turmeric-1' }),
        }),
        env,
        '/api/customer/wishlist',
      );
      expect(wishlistRes?.status).toBe(201);

      const restockRes = await handleStorefrontRoutes(
        new Request('https://mktraders.in/api/products/prod-turmeric-1/notify-restock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'buyer@mktraders.in' }),
        }),
        env,
        '/api/products/prod-turmeric-1/notify-restock',
      );
      expect(restockRes?.status).toBe(201);

      const reviewRes = await handleStorefrontRoutes(
        new Request('https://mktraders.in/api/products/prod-turmeric-1/reviews', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${customerJwt}`,
          },
          body: JSON.stringify({
            rating: 5,
            title: 'Great quality',
            body: 'Fresh and aromatic whole spices, arrived sealed.',
          }),
        }),
        env,
        '/api/products/prod-turmeric-1/reviews',
      );
      expect(reviewRes?.status).toBe(201);

      expect(postedPaths).toContain('/rest/v1/customer_wishlists?on_conflict=user_id,product_id');
      expect(postedPaths).toContain(
        '/rest/v1/back_in_stock_subscriptions?on_conflict=product_id,email',
      );
      expect(postedPaths).toContain('/rest/v1/product_reviews?on_conflict=product_id,user_id');
    });

    it('emits ?on_conflict=event_key for email_outbox and ?on_conflict=user_id,role for user_roles', async () => {
      const env = makeSupabaseEnv();
      const superAdminJwt = makeFakeJwt(ADMIN_ID, 'owner@mktraders.in');
      const postedPaths: string[] = [];

      mockAuthFetch({ [ADMIN_ID]: 'super_admin' }, (url, init) => {
        const parsedUrl = new URL(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (method === 'POST' && parsedUrl.pathname.startsWith('/rest/v1/')) {
          postedPaths.push(`${parsedUrl.pathname}${parsedUrl.search}`);
        }
        if (url.includes('/rest/v1/email_outbox?') && method === 'GET') {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (url.includes('/rest/v1/email_outbox') && method === 'POST') {
          return new Response(JSON.stringify([{ id: 'outbox-1' }]), { status: 201 });
        }
        if (url.includes('api.resend.com/emails')) {
          return new Response(JSON.stringify({ id: 'resend-msg-1' }), { status: 200 });
        }
        return null;
      });

      const roleRes = await handleAdminRoutes(
        new Request('https://mktraders.in/api/admin/roles', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${superAdminJwt}`,
          },
          body: JSON.stringify({
            userId: TARGET_USER_ID,
            email: 'staff@mktraders.in',
            role: 'admin',
          }),
        }),
        env,
        '/api/admin/roles',
      );
      expect(roleRes?.status).toBe(201);

      const emailRes = await sendOrderNotification(env, 'refund_update', 'buyer@mktraders.in', {
        orderNumber: 'MKT-2026-OUTBOX-1',
        customerName: 'Buyer',
        totalINR: 250,
        presentmentCurrency: 'INR',
        presentmentAmountSubunits: 25000,
      });
      expect(emailRes.sent).toBe(true);

      expect(postedPaths).toContain('/rest/v1/user_roles?on_conflict=user_id,role');
      expect(postedPaths).toContain('/rest/v1/email_outbox?on_conflict=event_key');
    });
  });

  describe('3. Concurrent partial refunds & returnApproved single-write sync', () => {
    it('does not fail with 409 ORDER_STALE_WRITE when a concurrent partial refund finishes before post-RPC snapshot sync', async () => {
      const env = makeSupabaseEnv();
      const adminJwt = makeFakeJwt(ADMIN_ID, 'admin@mktraders.in');

      const dbRow: Record<string, unknown> = {
        id: '44444444-4444-4444-8444-444444444444',
        order_number: 'MKT-2026-CONCREF',
        user_id: CUSTOMER_ID,
        payment_method: 'card',
        payment_provider: 'razorpay',
        payment_status: 'paid',
        fulfillment_status: 'delivered',
        refunded_inr: 0,
        total_inr: 1000,
        currency: 'INR',
        payment_currency: 'INR',
        provider_currency: 'INR',
        provider_amount_subunits: 100000,
        settlement_currency: 'INR',
        settlement_amount_subunits: 100000,
        gateway_order_id: 'order_rzp_concref',
        gateway_payment_id: 'pay_rzp_concref',
        return_restock_processed: false,
        updated_at: '2026-12-07T10:00:00.000000+00:00',
        payload: {
          id: '44444444-4444-4444-8444-444444444444',
          orderNumber: 'MKT-2026-CONCREF',
          paymentMethod: 'card',
          paymentProvider: 'razorpay',
          paymentStatus: 'paid',
          fulfillmentStatus: 'delivered',
          totalINR: 1000,
          refundedINR: 0,
          refundedSubunits: 0,
          currency: 'INR',
          providerCurrency: 'INR',
          providerAmountSubunits: 100000,
          gatewayOrderId: 'order_rzp_concref',
          gatewayPaymentId: 'pay_rzp_concref',
          items: [{ productId: 'prod-1', variantId: 'var-1', quantity: 2 }],
        },
      };

      const orderPatches: Array<Record<string, unknown>> = [];

      mockAuthFetch({ [ADMIN_ID]: 'admin' }, (url, init) => {
        const method = (init?.method || 'GET').toUpperCase();

        if (url.includes('/rest/v1/orders?') && method === 'GET') {
          return new Response(JSON.stringify([structuredClone(dbRow)]), { status: 200 });
        }
        if (url.includes('/rest/v1/orders?') && method === 'PATCH') {
          const patchBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          orderPatches.push(patchBody);
          // Enforce CAS filter on payment_status + updated_at
          const reqUrl = new URL(url);
          const expectedStatus = reqUrl.searchParams.get('payment_status')?.replace(/^eq\./, '');
          const expectedUpdated = reqUrl.searchParams.get('updated_at')?.replace(/^eq\./, '');
          if (
            (expectedStatus && expectedStatus !== dbRow.payment_status) ||
            (expectedUpdated && expectedUpdated !== dbRow.updated_at)
          ) {
            return new Response(JSON.stringify([]), { status: 200 });
          }
          dbRow.payment_status = patchBody.payment_status ?? dbRow.payment_status;
          dbRow.updated_at = patchBody.updated_at ?? dbRow.updated_at;
          dbRow.payload = patchBody.payload ?? dbRow.payload;
          return new Response(JSON.stringify([{ id: dbRow.id }]), { status: 200 });
        }
        if (url.includes('/rest/v1/payments?')) {
          return new Response(
            JSON.stringify([
              {
                order_number: 'MKT-2026-CONCREF',
                provider: 'razorpay',
                gateway_payment_id: 'pay_rzp_concref',
                gateway_order_id: 'order_rzp_concref',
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
                refund_id: REFUND_ID,
                status: 'pending',
                amount_inr: 400,
                refund_currency: 'INR',
                refund_amount_subunits: 40000,
                gateway_refund_id: null,
              },
            ]),
            { status: 200 },
          );
        }
        if (url.includes('api.razorpay.com/v1/payments/pay_rzp_concref/refund')) {
          return new Response(
            JSON.stringify({
              id: 'rfnd_concref_1',
              status: 'processed',
              payment_id: 'pay_rzp_concref',
              currency: 'INR',
              amount: 40000,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
          // Simulate concurrent partial refund B already completing right after A's RPC!
          dbRow.payment_status = 'refunded';
          dbRow.refunded_inr = 1000;
          dbRow.updated_at = '2026-12-07T10:00:05.000000+00:00';
          return new Response(
            JSON.stringify([
              {
                ok: true,
                code: 'FINALIZED',
                status: 'processed',
                cumulative_refunded_subunits: 40000,
                cumulative_refunded_inr: 400,
                order_payment_status: 'partially_refunded',
              },
            ]),
            { status: 200 },
          );
        }
        if (url.includes('/rest/v1/rpc/approve_return_restock_atomic')) {
          dbRow.return_restock_processed = true;
          dbRow.return_condition = 'restockable';
          dbRow.updated_at = '2026-12-07T10:00:06.000000+00:00';
          return new Response(
            JSON.stringify({
              ok: true,
              restockedUnits: 2,
              damagedUnits: 0,
              remainingQty: 0,
              fullyProcessed: true,
            }),
            { status: 200 },
          );
        }
        return null;
      });

      const res = await handleOrderRoutes(
        new Request('https://mktraders.in/api/admin/orders/MKT-2026-CONCREF/refund', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminJwt}`,
            'Idempotency-Key': 'concref-idem-1',
          },
          body: JSON.stringify({
            amountINR: 400,
            reason: 'Partial refund with return approval',
            returnApproved: true,
            returnCondition: 'restockable',
          }),
        }),
        env,
        '/api/admin/orders/MKT-2026-CONCREF/refund',
      );

      expect(res?.status).toBe(200);
      const body = (await res!.json()) as {
        ok: boolean;
        restocked: boolean;
        order: {
          paymentStatus: string;
          refundedINR: number;
          refundedSubunits: number;
          returnRestockProcessed: boolean;
          returnCondition: string;
        };
      };
      expect(body.ok).toBe(true);
      expect(body.restocked).toBe(true);
      // Preserves concurrent Refund B's terminal 'refunded' state + ₹1000 total instead of 409 or downgrading!
      expect(body.order.paymentStatus).toBe('refunded');
      expect(body.order.refundedINR).toBe(1000);
      expect(body.order.returnRestockProcessed).toBe(true);
      expect(body.order.returnCondition).toBe('restockable');
      // Only a single post-RPC CAS PATCH was required
      expect(orderPatches).toHaveLength(1);
    });

    it('syncOrderSnapshotAfterRefund merges cleanly even if a concurrent refund advances payment_status between reload and PATCH', async () => {
      const env = makeSupabaseEnv();
      const dbRow: Record<string, unknown> = {
        id: '55555555-5555-4555-8555-555555555555',
        order_number: 'MKT-2026-SYNC-RACE',
        payment_method: 'card',
        payment_provider: 'razorpay',
        payment_status: 'partially_refunded',
        fulfillment_status: 'confirmed',
        refunded_inr: 400,
        total_inr: 1000,
        updated_at: '2026-12-07T10:00:01.000000+00:00',
        payload: {
          orderNumber: 'MKT-2026-SYNC-RACE',
          paymentStatus: 'partially_refunded',
          refundedINR: 400,
          refundedSubunits: 40000,
        },
      };

      let patchAttempt = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = (init?.method || 'GET').toUpperCase();
        if (url.includes('/rest/v1/orders?') && method === 'GET') {
          return new Response(JSON.stringify([structuredClone(dbRow)]), { status: 200 });
        }
        if (url.includes('/rest/v1/orders?') && method === 'PATCH') {
          patchAttempt += 1;
          const patchBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          if (patchAttempt === 1) {
            // Concurrent Refund B advances DB row right before Refund A's PATCH lands
            dbRow.payment_status = 'refunded';
            dbRow.refunded_inr = 1000;
            (dbRow.payload as Record<string, unknown>).refundedSubunits = 100000;
            dbRow.updated_at = '2026-12-07T10:00:02.000000+00:00';
            return new Response(JSON.stringify([]), { status: 200 });
          }
          dbRow.payment_status = patchBody.payment_status;
          dbRow.updated_at = patchBody.updated_at;
          dbRow.payload = patchBody.payload;
          return new Response(JSON.stringify([{ id: dbRow.id }]), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      });

      const res = await syncOrderSnapshotAfterRefund(
        env,
        'MKT-2026-SYNC-RACE',
        { orderNumber: 'MKT-2026-SYNC-RACE', paymentStatus: 'paid', refundedINR: 0 },
        {
          paymentStatus: 'partially_refunded',
          refundedINR: 400,
          refundedSubunits: 40000,
          updatedAt: '2026-12-07T10:00:03.000000+00:00',
        },
      );

      expect(res.res.ok).toBe(true);
      expect(dbRow.payment_status).toBe('refunded');
      expect(dbRow.refunded_inr).toBe(1000);
    });
  });

  describe('4. Online gateway manual payment-status override guard in PATCH /fulfillment', () => {
    it('blocks forging paid/refunded status via /fulfillment on razorpay/stripe/paypal/cashfree orders (409 MANUAL_PAYMENT_OVERRIDE_FORBIDDEN)', async () => {
      const env = makeSupabaseEnv();
      const adminJwt = makeFakeJwt(ADMIN_ID, 'admin@mktraders.in');

      for (const provider of ['razorpay', 'stripe', 'paypal', 'cashfree']) {
        vi.restoreAllMocks();
        mockAuthFetch({ [ADMIN_ID]: 'admin' }, (url) => {
          if (url.includes('/rest/v1/orders?')) {
            return new Response(
              JSON.stringify([
                {
                  id: '66666666-6666-4666-8666-666666666666',
                  order_number: `MKT-${provider.toUpperCase()}`,
                  payment_method: 'card',
                  payment_provider: provider,
                  payment_status: 'pending',
                  fulfillment_status: 'pending',
                  refunded_inr: 0,
                  total_inr: 500,
                  updated_at: '2026-12-07T10:00:00.000000+00:00',
                  payload: {
                    orderNumber: `MKT-${provider.toUpperCase()}`,
                    paymentProvider: provider,
                    paymentStatus: 'pending',
                    fulfillmentStatus: 'pending',
                    totalINR: 500,
                  },
                },
              ]),
              { status: 200 },
            );
          }
          return null;
        });

        const res = await handleOrderRoutes(
          new Request(
            `https://mktraders.in/api/admin/orders/MKT-${provider.toUpperCase()}/fulfillment`,
            {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${adminJwt}`,
              },
              body: JSON.stringify({ paymentStatus: 'paid', fulfillmentStatus: 'confirmed' }),
            },
          ),
          env,
          `/api/admin/orders/MKT-${provider.toUpperCase()}/fulfillment`,
        );

        expect(res?.status).toBe(409);
        const body = (await res!.json()) as { code?: string };
        expect(body.code).toBe('MANUAL_PAYMENT_OVERRIDE_FORBIDDEN');
      }
    });

    it('still allows saving tracking/fulfillment on already-paid Razorpay orders and marking COD orders paid', async () => {
      const env = makeSupabaseEnv();
      const adminJwt = makeFakeJwt(ADMIN_ID, 'admin@mktraders.in');

      const paidRzpRow = {
        id: '77777777-7777-4777-8777-777777777777',
        order_number: 'MKT-RZP-PAID-SHIP',
        payment_method: 'card',
        payment_provider: 'razorpay',
        payment_status: 'paid',
        fulfillment_status: 'confirmed',
        refunded_inr: 0,
        total_inr: 500,
        updated_at: '2026-12-07T10:00:00.000000+00:00',
        payload: {
          orderNumber: 'MKT-RZP-PAID-SHIP',
          paymentProvider: 'razorpay',
          paymentStatus: 'paid',
          fulfillmentStatus: 'confirmed',
          totalINR: 500,
        },
      };

      mockAuthFetch({ [ADMIN_ID]: 'admin' }, (url, init) => {
        const method = (init?.method || 'GET').toUpperCase();
        if (url.includes('/rest/v1/orders?') && method === 'GET') {
          return new Response(JSON.stringify([paidRzpRow]), { status: 200 });
        }
        if (url.includes('/rest/v1/orders?') && method === 'PATCH') {
          return new Response(JSON.stringify([{ id: paidRzpRow.id }]), { status: 200 });
        }
        return null;
      });

      // UI sends existing paymentStatus ('paid') alongside tracking updates — must succeed
      const shipRes = await handleOrderRoutes(
        new Request('https://mktraders.in/api/admin/orders/MKT-RZP-PAID-SHIP/fulfillment', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminJwt}`,
          },
          body: JSON.stringify({
            paymentStatus: 'paid',
            fulfillmentStatus: 'shipped',
            trackingNumber: 'BD123456',
          }),
        }),
        env,
        '/api/admin/orders/MKT-RZP-PAID-SHIP/fulfillment',
      );
      expect(shipRes?.status).toBe(200);

      // COD order transitioning pending -> paid must still be allowed
      vi.restoreAllMocks();
      const codRow = {
        id: '88888888-8888-4888-8888-888888888888',
        order_number: 'MKT-COD-SETTLE',
        payment_method: 'cod',
        payment_provider: 'cod',
        payment_status: 'pending',
        fulfillment_status: 'delivered',
        refunded_inr: 0,
        total_inr: 500,
        updated_at: '2026-12-07T10:00:00.000000+00:00',
        payload: {
          orderNumber: 'MKT-COD-SETTLE',
          paymentMethod: 'cod',
          paymentProvider: 'cod',
          paymentStatus: 'pending',
          fulfillmentStatus: 'delivered',
          totalINR: 500,
        },
      };
      mockAuthFetch({ [ADMIN_ID]: 'admin' }, (url, init) => {
        const method = (init?.method || 'GET').toUpperCase();
        if (url.includes('/rest/v1/orders?') && method === 'GET') {
          return new Response(JSON.stringify([codRow]), { status: 200 });
        }
        if (url.includes('/rest/v1/orders?') && method === 'PATCH') {
          return new Response(JSON.stringify([{ id: codRow.id }]), { status: 200 });
        }
        return null;
      });

      const codRes = await handleOrderRoutes(
        new Request('https://mktraders.in/api/admin/orders/MKT-COD-SETTLE/fulfillment', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminJwt}`,
          },
          body: JSON.stringify({ paymentStatus: 'paid' }),
        }),
        env,
        '/api/admin/orders/MKT-COD-SETTLE/fulfillment',
      );
      expect(codRes?.status).toBe(200);
      expect(ORDER_STALE_WRITE_CODE).toBe('ORDER_STALE_WRITE');
    });
  });
});

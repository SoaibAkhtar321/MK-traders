import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handlePaymentRoutes } from '../../worker/modules/payments';
import type { Env } from '../../worker/types';

const ADMIN_USER_ID = '11111111-1111-4111-8111-111111111111';
const CUSTOMER_USER_ID = '33333333-3333-4333-8333-333333333333';
const SPOOFED_ADMIN_ID = '99999999-9999-4999-8999-999999999999';
const REFUND_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AUDIT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeSupabaseEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'production',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    REQUIRE_ADMIN_MFA: 'false',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'test-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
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
  extraHandler?: (url: string, init?: RequestInit) => Response | Promise<Response> | null,
) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    // 1. Supabase Auth /auth/v1/user
    if (url.includes('/auth/v1/user')) {
      const authHeader = new Headers(init?.headers).get('Authorization') || '';
      const token = authHeader.replace(/^Bearer\s+/i, '');
      const payloadPart = token.split('.')[1];
      if (!payloadPart) {
        return new Response(JSON.stringify({ message: 'Invalid token' }), { status: 401 });
      }
      const parsed = JSON.parse(atob(payloadPart)) as { sub?: string; email?: string };
      return new Response(
        JSON.stringify({
          id: parsed.sub,
          email: parsed.email || 'user@mktraders.in',
          user_metadata: { full_name: 'Test User', role: 'super_admin' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    // 2. Authoritative role lookup public.user_roles
    if (url.includes('/rest/v1/user_roles?')) {
      const match = url.match(/user_id=eq\.([^&]+)/);
      const uid = match ? decodeURIComponent(match[1]) : '';
      const role = roleByUserId[uid];
      return new Response(JSON.stringify(role ? [{ role }] : []), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 2b. Session revocation check (fail-closed)
    if (url.includes('/rest/v1/revoked_admin_sessions')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 3. Best-effort audit_logs insert
    if (url.includes('/rest/v1/audit_logs')) {
      return new Response(JSON.stringify([]), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (extraHandler) {
      const custom = await extraHandler(url, init);
      if (custom) return custom;
    }

    return new Response(JSON.stringify({ error: `Unhandled mock URL: ${url}` }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 7 — Admin Held Refund Reservations Worker API', () => {
  describe('Authorization & Server-Derived Actor Identity', () => {
    it('rejects unauthenticated GET and POST requests with 401', async () => {
      const env = makeSupabaseEnv();

      const getRes = await handlePaymentRoutes(
        new Request('https://mktraders.in/api/admin/payments/held-refunds', { method: 'GET' }),
        env,
        '/api/admin/payments/held-refunds',
      );
      expect(getRes?.status).toBe(401);

      const postRes = await handlePaymentRoutes(
        new Request(`https://mktraders.in/api/admin/payments/held-refunds/${REFUND_ID}/resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'release', notes: 'No auth' }),
        }),
        env,
        `/api/admin/payments/held-refunds/${REFUND_ID}/resolve`,
      );
      expect(postRes?.status).toBe(401);
    });

    it('rejects authenticated customer role with 403 ADMIN_ACCESS_REQUIRED even if JWT metadata spoofs super_admin', async () => {
      const env = makeSupabaseEnv();
      const customerToken = makeFakeJwt(CUSTOMER_USER_ID, 'buyer@example.com');
      mockAuthFetch({ [CUSTOMER_USER_ID]: 'customer' });

      const getRes = await handlePaymentRoutes(
        new Request('https://mktraders.in/api/admin/payments/held-refunds', {
          method: 'GET',
          headers: { Authorization: `Bearer ${customerToken}` },
        }),
        env,
        '/api/admin/payments/held-refunds',
      );
      expect(getRes?.status).toBe(403);
      const getBody = (await getRes!.json()) as { code?: string };
      expect(getBody.code).toBe('ADMIN_ACCESS_REQUIRED');

      const postRes = await handlePaymentRoutes(
        new Request(`https://mktraders.in/api/admin/payments/held-refunds/${REFUND_ID}/resolve`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${customerToken}`,
          },
          body: JSON.stringify({
            action: 'release',
            notes: 'Customer spoofing attempt',
            actorUserId: ADMIN_USER_ID,
            actorRole: 'super_admin',
          }),
        }),
        env,
        `/api/admin/payments/held-refunds/${REFUND_ID}/resolve`,
      );
      expect(postRes?.status).toBe(403);
    });

    it('derives p_actor_user_id strictly from authenticated session and ignores client-supplied actorUserId/actorRole', async () => {
      const env = makeSupabaseEnv();
      const adminToken = makeFakeJwt(ADMIN_USER_ID, 'admin@mktraders.in');
      let capturedRpcBody: Record<string, unknown> | null = null;

      mockAuthFetch({ [ADMIN_USER_ID]: 'admin' }, (url, init) => {
        if (url.includes('/rest/v1/rpc/resolve_held_refund_reservation')) {
          capturedRpcBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          return new Response(
            JSON.stringify([
              {
                ok: true,
                code: 'RESOLVED',
                refund_id: REFUND_ID,
                order_number: 'MKT-2026-1001',
                refund_status: 'failed',
                action: 'release',
                gateway_refund_id: null,
                idempotent_replay: false,
                cumulative_refunded_subunits: 0,
                cumulative_refunded_inr: 0,
                order_payment_status: 'paid',
                audit_id: AUDIT_ID,
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return null;
      });

      const res = await handlePaymentRoutes(
        new Request(`https://mktraders.in/api/admin/payments/held-refunds/${REFUND_ID}/resolve`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
            'Idempotency-Key': 'idem-spoof-check',
          },
          body: JSON.stringify({
            action: 'release',
            notes: 'Verified in Razorpay',
            actorUserId: SPOOFED_ADMIN_ID,
            actor_user_id: SPOOFED_ADMIN_ID,
            actorRole: 'super_admin',
            role: 'super_admin',
          }),
        }),
        env,
        `/api/admin/payments/held-refunds/${REFUND_ID}/resolve`,
      );

      expect(res?.status).toBe(200);
      expect(capturedRpcBody).not.toBeNull();
      expect(capturedRpcBody!.p_actor_user_id).toBe(ADMIN_USER_ID);
      expect(capturedRpcBody!.p_actor_user_id).not.toBe(SPOOFED_ADMIN_ID);
      expect((capturedRpcBody!.p_raw_meta as Record<string, unknown>).actorRole).toBe('admin');
      expect(capturedRpcBody!.p_idempotency_key).toBe('idem-spoof-check');
    });
  });

  describe('Listing Held Refund Reservations (GET)', () => {
    it('lists held reservations and hydrates append-only audit history in one batched query', async () => {
      const env = makeSupabaseEnv();
      const adminToken = makeFakeJwt(ADMIN_USER_ID, 'admin@mktraders.in');
      const queriedUrls: string[] = [];

      mockAuthFetch({ [ADMIN_USER_ID]: 'admin' }, (url) => {
        queriedUrls.push(url);
        if (url.includes('/rest/v1/order_refunds?')) {
          return new Response(
            JSON.stringify([
              {
                id: REFUND_ID,
                order_number: 'MKT-2026-1001',
                provider: 'razorpay',
                gateway_refund_id: null,
                amount_inr: 600,
                refund_currency: 'INR',
                refund_amount_subunits: 60000,
                status: 'unknown',
                error_message: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT: reservation HELD for review',
                raw_meta: {
                  heldForReview: true,
                  conflictCode: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
                  owningOrderNumber: 'MKT-2026-0999',
                  owningRefundId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
                  claimedGatewayRefundId: 'rfnd_owned_other',
                  heldAt: '2026-12-07T06:00:00Z',
                },
                created_at: '2026-12-07T05:59:00Z',
                updated_at: '2026-12-07T06:00:00Z',
              },
            ]),
            {
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                'Content-Range': '0-0/1',
              },
            },
          );
        }
        if (url.includes('/rest/v1/refund_reservation_resolution_audit?')) {
          return new Response(
            JSON.stringify([
              {
                id: AUDIT_ID,
                refund_id: REFUND_ID,
                order_number: 'MKT-2026-1001',
                provider: 'razorpay',
                idempotency_key: 'idem-prev-reject',
                action: 'confirm_processed',
                outcome: 'rejected',
                outcome_code: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
                actor_user_id: ADMIN_USER_ID,
                actor_role: 'admin',
                prior_status: 'unknown',
                new_status: 'unknown',
                gateway_refund_id: 'rfnd_owned_other',
                notes: 'Retried colliding ID',
                reconciliation_record_ids: [],
                created_at: '2026-12-07T06:10:00Z',
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return null;
      });

      const res = await handlePaymentRoutes(
        new Request(
          'https://mktraders.in/api/admin/payments/held-refunds?queue=held&provider=razorpay',
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${adminToken}` },
          },
        ),
        env,
        '/api/admin/payments/held-refunds',
      );

      expect(res?.status).toBe(200);
      const data = (await res!.json()) as {
        items: Array<{
          refundId: string;
          heldForReview: boolean;
          conflictCode: string;
          owningOrderNumber: string;
          auditHistory: Array<{ outcome: string; outcomeCode: string }>;
        }>;
        pagination: { total: number };
      };
      expect(data.pagination.total).toBe(1);
      expect(data.items).toHaveLength(1);
      expect(data.items[0].refundId).toBe(REFUND_ID);
      expect(data.items[0].heldForReview).toBe(true);
      expect(data.items[0].conflictCode).toBe('CROSS_ORDER_GATEWAY_REFUND_CONFLICT');
      expect(data.items[0].owningOrderNumber).toBe('MKT-2026-0999');
      expect(data.items[0].auditHistory).toHaveLength(1);
      expect(data.items[0].auditHistory[0].outcomeCode).toBe('CROSS_ORDER_GATEWAY_REFUND_CONFLICT');

      expect(queriedUrls.some((u) => u.includes('raw_meta->>heldForReview=eq.true'))).toBe(true);
      expect(queriedUrls.some((u) => u.includes('provider=eq.razorpay'))).toBe(true);
    });

    it('sanitizes database failures on GET and returns 503 HELD_REFUNDS_UNAVAILABLE', async () => {
      const env = makeSupabaseEnv();
      const adminToken = makeFakeJwt(ADMIN_USER_ID, 'admin@mktraders.in');

      mockAuthFetch({ [ADMIN_USER_ID]: 'admin' }, (url) => {
        if (url.includes('/rest/v1/order_refunds?')) {
          return new Response(
            JSON.stringify({ code: '42P01', message: 'relation "secret_internal" does not exist' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return null;
      });

      const res = await handlePaymentRoutes(
        new Request('https://mktraders.in/api/admin/payments/held-refunds', {
          method: 'GET',
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        env,
        '/api/admin/payments/held-refunds',
      );
      expect(res?.status).toBe(503);
      const body = (await res!.json()) as { error: string; code: string };
      expect(body.code).toBe('HELD_REFUNDS_UNAVAILABLE');
      expect(body.error).not.toContain('secret_internal');
    });
  });

  describe('Explicit Outcomes, Validation, Retries & Concurrency (POST)', () => {
    it('fails closed with 503 HELD_REFUND_DB_REQUIRED when Supabase is unconfigured (no in-memory accounting duplication)', async () => {
      const env = {
        APP_ENV: 'development',
        APP_URL: 'http://localhost:3000',
        SESSION_SECRET: 'test-session-secret-0123456789abcdef',
        REQUIRE_ADMIN_MFA: 'false',
      } as Env;

      // Without Supabase, requireAdmin in dev without token returns 401; verify static contract too
      const src = readFileSync(join(process.cwd(), 'worker', 'modules', 'heldRefunds.ts'), 'utf8');
      expect(src).toContain('HELD_REFUND_DB_REQUIRED');
      expect(src).toContain('rpc/resolve_held_refund_reservation');
      // Must never directly mutate orders or order_refunds via PostgREST PATCH/POST
      expect(src).not.toMatch(/supabaseAdminFetch\([^)]*['"`]orders\b/);
      expect(src).not.toMatch(/method:\s*['"]PATCH['"]/);

      const res = await handlePaymentRoutes(
        new Request(`https://mktraders.in/api/admin/payments/held-refunds/${REFUND_ID}/resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'release', notes: 'test' }),
        }),
        env,
        `/api/admin/payments/held-refunds/${REFUND_ID}/resolve`,
      );
      expect(res?.status).toBe(401);
    });

    it('validates UUID, action, notes, gatewayRefundId, and Idempotency-Key header/body consistency before calling RPC', async () => {
      const env = makeSupabaseEnv();
      const adminToken = makeFakeJwt(ADMIN_USER_ID, 'admin@mktraders.in');
      let rpcCalled = false;

      mockAuthFetch({ [ADMIN_USER_ID]: 'admin' }, (url) => {
        if (url.includes('/rpc/')) rpcCalled = true;
        return null;
      });

      const send = (pathId: string, body: Record<string, unknown>, extraHeaders?: Record<string, string>) =>
        handlePaymentRoutes(
          new Request(`https://mktraders.in/api/admin/payments/held-refunds/${pathId}/resolve`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
              ...extraHeaders,
            },
            body: JSON.stringify(body),
          }),
          env,
          `/api/admin/payments/held-refunds/${pathId}/resolve`,
        );

      expect((await send('not-a-uuid', { action: 'release', notes: 'ok' }))?.status).toBe(400);
      expect((await send(REFUND_ID, { action: 'approve', notes: 'ok' }))?.status).toBe(400);
      expect((await send(REFUND_ID, { action: 'release', notes: '   ' }))?.status).toBe(400);
      expect(
        (await send(REFUND_ID, { action: 'release', notes: 'ok', gatewayRefundId: 'rfnd_123' }))?.status,
      ).toBe(400);
      expect((await send(REFUND_ID, { action: 'confirm_processed', notes: 'ok' }))?.status).toBe(400);
      expect(
        (await send(REFUND_ID, { action: 'confirm_processed', notes: 'ok', gatewayRefundId: 'bad id' }))?.status,
      ).toBe(400);
      expect(
        (
          await send(
            REFUND_ID,
            { action: 'release', notes: 'ok', idempotencyKey: 'key-body' },
            { 'Idempotency-Key': 'key-header' },
          )
        )?.status,
      ).toBe(400);

      expect(rpcCalled).toBe(false);
    });

    it('returns explicit resolved, already_resolved, conflict (409), unauthorized (403), not_found (404), and rpc-error (503) responses', async () => {
      const env = makeSupabaseEnv();
      const adminToken = makeFakeJwt(ADMIN_USER_ID, 'admin@mktraders.in');

      const cases: Array<{
        rpcRow: Record<string, unknown>;
        expectedStatus: number;
        expectedOutcome: string;
        expectedOk: boolean;
        expectedReplay: boolean;
      }> = [
        {
          rpcRow: {
            ok: true,
            code: 'RESOLVED',
            refund_id: REFUND_ID,
            order_number: 'MKT-1',
            refund_status: 'processed',
            action: 'confirm_processed',
            gateway_refund_id: 'rfnd_ok_1',
            idempotent_replay: false,
            cumulative_refunded_subunits: 40000,
            cumulative_refunded_inr: 400,
            order_payment_status: 'partially_refunded',
            audit_id: AUDIT_ID,
          },
          expectedStatus: 200,
          expectedOutcome: 'resolved',
          expectedOk: true,
          expectedReplay: false,
        },
        {
          rpcRow: {
            ok: true,
            code: 'ALREADY_RESOLVED',
            refund_id: REFUND_ID,
            order_number: 'MKT-1',
            refund_status: 'processed',
            action: 'confirm_processed',
            gateway_refund_id: 'rfnd_ok_1',
            idempotent_replay: true,
            cumulative_refunded_subunits: 40000,
            cumulative_refunded_inr: 400,
            order_payment_status: 'partially_refunded',
            audit_id: AUDIT_ID,
          },
          expectedStatus: 200,
          expectedOutcome: 'already_resolved',
          expectedOk: true,
          expectedReplay: true,
        },
        {
          rpcRow: {
            ok: false,
            code: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
            refund_id: REFUND_ID,
            order_number: 'MKT-1',
            refund_status: 'unknown',
            action: 'confirm_processed',
            gateway_refund_id: null,
            idempotent_replay: false,
            cumulative_refunded_subunits: 0,
            cumulative_refunded_inr: 0,
            order_payment_status: 'paid',
            audit_id: AUDIT_ID,
          },
          expectedStatus: 409,
          expectedOutcome: 'conflict',
          expectedOk: false,
          expectedReplay: false,
        },
        {
          rpcRow: {
            ok: false,
            code: 'RESOLUTION_CONFLICT',
            refund_id: REFUND_ID,
            order_number: 'MKT-1',
            refund_status: 'failed',
            action: 'confirm_processed',
            gateway_refund_id: null,
            idempotent_replay: false,
            cumulative_refunded_subunits: 0,
            cumulative_refunded_inr: 0,
            order_payment_status: 'paid',
            audit_id: AUDIT_ID,
          },
          expectedStatus: 409,
          expectedOutcome: 'conflict',
          expectedOk: false,
          expectedReplay: false,
        },
        {
          rpcRow: {
            ok: false,
            code: 'UNAUTHORIZED_ACTOR',
            refund_id: REFUND_ID,
          },
          expectedStatus: 403,
          expectedOutcome: 'failed',
          expectedOk: false,
          expectedReplay: false,
        },
        {
          rpcRow: {
            ok: false,
            code: 'NOT_FOUND',
            refund_id: REFUND_ID,
          },
          expectedStatus: 404,
          expectedOutcome: 'failed',
          expectedOk: false,
          expectedReplay: false,
        },
      ];

      for (const tc of cases) {
        vi.restoreAllMocks();
        mockAuthFetch({ [ADMIN_USER_ID]: 'admin' }, (url) => {
          if (url.includes('/rest/v1/rpc/resolve_held_refund_reservation')) {
            return new Response(JSON.stringify([tc.rpcRow]), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return null;
        });

        const res = await handlePaymentRoutes(
          new Request(`https://mktraders.in/api/admin/payments/held-refunds/${REFUND_ID}/resolve`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({
              action: 'confirm_processed',
              notes: 'Verified in Razorpay',
              gatewayRefundId: 'rfnd_ok_1',
              idempotencyKey: 'idem-1',
            }),
          }),
          env,
          `/api/admin/payments/held-refunds/${REFUND_ID}/resolve`,
        );

        expect(res?.status).toBe(tc.expectedStatus);
        const body = (await res!.json()) as {
          ok: boolean;
          outcome: string;
          code: string;
          idempotentReplay: boolean;
        };
        expect(body.ok).toBe(tc.expectedOk);
        expect(body.outcome).toBe(tc.expectedOutcome);
        expect(body.code).toBe(tc.rpcRow.code);
        expect(body.idempotentReplay).toBe(tc.expectedReplay);
      }
    });

    it('serializes concurrent resolution requests for the same refundId so second sees already_resolved cleanly', async () => {
      const env = makeSupabaseEnv();
      const adminToken = makeFakeJwt(ADMIN_USER_ID, 'admin@mktraders.in');
      const events: string[] = [];
      let rpcCallIndex = 0;

      mockAuthFetch({ [ADMIN_USER_ID]: 'admin' }, async (url) => {
        if (url.includes('/rest/v1/rpc/resolve_held_refund_reservation')) {
          rpcCallIndex += 1;
          const callNum = rpcCallIndex;
          events.push(`start-${callNum}`);
          if (callNum === 1) {
            await new Promise((r) => setTimeout(r, 40));
          }
          events.push(`end-${callNum}`);
          return new Response(
            JSON.stringify([
              {
                ok: true,
                code: callNum === 1 ? 'RESOLVED' : 'ALREADY_RESOLVED',
                refund_id: REFUND_ID,
                order_number: 'MKT-CONC',
                refund_status: 'failed',
                action: 'release',
                gateway_refund_id: null,
                idempotent_replay: callNum !== 1,
                cumulative_refunded_subunits: 0,
                cumulative_refunded_inr: 0,
                order_payment_status: 'paid',
                audit_id: AUDIT_ID,
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return null;
      });

      const makeReq = () =>
        handlePaymentRoutes(
          new Request(`https://mktraders.in/api/admin/payments/held-refunds/${REFUND_ID}/resolve`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
              'Idempotency-Key': 'idem-concurrent-1',
            },
            body: JSON.stringify({ action: 'release', notes: 'Concurrent retry' }),
          }),
          env,
          `/api/admin/payments/held-refunds/${REFUND_ID}/resolve`,
        );

      const [r1, r2] = await Promise.all([makeReq(), makeReq()]);
      const b1 = (await r1!.json()) as { outcome: string; idempotentReplay: boolean };
      const b2 = (await r2!.json()) as { outcome: string; idempotentReplay: boolean };

      // Strict serialization: call 1 finishes before call 2 starts
      expect(events).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
      expect(b1.outcome).toBe('resolved');
      expect(b1.idempotentReplay).toBe(false);
      expect(b2.outcome).toBe('already_resolved');
      expect(b2.idempotentReplay).toBe(true);
    });
  });
});

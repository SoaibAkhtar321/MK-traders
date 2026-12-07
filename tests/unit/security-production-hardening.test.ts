import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../../worker/index';
import { sha256Hex } from '../../worker/lib/crypto';
import { checkLockoutStatus } from '../../worker/lib/rateLimit';
import { runtimeState } from '../../worker/lib/state';
import { verifyTurnstileToken } from '../../worker/lib/turnstile';
import type { Env } from '../../worker/types';

const SUPER_ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const CUSTOMER_A_ID = '33333333-3333-4333-8333-333333333333';
const CUSTOMER_B_ID = '44444444-4444-4444-8444-444444444444';

function makeProdEnv(overrides: Partial<Env> = {}): Env {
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

function mockSupabaseFetch(
  roleByUserId: Record<string, 'admin' | 'super_admin' | 'customer'>,
  extra?: (url: string, init?: RequestInit) => Response | Promise<Response> | null,
) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (extra) {
      const handled = await extra(url, init);
      if (handled) return handled;
    }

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
          email_confirmed_at: '2026-01-01T00:00:00Z',
          user_metadata: { full_name: 'Test User' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.includes('/rest/v1/user_roles') && (init?.method || 'GET').toUpperCase() === 'GET') {
      const match = url.match(/user_id=eq\.([^&]+)/);
      const uid = match ? decodeURIComponent(match[1]) : '';
      const role = roleByUserId[uid];
      return new Response(JSON.stringify(role ? [{ role }] : []), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes('/rest/v1/revoked_admin_sessions') && (init?.method || 'GET').toUpperCase() === 'GET') {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes('/rest/v1/rpc/check_rate_limit')) {
      return new Response(
        JSON.stringify([{ allowed: true, current_count: 1, retry_after_seconds: 0 }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.includes('/rest/v1/rate_limits') && (init?.method || 'GET').toUpperCase() === 'GET') {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes('/rest/v1/audit_logs') || url.includes('/rest/v1/push_subscriptions')) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Production Security & Reliability Hardening', () => {
  describe('1. /api/health diagnostic redaction in production', () => {
    it('redacts internal env and provider flags for unauthenticated callers in production', async () => {
      const env = makeProdEnv();
      const res = await worker.fetch(new Request('https://mktraders.in/api/health'), env);
      const body = (await res.json()) as Record<string, unknown>;

      expect(body.service).toBe('mk-traders-api');
      expect(typeof body.ready).toBe('boolean');
      expect(body.missingRequired).toBeUndefined();
      expect(body.supabaseConfigured).toBeUndefined();
      expect(body.sessionSecretConfigured).toBeUndefined();
      expect(body.turnstileConfigured).toBeUndefined();
      expect(body.adminMfaEnforced).toBeUndefined();
      expect(body.activePaymentProvider).toBeUndefined();
    });

    it('returns full diagnostics for authenticated admin callers in production', async () => {
      const env = makeProdEnv();
      mockSupabaseFetch({ [SUPER_ADMIN_ID]: 'super_admin' });

      const res = await worker.fetch(
        new Request('https://mktraders.in/api/health', {
          headers: { Authorization: `Bearer ${makeFakeJwt(SUPER_ADMIN_ID, 'owner@mktraders.in')}` },
        }),
        env,
      );
      const body = (await res.json()) as Record<string, unknown>;

      expect(body.supabaseConfigured).toBe(true);
      expect(Array.isArray(body.missingRequired)).toBe(true);
      expect(body.activePaymentProvider).toBeDefined();
    });
  });

  describe('2. Role demotion privilege revocation (POST /api/admin/roles)', () => {
    it('deletes elevated admin/super_admin rows in Supabase before upserting customer role', async () => {
      const env = makeProdEnv();
      const calls: Array<{ method: string; url: string }> = [];

      mockSupabaseFetch(
        { [SUPER_ADMIN_ID]: 'super_admin', [TARGET_ADMIN_ID]: 'admin' },
        (url, init) => {
          const method = (init?.method || 'GET').toUpperCase();
          if (url.includes('/rest/v1/user_roles') && (method === 'DELETE' || method === 'POST')) {
            calls.push({ method, url });
            return new Response(null, { status: 204 });
          }
          return null;
        },
      );

      const res = await worker.fetch(
        new Request('https://mktraders.in/api/admin/roles', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${makeFakeJwt(SUPER_ADMIN_ID, 'owner@mktraders.in')}`,
          },
          body: JSON.stringify({ userId: TARGET_ADMIN_ID, role: 'customer' }),
        }),
        env,
      );

      expect(res.status).toBe(201);
      expect(calls).toHaveLength(2);
      expect(calls[0].method).toBe('DELETE');
      expect(calls[0].url).toContain(`user_id=eq.${encodeURIComponent(TARGET_ADMIN_ID)}`);
      expect(calls[0].url).toContain('role=in.(admin,super_admin)');
      expect(calls[1].method).toBe('POST');
    });

    it('blocks self-demotion to customer from the active super_admin session', async () => {
      const env = makeProdEnv();
      mockSupabaseFetch({ [SUPER_ADMIN_ID]: 'super_admin' });

      const res = await worker.fetch(
        new Request('https://mktraders.in/api/admin/roles', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${makeFakeJwt(SUPER_ADMIN_ID, 'owner@mktraders.in')}`,
          },
          body: JSON.stringify({ userId: SUPER_ADMIN_ID, role: 'customer' }),
        }),
        env,
      );
      const body = (await res.json()) as { code?: string };

      expect(res.status).toBe(400);
      expect(body.code).toBe('SELF_DEMOTION_BLOCKED');
    });
  });

  describe('3. Auth lockout, logout revocation, and Turnstile hostname verification', () => {
    it('fails closed on checkLockoutStatus when Supabase query fails in production', async () => {
      const env = makeProdEnv();
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('db unavailable', { status: 503 }),
      );

      const status = await checkLockoutStatus(env, 'admin_login_fail:1.2.3.4:owner@mktraders.in');
      expect(status.locked).toBe(true);
      expect(status.retryAfterSeconds).toBeGreaterThan(0);
    });

    it('locks out an admin email after repeated failed logins distributed across distinct IPs', async () => {
      const env = {
        APP_ENV: 'development',
        SESSION_SECRET: 'dev-secret-0123456789abcdef012345',
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_ANON_KEY: 'test-anon-key',
      } as Env;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/auth/v1/token')) {
          return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      });

      const targetEmail = `distributed-${Date.now()}@mktraders.in`;
      for (let i = 1; i <= 9; i++) {
        const res = await worker.fetch(
          new Request('https://mktraders.in/api/admin/auth/login', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'CF-Connecting-IP': `198.51.100.${i}`,
            },
            body: JSON.stringify({ email: targetEmail, password: 'WrongPassword!' }),
          }),
          env,
        );
        expect(res.status).toBe(401);
      }

      // 10th failed attempt from a 10th IP triggers account-wide lockout
      const tenthRes = await worker.fetch(
        new Request('https://mktraders.in/api/admin/auth/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '198.51.100.10',
          },
          body: JSON.stringify({ email: targetEmail, password: 'WrongPassword!' }),
        }),
        env,
      );
      expect(tenthRes.status).toBe(429);

      // Subsequent attempt from yet another fresh IP is immediately blocked by account lockout
      const blockedRes = await worker.fetch(
        new Request('https://mktraders.in/api/admin/auth/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '203.0.113.99',
          },
          body: JSON.stringify({ email: targetEmail, password: 'WrongPassword!' }),
        }),
        env,
      );
      expect(blockedRes.status).toBe(429);
    });

    it('fails closed with 503 on admin logout if session revocation persistence fails in production', async () => {
      const env = makeProdEnv();
      const logoutAdminId = '55555555-5555-4555-8555-555555555555';
      mockSupabaseFetch({ [logoutAdminId]: 'super_admin' }, (url, init) => {
        if (url.includes('/rest/v1/revoked_admin_sessions') && init?.method === 'POST') {
          return new Response('write error', { status: 503 });
        }
        return null;
      });

      const res = await worker.fetch(
        new Request('https://mktraders.in/api/admin/auth/logout', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${makeFakeJwt(logoutAdminId, 'logout-owner@mktraders.in')}`,
          },
        }),
        env,
      );
      const body = (await res.json()) as { code?: string };

      expect(res.status).toBe(503);
      expect(body.code).toBe('LOGOUT_REVOCATION_FAILED');
    });

    it('rejects Turnstile tokens issued for a different hostname in production', async () => {
      const env = makeProdEnv({
        TURNSTILE_SECRET_KEY: 'test-turnstile-secret',
        APP_URL: 'https://mktraders.in',
      });
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, hostname: 'attacker-site.example' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const result = await verifyTurnstileToken(
        new Request('https://mktraders.in/api/enquiries', { method: 'POST' }),
        env,
        'valid-looking-token-12345',
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(403);
        const body = (await result.response.json()) as { code?: string };
        expect(body.code).toBe('TURNSTILE_HOSTNAME_MISMATCH');
      }
    });
  });

  describe('4. Verified review ownership scoping & customer persistence fail-closed', () => {
    it('queries Supabase orders strictly by user_id and rejects reviews from non-owner accounts', async () => {
      const env = makeProdEnv();
      let queriedOrdersUrl = '';

      mockSupabaseFetch({ [CUSTOMER_A_ID]: 'customer' }, (url) => {
        if (url.includes('/rest/v1/orders?')) {
          queriedOrdersUrl = url;
          return new Response(
            JSON.stringify([
              {
                order_number: 'MKT-OTHER',
                user_id: CUSTOMER_B_ID,
                payload: {
                  orderNumber: 'MKT-OTHER',
                  userId: CUSTOMER_B_ID,
                  paymentStatus: 'paid',
                  fulfillmentStatus: 'delivered',
                  customer: { email: 'victim@mktraders.in' },
                  items: [{ productId: 'prod-basmati-01' }],
                },
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return null;
      });

      const res = await worker.fetch(
        new Request('https://mktraders.in/api/products/prod-basmati-01/reviews', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${makeFakeJwt(CUSTOMER_A_ID, 'victim@mktraders.in')}`,
          },
          body: JSON.stringify({
            rating: 5,
            title: 'Great rice',
            body: 'Attempting review using only matching email address.',
          }),
        }),
        env,
      );

      expect(queriedOrdersUrl).toContain(`user_id=eq.${encodeURIComponent(CUSTOMER_A_ID)}`);
      expect(res.status).toBe(403);
      const body = (await res.json()) as { code?: string };
      expect(body.code).toBe('VERIFIED_PURCHASE_REQUIRED');
    });

    it('returns 502 on customer profile update when Supabase persistence fails', async () => {
      const env = makeProdEnv();
      mockSupabaseFetch({ [CUSTOMER_A_ID]: 'customer' }, (url, init) => {
        if (url.includes('/rest/v1/profiles') && init?.method === 'POST') {
          return new Response('db write failed', { status: 500 });
        }
        return null;
      });

      const res = await worker.fetch(
        new Request('https://mktraders.in/api/customer/profile', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${makeFakeJwt(CUSTOMER_A_ID, 'buyer@mktraders.in')}`,
          },
          body: JSON.stringify({ fullName: 'Buyer Name' }),
        }),
        env,
      );
      const body = (await res.json()) as { code?: string };
      expect(res.status).toBe(502);
      expect(body.code).toBe('PROFILE_PERSIST_FAILED');
    });

    it('fails closed with 503 on guest order claim when claim_guest_order RPC suffers a transient error', async () => {
      const env = makeProdEnv();
      const rawToken = 'secret-guest-claim-token-123';
      const tokenHash = await sha256Hex(rawToken);
      runtimeState.orders.push({
        orderNumber: 'MKT-CLAIM-TRANSIENT',
        userId: null,
        guestAccessTokenHash: tokenHash,
      });

      mockSupabaseFetch({ [CUSTOMER_A_ID]: 'customer' }, (url) => {
        if (url.includes('/rest/v1/rpc/claim_guest_order')) {
          return new Response('db timeout', { status: 503 });
        }
        return null;
      });

      const res = await worker.fetch(
        new Request('https://mktraders.in/api/customer/orders/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${makeFakeJwt(CUSTOMER_A_ID, 'buyer@mktraders.in')}`,
          },
          body: JSON.stringify({ orderNumber: 'MKT-CLAIM-TRANSIENT', accessToken: rawToken }),
        }),
        env,
      );
      const body = (await res.json()) as { code?: string };
      expect(res.status).toBe(503);
      expect(body.code).toBe('ORDER_CLAIM_UNAVAILABLE');
    });
  });

  describe('5. R2 media sandbox headers & malformed percent-encoding handling', () => {
    it('adds sandbox CSP, CORP, and downgrades non-allowlisted MIME types on /api/media/*', async () => {
      const fakeBucket = {
        async get() {
          return {
            body: new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode('<svg onload=alert(1)></svg>'));
                c.close();
              },
            }),
            httpEtag: '"etag-svg-1"',
            writeHttpMetadata(headers: Headers) {
              headers.set('content-type', 'image/svg+xml');
            },
          };
        },
      };
      const env = makeProdEnv({ MEDIA_BUCKET: fakeBucket as unknown as Env['MEDIA_BUCKET'] });

      const res = await worker.fetch(
        new Request('https://mktraders.in/api/media/products/test-file.svg'),
        env,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
      expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
      expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-site');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    });

    it('returns clean 400 responses instead of 500 on malformed percent-encoded URL parameters', async () => {
      const env = makeProdEnv();
      const [mediaRes, orderRes, reviewRes] = await Promise.all([
        worker.fetch(new Request('https://mktraders.in/api/media/products/%E0%A4%A'), env),
        worker.fetch(new Request('https://mktraders.in/api/orders/%E0%A4%A'), env),
        worker.fetch(new Request('https://mktraders.in/api/products/%E0%A4%A/reviews'), env),
      ]);

      expect(mediaRes.status).toBe(400);
      expect(orderRes.status).toBe(400);
      expect(reviewRes.status).toBe(400);
    });
  });

  describe('6. Rate limiting on admin CSV exports', () => {
    it('enforces rate limit on GET /api/admin/exports/revenue', async () => {
      const env = makeProdEnv();
      mockSupabaseFetch({ [SUPER_ADMIN_ID]: 'super_admin' }, (url) => {
        if (url.includes('/rest/v1/rpc/check_rate_limit')) {
          return new Response(
            JSON.stringify([{ allowed: false, current_count: 21, retry_after_seconds: 120 }]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return null;
      });

      const res = await worker.fetch(
        new Request('https://mktraders.in/api/admin/exports/revenue', {
          headers: {
            Authorization: `Bearer ${makeFakeJwt(SUPER_ADMIN_ID, 'owner@mktraders.in')}`,
          },
        }),
        env,
      );
      expect(res.status).toBe(429);
    });
  });
});

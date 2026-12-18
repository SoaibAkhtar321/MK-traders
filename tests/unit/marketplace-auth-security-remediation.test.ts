import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedTestProducts } from '../fixtures/isolatedProducts';
import {
  isAdminPath,
  resolvePostAuthDestination,
  sanitizeRedirectPath,
} from '../../src/services/authService';
import { isAdminMfaEnforced } from '../../worker/lib/env';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import { handleAuthRoutes } from '../../worker/modules/auth';
import { handleProductRoutes } from '../../worker/modules/products';
import { handleR2Routes } from '../../worker/modules/r2';
import type { Env } from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'production',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    SUPABASE_URL: 'https://remediation-test.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key-test',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-key-test',
    REQUIRE_ADMIN_MFA: 'false',
    ...overrides,
  } as Env;
}

function makeFakeJwt(sub: string, email: string, aal: 'aal1' | 'aal2' = 'aal2'): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = btoa(
    JSON.stringify({
      sub,
      email,
      aal,
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  );
  return `${header}.${payload}.signature`;
}

describe('MK Traders Marketplace Auth, Security, Catalog & R2 Remediation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetRuntimeState();
  });

  describe('1. Production MFA Enforcement Hardening', () => {
    it('enforces admin MFA unconditionally in production even if REQUIRE_ADMIN_MFA=false', () => {
      expect(
        isAdminMfaEnforced(makeEnv({ APP_ENV: 'production', REQUIRE_ADMIN_MFA: 'false' })),
      ).toBe(true);
      expect(
        isAdminMfaEnforced(makeEnv({ APP_ENV: 'production', REQUIRE_ADMIN_MFA: '0' })),
      ).toBe(true);
      expect(
        isAdminMfaEnforced(makeEnv({ APP_ENV: 'production', REQUIRE_ADMIN_MFA: undefined })),
      ).toBe(true);
    });

    it('still honors explicit REQUIRE_ADMIN_MFA flag in non-production environments', () => {
      expect(
        isAdminMfaEnforced(makeEnv({ APP_ENV: 'development', REQUIRE_ADMIN_MFA: 'false' })),
      ).toBe(false);
      expect(
        isAdminMfaEnforced(makeEnv({ APP_ENV: 'development', REQUIRE_ADMIN_MFA: 'true' })),
      ).toBe(true);
      expect(
        isAdminMfaEnforced(makeEnv({ APP_ENV: 'staging', REQUIRE_ADMIN_MFA: 'false' })),
      ).toBe(false);
      expect(
        isAdminMfaEnforced(makeEnv({ APP_ENV: 'staging', REQUIRE_ADMIN_MFA: 'true' })),
      ).toBe(true);
    });
  });

  describe('2. Unified Post-Auth Redirect Safety & Role Routing', () => {
    it('routes customers to homepage by default and returns them to previous safe shopping pages', () => {
      expect(resolvePostAuthDestination(null, { isAdmin: false })).toBe('/');
      expect(resolvePostAuthDestination('', { isAdmin: false })).toBe('/');
      expect(resolvePostAuthDestination('/category/rice', { isAdmin: false })).toBe(
        '/category/rice',
      );
      expect(resolvePostAuthDestination('/product/1121-basmati?pack=5kg', { isAdmin: false })).toBe(
        '/product/1121-basmati?pack=5kg',
      );
      expect(resolvePostAuthDestination('/checkout', { isAdmin: false })).toBe('/checkout');
    });

    it('never routes customers into admin paths or external/open-redirect targets', () => {
      expect(resolvePostAuthDestination('/admin', { isAdmin: false })).toBe('/');
      expect(resolvePostAuthDestination('/admin/dashboard', { isAdmin: false })).toBe('/');
      expect(resolvePostAuthDestination('/admin/orders', { isAdmin: false })).toBe('/');
      expect(resolvePostAuthDestination('//evil.com/phish', { isAdmin: false })).toBe('/');
      expect(resolvePostAuthDestination('https://evil.com', { isAdmin: false })).toBe('/');
      expect(resolvePostAuthDestination('javascript:alert(1)', { isAdmin: false })).toBe('/');
      expect(resolvePostAuthDestination('/login', { isAdmin: false })).toBe('/');
      expect(resolvePostAuthDestination('/forgot-password', { isAdmin: false })).toBe('/');
      expect(resolvePostAuthDestination('/reset-password', { isAdmin: false })).toBe('/');
    });

    it('routes verified admins to /admin/dashboard or their requested /admin/* subpath', () => {
      expect(resolvePostAuthDestination(null, { isAdmin: true })).toBe('/admin/dashboard');
      expect(resolvePostAuthDestination('/', { isAdmin: true })).toBe('/admin/dashboard');
      expect(resolvePostAuthDestination('/admin', { isAdmin: true })).toBe('/admin/dashboard');
      expect(resolvePostAuthDestination('/admin/login', { isAdmin: true })).toBe('/admin/dashboard');
      expect(resolvePostAuthDestination('/admin/orders?status=pending', { isAdmin: true })).toBe(
        '/admin/orders?status=pending',
      );
      expect(resolvePostAuthDestination('/category/honey', { isAdmin: true })).toBe(
        '/admin/dashboard',
      );
      expect(isAdminPath('/admin')).toBe(true);
      expect(isAdminPath('/admin/products')).toBe(true);
      expect(isAdminPath('/administrator')).toBe(false);
    });

    it('blocks auth loops in sanitizeRedirectPath while preserving default fallback', () => {
      expect(sanitizeRedirectPath('/forgot-password')).toBe('/account');
      expect(sanitizeRedirectPath('/reset-password')).toBe('/account');
      expect(sanitizeRedirectPath('//attacker.example')).toBe('/account');
      expect(sanitizeRedirectPath('/shop', '/')).toBe('/shop');
    });
  });

  describe('3. Unified Auth Session & Role Resolution API', () => {
    it('returns 401 when GET /api/auth/session is called without a bearer token', async () => {
      const env = makeEnv();
      const req = new Request('https://mktraders.in/api/auth/session', { method: 'GET' });
      const res = await handleAuthRoutes(req, env, '/api/auth/session');
      expect(res).not.toBeNull();
      expect(res!.status).toBe(401);
      expect(res!.headers.get('Cache-Control')).toContain('no-store');
    });

    it('resolves customer role server-side on GET /api/auth/session with isAdmin=false', async () => {
      const env = makeEnv();
      const token = makeFakeJwt('cust-100', 'customer@example.com', 'aal1');
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith('/auth/v1/user')) {
          return new Response(
            JSON.stringify({
              id: 'cust-100',
              email: 'customer@example.com',
              email_confirmed_at: '2026-01-01T00:00:00Z',
              user_metadata: { full_name: 'Buyer One' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/rest/v1/user_roles')) {
          return new Response(JSON.stringify([{ role: 'customer', is_staff: false }]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      const req = new Request('https://mktraders.in/api/auth/session', {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
      const res = await handleAuthRoutes(req, env, '/api/auth/session');
      expect(res).not.toBeNull();
      expect(res!.status).toBe(200);
      expect(res!.headers.get('Cache-Control')).toContain('no-store');
      const body = (await res!.json()) as {
        ok: boolean;
        user: { role: string; isAdmin: boolean };
        mfaRequired: boolean;
      };
      expect(body.ok).toBe(true);
      expect(body.user.role).toBe('customer');
      expect(body.user.isAdmin).toBe(false);
      expect(body.mfaRequired).toBe(false);
    });

    it('resolves verified admin role and enforces mfaRequired in production when AAL1', async () => {
      const env = makeEnv({ APP_ENV: 'production', REQUIRE_ADMIN_MFA: 'false' });
      const aal1Token = makeFakeJwt('admin-100', 'owner@mktraders.in', 'aal1');
      const aal2Token = makeFakeJwt('admin-100', 'owner@mktraders.in', 'aal2');

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith('/auth/v1/user')) {
          return new Response(
            JSON.stringify({
              id: 'admin-100',
              email: 'owner@mktraders.in',
              email_confirmed_at: '2026-01-01T00:00:00Z',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/rest/v1/user_roles')) {
          return new Response(JSON.stringify([{ role: 'super_admin', is_staff: true }]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      const aal1Res = await handleAuthRoutes(
        new Request('https://mktraders.in/api/auth/session', {
          method: 'GET',
          headers: { Authorization: `Bearer ${aal1Token}` },
        }),
        env,
        '/api/auth/session',
      );
      expect(aal1Res!.status).toBe(200);
      const aal1Body = (await aal1Res!.json()) as {
        user: { role: string; isAdmin: boolean };
        mfaEnforced: boolean;
        mfaRequired: boolean;
      };
      expect(aal1Body.user.role).toBe('super_admin');
      expect(aal1Body.user.isAdmin).toBe(true);
      expect(aal1Body.mfaEnforced).toBe(true);
      expect(aal1Body.mfaRequired).toBe(true);

      const aal2Res = await handleAuthRoutes(
        new Request('https://mktraders.in/api/auth/session', {
          method: 'GET',
          headers: { Authorization: `Bearer ${aal2Token}` },
        }),
        env,
        '/api/auth/session',
      );
      expect(aal2Res!.status).toBe(200);
      const aal2Body = (await aal2Res!.json()) as { mfaRequired: boolean };
      expect(aal2Body.mfaRequired).toBe(false);
    });

    it('blocks non-admin customers from accessing admin APIs (403 ADMIN_ACCESS_REQUIRED)', async () => {
      const env = makeEnv();
      const customerToken = makeFakeJwt('cust-200', 'shopper@example.com', 'aal2');
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith('/auth/v1/user')) {
          return new Response(
            JSON.stringify({ id: 'cust-200', email: 'shopper@example.com' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/rest/v1/user_roles')) {
          return new Response(JSON.stringify([{ role: 'customer', is_staff: false }]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      const res = await handleProductRoutes(
        new Request('https://mktraders.in/api/admin/products', {
          method: 'GET',
          headers: { Authorization: `Bearer ${customerToken}` },
        }),
        env,
        '/api/admin/products',
      );
      expect(res).not.toBeNull();
      expect(res!.status).toBe(403);
      const body = (await res!.json()) as { code: string };
      expect(body.code).toBe('ADMIN_ACCESS_REQUIRED');
    });
  });

  describe('4. Public Catalog Category Isolation & Draft Exclusion', () => {
    it('never exposes draft or archived products on public GET /api/products and isolates category queries', async () => {
      const env = makeEnv({
        APP_ENV: 'development',
        SUPABASE_URL: undefined,
        SUPABASE_ANON_KEY: undefined,
        SUPABASE_SERVICE_ROLE_KEY: undefined,
      });

      seedTestProducts();
      // Inject a draft product into in-memory catalog overrides for verification
      const sample = runtimeState.products[0];
      runtimeState.products.push({
        ...sample,
        id: 'test-draft-secret-item',
        slug: 'test-draft-secret-item',
        name: 'Draft Unpublished Item',
        status: 'draft',
      });

      const allRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/products', { method: 'GET' }),
        env,
        '/api/products',
      );
      expect(allRes).not.toBeNull();
      expect(allRes!.status).toBe(200);
      const allData = (await allRes!.json()) as { products: Array<{ id: string; status?: string }> };
      expect(allData.products.some((p) => p.id === 'test-draft-secret-item')).toBe(false);
      expect(allData.products.every((p) => p.status !== 'draft' && p.status !== 'archived')).toBe(
        true,
      );

      const riceRes = await handleProductRoutes(
        new Request('https://mktraders.in/api/products?category=rice', { method: 'GET' }),
        env,
        '/api/products',
      );
      expect(riceRes).not.toBeNull();
      expect(riceRes!.status).toBe(200);
      const riceData = (await riceRes!.json()) as {
        products: Array<{ id: string; category: string }>;
      };
      expect(riceData.products.length).toBeGreaterThan(0);
      expect(riceData.products.every((p) => p.category === 'rice')).toBe(true);
    });
  });

  describe('5. Honest R2 Unbound Error Handling (No Silent Fallback)', () => {
    it('returns explicit 503 R2_NOT_BOUND on upload when MEDIA_BUCKET is unbound', async () => {
      const env = makeEnv({ MEDIA_BUCKET: undefined });
      const adminToken = makeFakeJwt('admin-r2', 'owner@mktraders.in', 'aal2');

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith('/auth/v1/user')) {
          return new Response(
            JSON.stringify({ id: 'admin-r2', email: 'owner@mktraders.in' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/rest/v1/user_roles')) {
          return new Response(JSON.stringify([{ role: 'super_admin', is_staff: true }]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/rest/v1/rpc/check_rate_limit')) {
          return new Response(
            JSON.stringify([{ allowed: true, remaining: 29, reset_in_seconds: 60 }]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      const form = new FormData();
      form.append('file', new Blob(['fake-image'], { type: 'image/jpeg' }), 'sample.jpg');
      form.append('folder', 'products');

      const res = await handleR2Routes(
        new Request('https://mktraders.in/api/admin/uploads/r2', {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` },
          body: form,
        }),
        env,
        '/api/admin/uploads/r2',
      );

      expect(res).not.toBeNull();
      expect(res!.status).toBe(503);
      const body = (await res!.json()) as { ok: boolean; code: string; error: string };
      expect(body.ok).toBe(false);
      expect(body.code).toBe('R2_NOT_BOUND');
      expect(body.error.toLowerCase()).toContain('r2');
    });
  });

  describe('6. Storefront Structure, FAQ & Admin Cleanup Guards', () => {
    it('removes About Us section from HomePage and mounts HomepageFaqSection immediately before footer', () => {
      const homeSrc = readFileSync(join(process.cwd(), 'src/views/HomePage.tsx'), 'utf8');
      expect(homeSrc).toContain('<HomepageFaqSection />');
      expect(homeSrc).not.toContain('About MK Traders');
      expect(homeSrc).not.toContain('Meet the Founder');

      const faqSrc = readFileSync(
        join(process.cwd(), 'src/components/HomepageFaqSection.tsx'),
        'utf8',
      );
      const faqLower = faqSrc.toLowerCase();
      expect(faqSrc).toContain('aria-expanded');
      expect(faqSrc).toContain('aria-controls');
      expect(faqSrc).toContain('role="region"');
      expect(faqLower).toContain('minimum order quantities');
      expect(faqLower).toContain('bulk');
      expect(faqLower).toContain('international shipping');
      expect(faqLower).toContain('quotation');
      expect(faqLower).toContain('payment methods');
      expect(faqLower).toContain('track my order');
      expect(faqLower).toContain('product samples');
      expect(faqLower).toContain('contact mk traders');

      const aboutSrc = readFileSync(join(process.cwd(), 'src/views/AboutPage.tsx'), 'utf8');
      expect(aboutSrc.length).toBeGreaterThan(200);
    });

    it('removes public Store Admin footer link and standalone admin login / base64 R2 fallback', () => {
      const layoutSrc = readFileSync(join(process.cwd(), 'src/components/Layout.tsx'), 'utf8');
      expect(layoutSrc).not.toContain('Store Admin');

      const adminSrc = readFileSync(join(process.cwd(), 'src/views/AdminPage.tsx'), 'utf8');
      expect(adminSrc).not.toContain('handleSupabaseAdminLogin');
      expect(adminSrc).not.toContain('compressImageFileToDataUrl');

      const bannersSrc = readFileSync(
        join(process.cwd(), 'src/components/admin/AdminBannersTab.tsx'),
        'utf8',
      );
      expect(bannersSrc).not.toContain('readAsDataURL');

      const categoriesSrc = readFileSync(
        join(process.cwd(), 'src/components/admin/AdminCategoriesTab.tsx'),
        'utf8',
      );
      expect(categoriesSrc).not.toContain('readAsDataURL');
    });
  });
});

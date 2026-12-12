import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertSafePostgrestColumn,
  buildPostgrestEqFilter,
  buildPostgrestInFilter,
  buildPostgrestOrIlikeFilter,
  isSafeSupabaseTablePath,
  quotePostgrestLogicValue,
  sanitizePostgrestIlikeTerm,
} from '../../worker/lib/postgrest';
import { listPaymentsForOrder, resetRuntimeState, supabaseAdminFetch } from '../../worker/lib/state';
import { loadAuthoritativeProducts } from '../../worker/modules/orders';
import { handleProductRoutes } from '../../worker/modules/products';
import type { Env } from '../../worker/types';

function makeSupabaseEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'production',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    SUPABASE_URL: 'https://sqli-audit.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key-test',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-key-test',
    ...overrides,
  } as Env;
}

describe('SQL & PostgREST Query Injection Hardening', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetRuntimeState();
  });

  describe('1. PostgREST Query Builder Unit Safeguards', () => {
    it('strips PostgREST logic metacharacters and escapes SQL ILIKE wildcards', () => {
      // Logic-tree breakout & quote/backslash characters stripped
      expect(sanitizePostgrestIlikeTerm('rice),status.eq.draft')).toBe('ricestatus.eq.draft');
      expect(sanitizePostgrestIlikeTerm('honey\\",id.neq.0')).toBe('honeyid.neq.0');

      // SQL ILIKE wildcards % and _ are escaped so PostgreSQL matches them literally
      expect(sanitizePostgrestIlikeTerm('100% raw_honey')).toBe('100\\% raw\\_honey');
      expect(sanitizePostgrestIlikeTerm('order_rzp_123')).toBe('order\\_rzp\\_123');

      // Pure metacharacter / control-char payloads produce empty term and skip filter (no ilike.** scan)
      expect(sanitizePostgrestIlikeTerm('***(),"\\\x00\r\n')).toBe('');
      expect(buildPostgrestOrIlikeFilter(['name', 'slug'], '***(),"\\')).toBeNull();
    });

    it('rejects non-identifier column names passed to filter builders', () => {
      expect(() => assertSafePostgrestColumn('name; DROP TABLE products--')).toThrow();
      expect(() => assertSafePostgrestColumn('status.eq.draft')).toThrow();
      expect(assertSafePostgrestColumn('order_number')).toBe('order_number');
    });

    it('escapes backslashes and double quotes in PostgREST in.(...) lists', () => {
      const filter = buildPostgrestInFilter('id', ['prod-rice\\', ',status.eq.draft)', 'prod"1']);
      expect(filter).not.toBeNull();
      const decoded = decodeURIComponent(filter!);
      expect(decoded).toBe('id=in.("prod-rice\\\\",",status.eq.draft)","prod\\"1")');
    });

    it('rejects path traversal and control characters in supabaseAdminFetch tablePath', async () => {
      expect(isSafeSupabaseTablePath('products?status=eq.published')).toBe(true);
      expect(isSafeSupabaseTablePath('rpc/create_order_atomic')).toBe(true);
      expect(isSafeSupabaseTablePath('../auth/v1/admin/users')).toBe(false);
      expect(isSafeSupabaseTablePath('products/../../auth/v1/users')).toBe(false);
      expect(isSafeSupabaseTablePath('//evil.example/products')).toBe(false);
      expect(isSafeSupabaseTablePath('products\r\nX-Injected: 1')).toBe(false);

      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const res = await supabaseAdminFetch(makeSupabaseEnv(), '../auth/v1/admin/users');
      expect(res).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('enforces safe scalar quoting and allowlist validation', () => {
      const quoted = quotePostgrestLogicValue('MKT-1\\"),status.eq.paid');
      expect(decodeURIComponent(quoted)).toBe('"MKT-1\\\\\\"),status.eq.paid"');
      expect(buildPostgrestEqFilter('status', 'paid', { pattern: /^[a-z_]+$/ })).toBe(
        'status=eq.paid',
      );
      expect(
        buildPostgrestEqFilter('status', "paid' OR '1'='1", { pattern: /^[a-z_]+$/ }),
      ).toBeNull();
    });
  });

  describe('2. End-to-End Route & Checkout Query Injection Neutralization', () => {
    it('neutralizes PostgREST filter breakout and SQL wildcard payloads on public GET /api/products', async () => {
      const env = makeSupabaseEnv();
      const capturedUrls: string[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        capturedUrls.push(String(input));
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      const payload = encodeURIComponent('rice"),status.eq.draft,%_\\\' OR 1=1--');
      const res = await handleProductRoutes(
        new Request(`https://mktraders.in/api/products?q=${payload}`, { method: 'GET' }),
        env,
        '/api/products',
      );

      expect(res).not.toBeNull();
      expect(res!.status).toBe(200);
      expect(capturedUrls).toHaveLength(1);

      const parsedUrl = new URL(capturedUrls[0]);
      // status=eq.published remains enforced and untouched
      expect(parsedUrl.searchParams.get('status')).toBe('eq.published');
      const orParam = parsedUrl.searchParams.get('or') || '';
      // Must contain exactly 2 predicates (name.ilike and slug.ilike), never injected status.eq.draft
      expect(orParam).toMatch(/^\(name\.ilike\.\*[^,()"]+\*,slug\.ilike\.\*[^,()"]+\*\)$/);
      // SQL wildcards % and _ are escaped inside the pattern
      expect(orParam).toContain('\\%\\_');
      expect(orParam).not.toContain('",');
    });

    it('neutralizes trailing-backslash quote breakout in loadAuthoritativeProducts in.(...) lookup', async () => {
      const env = makeSupabaseEnv();
      const capturedUrls: string[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        capturedUrls.push(String(input));
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      const res = await loadAuthoritativeProducts(env, [
        'prod-rice-1121\\',
        ',status.eq.draft)',
      ]);
      expect(res.ok).toBe(true);
      expect(capturedUrls).toHaveLength(1);

      const parsedUrl = new URL(capturedUrls[0]);
      const idParam = parsedUrl.searchParams.get('id') || '';
      // Trailing backslash must be escaped as \\ so the closing quote cannot be escaped
      expect(idParam).toBe('in.("prod-rice-1121\\\\",",status.eq.draft)")');
    });

    it('safely quotes orderNumber inside or=(...) in listPaymentsForOrder', async () => {
      const env = makeSupabaseEnv();
      const capturedUrls: string[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        capturedUrls.push(String(input));
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      await listPaymentsForOrder(
        env,
        'MKT-100),status.eq.captured,or=(id.neq.0',
        '00000000-0000-0000-0000-000000000099',
      );

      expect(capturedUrls).toHaveLength(1);
      const parsedUrl = new URL(capturedUrls[0]);
      const orParam = parsedUrl.searchParams.get('or') || '';
      expect(orParam).toBe(
        '(order_id.eq.00000000-0000-0000-0000-000000000099,order_number.eq."MKT-100),status.eq.captured,or=(id.neq.0")',
      );
    });

    it('leaves zero ad-hoc safeQ regexes across worker modules', () => {
      const files = [
        'worker/modules/products.ts',
        'worker/modules/admin.ts',
        'worker/modules/orders.ts',
        'worker/modules/enquiries.ts',
      ];
      for (const relPath of files) {
        const src = readFileSync(join(process.cwd(), relPath), 'utf8');
        expect(src).not.toContain('.replace(/[*(),]/g');
      }
    });
  });
});

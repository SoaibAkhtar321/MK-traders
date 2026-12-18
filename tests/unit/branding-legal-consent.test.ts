import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGAL_POLICY_VERSION } from '../../src/config/legal';
import { CATEGORIES } from '../../src/data/categories';
import { FAQ_GROUPS } from '../../src/data/faqs';
import { PRODUCTS, seedTestProducts } from '../fixtures/isolatedProducts';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import { handleAuthRoutes } from '../../worker/modules/auth';
import { handleCustomerRoutes } from '../../worker/modules/customer';
import { handleEnquiryRoutes } from '../../worker/modules/enquiries';
import { handleOrderRoutes } from '../../worker/modules/orders';
import { handlePaymentRoutes } from '../../worker/modules/payments';
import { handleStorefrontRoutes } from '../../worker/modules/storefront';
import type { Env } from '../../worker/types';

const ROOT = process.cwd();

function makeDevEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    ...overrides,
  };
}

const SAMPLE_CUSTOMER = {
  fullName: 'Aarav Sharma',
  email: 'aarav@example.com',
  phone: '9876543210',
  houseBuilding: '42 Civil Lines',
  streetArea: 'Rampur Road',
  city: 'Rampur',
  state: 'Uttar Pradesh',
  postalCode: '244901',
  countryCode: 'IN',
  countryName: 'India',
};

const SAMPLE_PRODUCT = PRODUCTS[0];
const SAMPLE_VARIANT = SAMPLE_PRODUCT.variants[0];

describe('MK Traders Branding, About Us, Legal Pages & Customer Consent', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetRuntimeState();
    seedTestProducts();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('1. Signup Server-Side Consent Validation & Recording', () => {
    it('rejects POST /api/auth/signup with 400 CONSENT_REQUIRED when acceptedTerms is missing or false', async () => {
      const env = makeDevEnv({
        SUPABASE_URL: 'https://demo.supabase.co',
        SUPABASE_ANON_KEY: 'anon-key',
      });

      const reqMissing = new Request('https://mktraders.in/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.10' },
        body: JSON.stringify({
          fullName: 'Aarav Sharma',
          email: 'aarav.noconsent@example.com',
          password: 'Password123!',
        }),
      });
      const resMissing = await handleAuthRoutes(reqMissing, env, '/api/auth/signup');
      expect(resMissing?.status).toBe(400);
      const dataMissing = (await resMissing?.json()) as { code?: string };
      expect(dataMissing.code).toBe('CONSENT_REQUIRED');

      const reqFalse = new Request('https://mktraders.in/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.11' },
        body: JSON.stringify({
          fullName: 'Aarav Sharma',
          email: 'aarav.false@example.com',
          password: 'Password123!',
          acceptedTerms: false,
        }),
      });
      const resFalse = await handleAuthRoutes(reqFalse, env, '/api/auth/signup');
      expect(resFalse?.status).toBe(400);
      const dataFalse = (await resFalse?.json()) as { code?: string };
      expect(dataFalse.code).toBe('CONSENT_REQUIRED');
    });

    it('rejects outdated policyVersion on signup and persists append-only terms + optional marketing consent on valid signup', async () => {
      const env = makeDevEnv({
        SUPABASE_URL: 'https://demo.supabase.co',
        SUPABASE_ANON_KEY: 'anon-key',
      });

      const outdatedReq = new Request('https://mktraders.in/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.12' },
        body: JSON.stringify({
          fullName: 'Aarav Sharma',
          email: 'aarav.old@example.com',
          password: 'Password123!',
          acceptedTerms: true,
          policyVersion: '2020-01-v0',
        }),
      });
      const outdatedRes = await handleAuthRoutes(outdatedReq, env, '/api/auth/signup');
      expect(outdatedRes?.status).toBe(400);
      expect(((await outdatedRes?.json()) as { code?: string }).code).toBe('POLICY_VERSION_OUTDATED');

      const createdUuid = '11111111-1111-4111-8111-111111111111';
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            access_token: 'tok-123',
            refresh_token: 'ref-123',
            user: { id: createdUuid, email: 'aarav.valid@example.com' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ) as typeof fetch;

      const validReq = new Request('https://mktraders.in/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.13' },
        body: JSON.stringify({
          fullName: 'Aarav Sharma',
          email: 'aarav.valid@example.com',
          password: 'Password123!',
          acceptedTerms: true,
          marketingConsent: true,
          policyVersion: LEGAL_POLICY_VERSION,
        }),
      });
      const validRes = await handleAuthRoutes(validReq, env, '/api/auth/signup');
      expect(validRes?.status).toBe(201);
      const validBody = (await validRes?.json()) as { policyVersion?: string; marketingOptIn?: boolean };
      expect(validBody.policyVersion).toBe(LEGAL_POLICY_VERSION);
      expect(validBody.marketingOptIn).toBe(true);

      const userConsents = runtimeState.consentRecords.filter((r) => r.userId === createdUuid);
      expect(userConsents.some((r) => r.category === 'terms_and_privacy' && r.status === 'granted')).toBe(true);
      expect(userConsents.some((r) => r.category === 'marketing_communications' && r.status === 'granted')).toBe(true);
    });
  });

  describe('2. Authenticated Customer Consent API & Append-Only Marketing Withdrawal', () => {
    it('requires authentication on GET and POST /api/customer/consents', async () => {
      const env = makeDevEnv();
      const getRes = await handleCustomerRoutes(
        new Request('https://mktraders.in/api/customer/consents', { method: 'GET' }),
        env,
        '/api/customer/consents',
      );
      expect(getRes?.status).toBe(401);

      const postRes = await handleCustomerRoutes(
        new Request('https://mktraders.in/api/customer/consents', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ category: 'marketing_communications', status: 'granted' }),
        }),
        env,
        '/api/customer/consents',
      );
      expect(postRes?.status).toBe(401);
    });

    it('derives user ID strictly from JWT, ignores spoofed userId, and preserves append-only grant/withdraw history', async () => {
      const verifiedUserId = '22222222-2222-4222-8222-222222222222';
      const spoofedUserId = '99999999-9999-4999-8999-999999999999';
      const env = makeDevEnv({
        SUPABASE_URL: 'https://demo.supabase.co',
        SUPABASE_ANON_KEY: 'anon-key',
      });

      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            id: verifiedUserId,
            email: 'buyer@example.com',
            email_confirmed_at: '2026-04-01T00:00:00Z',
            app_metadata: { provider: 'google' },
            user_metadata: { full_name: 'Google Buyer' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ) as typeof fetch;

      // Initial GET: hasAcceptedCurrentPolicy should be false
      const initRes = await handleCustomerRoutes(
        new Request('https://mktraders.in/api/customer/consents', {
          method: 'GET',
          headers: { Authorization: 'Bearer valid-jwt' },
        }),
        env,
        '/api/customer/consents',
      );
      expect(initRes?.status).toBe(200);
      const initBody = (await initRes?.json()) as {
        consents: { hasAcceptedCurrentPolicy: boolean; marketingOptIn: boolean };
      };
      expect(initBody.consents.hasAcceptedCurrentPolicy).toBe(false);
      expect(initBody.consents.marketingOptIn).toBe(false);

      // POST policy acceptance + marketing opt-in while attempting to spoof userId
      const grantRes = await handleCustomerRoutes(
        new Request('https://mktraders.in/api/customer/consents', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer valid-jwt',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            userId: spoofedUserId,
            acceptCurrentPolicy: true,
            marketingConsent: true,
            source: 'oauth_acknowledgement',
            policyVersion: LEGAL_POLICY_VERSION,
          }),
        }),
        env,
        '/api/customer/consents',
      );
      expect(grantRes?.status).toBe(200);
      const grantBody = (await grantRes?.json()) as {
        consents: { hasAcceptedCurrentPolicy: boolean; marketingOptIn: boolean; history: unknown[] };
      };
      expect(grantBody.consents.hasAcceptedCurrentPolicy).toBe(true);
      expect(grantBody.consents.marketingOptIn).toBe(true);

      // Verify spoofed userId received ZERO records
      expect(runtimeState.consentRecords.filter((r) => r.userId === spoofedUserId).length).toBe(0);

      // Withdraw marketing consent — must append a new row, never overwrite prior grant
      await new Promise((r) => setTimeout(r, 5));
      const withdrawRes = await handleCustomerRoutes(
        new Request('https://mktraders.in/api/customer/consents', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer valid-jwt',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            category: 'marketing_communications',
            status: 'withdrawn',
            source: 'account_settings',
          }),
        }),
        env,
        '/api/customer/consents',
      );
      expect(withdrawRes?.status).toBe(200);
      const withdrawBody = (await withdrawRes?.json()) as {
        consents: { hasAcceptedCurrentPolicy: boolean; marketingOptIn: boolean; history: Array<{ category: string; status: string }> };
      };
      expect(withdrawBody.consents.hasAcceptedCurrentPolicy).toBe(true);
      expect(withdrawBody.consents.marketingOptIn).toBe(false);

      const marketingHistory = withdrawBody.consents.history.filter(
        (h) => h.category === 'marketing_communications',
      );
      expect(marketingHistory.length).toBe(2);
      expect(marketingHistory[0].status).toBe('withdrawn');
      expect(marketingHistory[1].status).toBe('granted');
    });
  });

  describe('3. Checkout, Payment, Enquiry & Restock Server-Side Consent Enforcement', () => {
    it('rejects POST /api/orders when acceptedTerms is missing or false, and records consent when accepted', async () => {
      const env = makeDevEnv();
      const basePayload = {
        items: [{ productId: SAMPLE_PRODUCT.id, variantId: SAMPLE_VARIANT.id, quantity: SAMPLE_VARIANT.minOrderQty }],
        customer: SAMPLE_CUSTOMER,
        shippingMethod: 'domestic_standard',
        paymentMethod: 'cod',
      };

      const rejected = await handleOrderRoutes(
        new Request('https://mktraders.in/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.30' },
          body: JSON.stringify(basePayload),
        }),
        env,
        '/api/orders',
      );
      expect(rejected?.status).toBe(400);
      expect(((await rejected?.json()) as { code?: string }).code).toBe('ORDER_TERMS_REQUIRED');

      const accepted = await handleOrderRoutes(
        new Request('https://mktraders.in/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.31' },
          body: JSON.stringify({
            ...basePayload,
            acceptedTerms: true,
            marketingConsent: true,
            policyVersion: LEGAL_POLICY_VERSION,
          }),
        }),
        env,
        '/api/orders',
      );
      expect(accepted?.status).toBe(201);
      const orderBody = (await accepted?.json()) as { orderNumber: string };
      const orderConsents = runtimeState.consentRecords.filter(
        (r) => r.referenceId === orderBody.orderNumber,
      );
      expect(orderConsents.some((r) => r.category === 'order_terms_acknowledgement' && r.status === 'granted')).toBe(true);
      expect(orderConsents.some((r) => r.category === 'marketing_communications' && r.status === 'granted')).toBe(true);
    });

    it('rejects POST /api/payments/create-order when acceptedTerms is false or omitted', async () => {
      const env = makeDevEnv({
        RAZORPAY_KEY_ID: 'rzp_test_123456',
        RAZORPAY_KEY_SECRET: 'rzp_secret_123456',
      });
      const res = await handlePaymentRoutes(
        new Request('https://mktraders.in/api/payments/create-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.40' },
          body: JSON.stringify({
            items: [{ productId: SAMPLE_PRODUCT.id, variantId: SAMPLE_VARIANT.id, quantity: SAMPLE_VARIANT.minOrderQty }],
            customer: SAMPLE_CUSTOMER,
            paymentMethod: 'upi',
            shippingMethod: 'domestic_standard',
          }),
        }),
        env,
        '/api/payments/create-order',
      );
      expect(res?.status).toBe(400);
      expect(((await res?.json()) as { code?: string }).code).toBe('ORDER_TERMS_REQUIRED');
    });

    it('records enquiry privacy notice and optional marketing consent on POST /api/enquiries and restock alert', async () => {
      const env = makeDevEnv();
      const enqRes = await handleEnquiryRoutes(
        new Request('https://mktraders.in/api/enquiries', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.50' },
          body: JSON.stringify({
            type: 'general',
            name: 'Meera Verma',
            email: 'meera@example.com',
            phone: '9876501234',
            message: 'Looking for festive copper gift boxes for Rampur delivery.',
            marketingConsent: false,
            consentSource: 'contact_form',
            policyVersion: LEGAL_POLICY_VERSION,
          }),
        }),
        env,
        '/api/enquiries',
      );
      expect(enqRes?.status).toBe(201);
      const enqBody = (await enqRes?.json()) as { referenceId: string };
      expect(
        runtimeState.consentRecords.some(
          (r) =>
            r.referenceId === enqBody.referenceId &&
            r.category === 'enquiry_privacy_notice' &&
            r.source === 'contact_form',
        ),
      ).toBe(true);
      expect(
        runtimeState.consentRecords.some(
          (r) => r.referenceId === enqBody.referenceId && r.category === 'marketing_communications',
        ),
      ).toBe(false);

      const restockRes = await handleStorefrontRoutes(
        new Request(`https://mktraders.in/api/products/${SAMPLE_PRODUCT.id}/notify-restock`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.51' },
          body: JSON.stringify({
            email: 'restock@example.com',
            policyVersion: LEGAL_POLICY_VERSION,
          }),
        }),
        env,
        `/api/products/${SAMPLE_PRODUCT.id}/notify-restock`,
      );
      expect(restockRes?.status).toBe(201);
      expect(
        runtimeState.consentRecords.some(
          (r) => r.referenceId === SAMPLE_PRODUCT.id && r.source === 'restock_alert',
        ),
      ).toBe(true);
    });
  });

  describe('4. Branding, Uploaded Assets, Legal Pages & Navigation Verification', () => {
    it('renders all 3 uploaded business assets and official BrandLogo on AboutPage without stock substitutions', () => {
      const aboutSrc = readFileSync(join(ROOT, 'src/views/AboutPage.tsx'), 'utf8');
      expect(aboutSrc).toContain('/assets/images/storefront_dual_proprietor_banner_1796926801319.jpg');
      expect(aboutSrc).toContain('/assets/images/brassware_shop_solo_1796863093649.jpg');
      expect(aboutSrc).toContain('/assets/aistudio/file_000000005a70821186d75ce9120b30ab_c1dff3cc.png');
      expect(aboutSrc).toContain('BrandLogo');
      expect(aboutSrc).not.toContain('unsplash.com');
      expect(aboutSrc).not.toContain('pexels.com');
    });

    it('includes DPDP Act 2023 disclosures, honest zero-tracker cookie audit, and policy versions in PolicyPage', () => {
      const policySrc = readFileSync(join(ROOT, 'src/views/PolicyPage.tsx'), 'utf8');
      expect(policySrc).toContain('Digital Personal Data Protection (DPDP) Act, 2023');
      expect(policySrc).toContain('PRIVACY_POLICY_VERSION');
      expect(policySrc).toContain('TERMS_POLICY_VERSION');
      expect(policySrc).toContain('Grievance Officer');
      expect(policySrc).toContain('does NOT run optional advertising trackers');
    });

    it('includes About Us, Privacy Policy, and Terms links across desktop & mobile navigation in Layout', () => {
      const layoutSrc = readFileSync(join(ROOT, 'src/components/Layout.tsx'), 'utf8');
      expect(layoutSrc).toContain('href="/about"');
      expect(layoutSrc).toContain('href="/privacy-policy"');
      expect(layoutSrc).toContain('href="/terms"');
      expect(layoutSrc).toContain('PolicyConsentGate');
    });

    it('migration 0032 defines append-only public.consent_records with RLS and immutability triggers', () => {
      const sql = readFileSync(
        join(ROOT, 'supabase/migrations/0033_customer_consent_records.sql'),
        'utf8',
      );
      expect(sql).toContain('create table if not exists public.consent_records');
      expect(sql).toContain('enable row level security');
      expect(sql).toContain('prevent_consent_records_mutation');
      expect(sql).toContain('auth.uid() = user_id');
    });
  });

  describe('5. Dedicated Information Pages, 9-Category FAQ & 4-Group Footer Architecture', () => {
    it('maintains dedicated Next.js routes for all Company, Support, Policy, and Shopping links', () => {
      const requiredRoutes = [
        'about',
        'contact',
        'faq',
        'bulk-orders',
        'shipping-policy',
        'returns-policy',
        'cancellation-policy',
        'privacy-policy',
        'terms',
        'track-order',
        'shop',
        'categories',
        'account',
      ];
      for (const route of requiredRoutes) {
        expect(
          existsSync(join(ROOT, 'src/app', route, 'page.tsx')),
          `Expected dedicated route src/app/${route}/page.tsx`,
        ).toBe(true);
      }
    });

    it('provides all 9 required FAQ categories with valid links and accessible accordion controls', () => {
      expect(FAQ_GROUPS.map((g) => g.group)).toEqual([
        'General Questions',
        'Account & Registration',
        'Products & Pricing',
        'Orders & Checkout',
        'Payments',
        'Shipping & Delivery',
        'Returns, Refunds & Cancellations',
        'Bulk Orders',
        'Privacy & Security',
      ]);

      const validCategorySlugs = new Set(CATEGORIES.map((c) => c.slug));
      const seenIds = new Set<string>();

      for (const group of FAQ_GROUPS) {
        expect(group.items.length).toBeGreaterThanOrEqual(3);
        for (const item of group.items) {
          expect(seenIds.has(item.id)).toBe(false);
          seenIds.add(item.id);
          expect(item.q.trim().length).toBeGreaterThan(10);
          expect(item.a.trim().length).toBeGreaterThan(20);
          for (const link of item.links || []) {
            if (link.href.startsWith('/category/')) {
              const slug = link.href.slice('/category/'.length);
              expect(validCategorySlugs.has(slug as never), `Invalid category slug ${slug}`).toBe(true);
            } else {
              const routePath = link.href.replace(/^\//, '').split('#')[0];
              expect(
                existsSync(join(ROOT, 'src/app', routePath, 'page.tsx')),
                `Broken FAQ link target: ${link.href}`,
              ).toBe(true);
            }
          }
        }
      }

      const faqPageSrc = readFileSync(join(ROOT, 'src/views/FaqPage.tsx'), 'utf8');
      expect(faqPageSrc).toContain('aria-expanded={isOpen}');
      expect(faqPageSrc).toContain('aria-controls={panelId}');
      expect(faqPageSrc).toContain('href="/contact"');
      expect(faqPageSrc).toContain('FAQ_GROUPS');
    });

    it('organizes the Footer into four clear groups (Company, Customer Service, Shopping, Legal) with dedicated links only', () => {
      const layoutSrc = readFileSync(join(ROOT, 'src/components/Layout.tsx'), 'utf8');
      const footerMatch = layoutSrc.match(/<footer[\s\S]*?<\/footer>/);
      expect(footerMatch).not.toBeNull();
      const footerHtml = footerMatch![0];

      // Four required section headings
      expect(footerHtml).toContain('Company');
      expect(footerHtml).toContain('Customer Service');
      expect(footerHtml).toContain('Shopping');
      expect(footerHtml).toContain('Legal');

      // All required footer routes
      for (const href of [
        '/about',
        '/contact',
        '/faq',
        '/bulk-orders',
        '/shipping-policy',
        '/returns-policy',
        '/cancellation-policy',
        '/track-order',
        '/shop',
        '/categories',
        '/account',
        '/privacy-policy',
        '/terms',
      ]) {
        expect(footerHtml, `Footer missing link to ${href}`).toContain(`href="${href}"`);
      }

      // Must not embed full FAQ content inside the footer
      expect(footerHtml).not.toContain('FAQ_GROUPS');
      expect(footerHtml).not.toContain('What is MK Traders and where are you located?');
    });
  });
});

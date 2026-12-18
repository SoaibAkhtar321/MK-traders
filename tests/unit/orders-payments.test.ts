import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS, seedTestProducts } from '../fixtures/isolatedProducts';
import { hmacSha256Hex } from '../../worker/lib/crypto';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import {
  computeOrderRequestHash,
  handleOrderRoutes,
  validateAndPriceOrderItems,
} from '../../worker/modules/orders';
import {
  detectGatewayConfig,
  handlePaymentRoutes,
} from '../../worker/modules/payments';
import type { Env } from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    ...overrides,
  } as Env;
}

const VALID_CUSTOMER = {
  fullName: 'Test Buyer',
  phone: '9876543210',
  email: 'buyer@mktraders.in',
  houseBuilding: 'House 12',
  streetArea: 'Market Road',
  city: 'Rampur',
  state: 'Uttar Pradesh',
  postalCode: '244927',
  countryCode: 'IN',
};

beforeEach(() => {
  seedTestProducts();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetRuntimeState();
});

describe('authoritative order pricing and request hashing', () => {
  it('rejects empty carts, missing products, and below-MOQ quantities', async () => {
    const env = makeEnv();

    const emptyRes = await validateAndPriceOrderItems(env, [], {
      shippingMethod: 'domestic_standard',
      countryCode: 'IN',
    });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) expect(emptyRes.code).toBe('EMPTY_ORDER_ITEMS');

    const missingProd = await validateAndPriceOrderItems(
      env,
      [{ productId: 'non-existent-sku', variantId: 'v-missing', quantity: 1 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(missingProd.ok).toBe(false);
    if (!missingProd.ok) expect(missingProd.code).toBe('PRODUCT_NOT_FOUND');

    // Default catalog products allow quantity 1 cleanly
    const singleQty = await validateAndPriceOrderItems(
      env,
      [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 1 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(singleQty.ok).toBe(true);

    // Explicit admin-configured MOQ > 1 in Supabase is still strictly enforced
    const baseProduct = PRODUCTS.find((p) => p.id === 'test-prod-rice-1121')!;
    const moqProduct = {
      ...baseProduct,
      variants: baseProduct.variants.map((v) =>
        v.id === 'v-rice-1121-25kg' ? { ...v, minOrderQty: 3 } : v,
      ),
    };
    const dbEnv = makeEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key-test',
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: 'test-prod-rice-1121',
            status: 'published',
            availability: 'in_stock',
            stock_quantity: 50,
            payload: moqProduct,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const belowMoq = await validateAndPriceOrderItems(
      dbEnv,
      [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(belowMoq.ok).toBe(false);
    if (!belowMoq.ok) expect(belowMoq.code).toBe('BELOW_MOQ');
  });

  it('computes authoritative standard pricing (no volume tiers), neutral domestic shipping, and GST', async () => {
    const env = makeEnv();
    // 5 x ₹2850 = 14250 INR (no volume discount tiers, neutral shipping null, 5% GST)
    const res = await validateAndPriceOrderItems(
      env,
      [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 5 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.items[0].volumeDiscountPercent).toBe(0);
      expect(res.items[0].unitPriceINR).toBe(2850);
      expect(res.volumeSavingsINR).toBe(0);
      expect(res.subtotalINR).toBe(14250);
      expect(res.shippingINR).toBeNull();
      expect(res.shippingLabel).toBe('Domestic Delivery (India)');
      expect(res.taxRatePercent).toBe(5);
      expect(res.taxINR).toBe(Math.round(14250 * 0.05));
      expect(res.totalINR).toBe(14250 + res.taxINR);
    }
  });

  it('fails closed (503 CATALOG_UNAVAILABLE) in production when Supabase is unconfigured or unreachable', async () => {
    // 1. Production without Supabase configured => 503 (never falls back to static PRODUCTS)
    const prodNoDb = makeEnv({ APP_ENV: 'production' });
    const resNoDb = await validateAndPriceOrderItems(
      prodNoDb,
      [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(resNoDb.ok).toBe(false);
    if (!resNoDb.ok) {
      expect(resNoDb.status).toBe(503);
      expect(resNoDb.code).toBe('CATALOG_UNAVAILABLE');
    }

    // 2. Production with Supabase configured, but Supabase returns HTTP 500 => 503 (no static fallback)
    const prodWithDb = makeEnv({
      APP_ENV: 'production',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key-test',
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'connection refused to pg_catalog' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const resDbDown = await validateAndPriceOrderItems(
      prodWithDb,
      [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(resDbDown.ok).toBe(false);
    if (!resDbDown.ok) {
      expect(resDbDown.status).toBe(503);
      expect(resDbDown.code).toBe('CATALOG_UNAVAILABLE');
      expect(resDbDown.message).not.toContain('pg_catalog');
    }
  });

  it('uses authoritative Supabase prices (overriding client/static prices) and never backfills missing DB products', async () => {
    const prodWithDb = makeEnv({
      APP_ENV: 'production',
      PAYMENT_MODE: 'live',
      SESSION_SECRET: 'prod-session-secret-0123456789abcdef',
      TURNSTILE_SECRET_KEY: 'turnstile-test-secret',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key-test',
      RAZORPAY_KEY_ID: 'rzp_live_key',
      RAZORPAY_KEY_SECRET: 'rzp_live_secret',
    });
    const baseProduct = PRODUCTS.find((p) => p.id === 'test-prod-rice-1121')!;
    const dbOverriddenProduct = {
      ...baseProduct,
      variants: baseProduct.variants.map((v) =>
        v.id === 'v-rice-1121-25kg' ? { ...v, priceINR: 3500 } : v,
      ),
    };

    // 1. Missing product in Supabase returns 400 PRODUCT_NOT_FOUND even though it exists in static PRODUCTS
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const missingInDb = await validateAndPriceOrderItems(
      prodWithDb,
      [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(missingInDb.ok).toBe(false);
    if (!missingInDb.ok) {
      expect(missingInDb.status).toBe(400);
      expect(missingInDb.code).toBe('PRODUCT_NOT_FOUND');
    }

    // 2. Changed Supabase price (₹3500 instead of static ₹2850, client tries ₹1) is authoritative on /api/payments/create-order
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('challenges.cloudflare.com/turnstile/v0/siteverify')) {
        return new Response(JSON.stringify({ success: true }), {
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
      if (url.includes('/rest/v1/products?')) {
        return new Response(
          JSON.stringify([
            {
              id: 'test-prod-rice-1121',
              status: 'published',
              availability: 'in_stock',
              stock_quantity: 20,
              payload: dbOverriddenProduct,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_auth_price' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/rpc/reserve_stock_atomic')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/bind_stock_reservation_gateway_order')) {
        return new Response(JSON.stringify(1), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/create_order_atomic')) {
        return new Response(
          JSON.stringify([{ order_id: '00000000-0000-0000-0000-000000000111', order_number: 'MKT-2026-AUTH', was_duplicate: false, conflict: false }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/orders?')) {
        return new Response(
          JSON.stringify([{ id: '00000000-0000-0000-0000-000000000111', order_number: 'MKT-2026-AUTH' }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/rpc/upsert_payment_ledger')) {
        return new Response(
          JSON.stringify([{ payment_id: 'pay-ledger-1', status: 'initiated', attempt_number: 1 }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/pending_payment_sessions')) {
        return new Response(null, { status: 201 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const payReq = new Request('https://mktraders.in/api/payments/create-order', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'cf-connecting-ip': '203.0.113.88',
      },
      body: JSON.stringify({
        paymentMethod: 'upi',
        shippingMethod: 'domestic_standard',
        acceptedTerms: true,
        turnstileToken: 'valid-turnstile-token',
        customer: VALID_CUSTOMER,
        items: [
          {
            productId: 'test-prod-rice-1121',
            variantId: 'v-rice-1121-25kg',
            quantity: 2,
            // Malicious client-supplied price must be completely ignored
            unitPriceINR: 1,
            lineTotalINR: 2,
          },
        ],
      }),
    });

    const payRes = await handlePaymentRoutes(payReq, prodWithDb, '/api/payments/create-order');
    expect(payRes?.status).toBe(200);
    const payBody = (await payRes?.json()) as {
      amountSubunits: number;
      verifiedPricing: { subtotalINR: number; taxINR: number; totalINR: number };
    };
    // 2 x ₹3500 = ₹7000 subtotal + 5% GST (₹350) = ₹7350 => 735000 paise
    expect(payBody.verifiedPricing.subtotalINR).toBe(7000);
    expect(payBody.verifiedPricing.taxINR).toBe(350);
    expect(payBody.verifiedPricing.totalINR).toBe(7350);
    expect(payBody.amountSubunits).toBe(735000);
  });

  it('rejects /api/orders checkout with 503 when Supabase catalog is down in production', async () => {
    const prodWithDb = makeEnv({
      APP_ENV: 'production',
      SESSION_SECRET: 'prod-session-secret-0123456789abcdef',
      TURNSTILE_SECRET_KEY: 'turnstile-test-secret',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key-test',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('challenges.cloudflare.com/turnstile/v0/siteverify')) {
        return new Response(JSON.stringify({ success: true }), {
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
      if (url.includes('/rest/v1/products?')) {
        return new Response(JSON.stringify({ code: '08006', message: 'database unavailable' }), {
          status: 503,
        });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const req = new Request('https://mktraders.in/api/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'cf-connecting-ip': '203.0.113.89',
      },
      body: JSON.stringify({
        paymentMethod: 'cod',
        shippingMethod: 'domestic_standard',
        acceptedTerms: true,
        turnstileToken: 'valid-turnstile-token',
        customer: VALID_CUSTOMER,
        items: [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      }),
    });

    const res = await handleOrderRoutes(req, prodWithDb, '/api/orders');
    expect(res?.status).toBe(503);
    const body = (await res?.json()) as { code?: string; error?: string };
    expect(body.code).toBe('CATALOG_UNAVAILABLE');
    expect(body.error).not.toContain('08006');
  });

  it('applies international export quote shipping rules and keeps promo codes disabled across environments', async () => {
    const devEnv = makeEnv({ APP_ENV: 'development' });
    const devPromo = await validateAndPriceOrderItems(
      devEnv,
      [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      { shippingMethod: 'domestic_standard', countryCode: 'AE', promoCode: 'DEMO10' },
    );
    expect(devPromo.ok).toBe(true);
    if (devPromo.ok) {
      expect(devPromo.shippingMethod).toBe('international_quote');
      expect(devPromo.shippingINR).toBeNull();
      expect(devPromo.taxINR).toBe(0);
      expect(devPromo.promoCode).toBeNull();
      expect(devPromo.discountINR).toBe(0);
    }

    const baseProduct = PRODUCTS.find((p) => p.id === 'test-prod-rice-1121')!;
    const mockDbCatalog = () =>
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              id: 'test-prod-rice-1121',
              status: 'published',
              availability: 'in_stock',
              stock_quantity: 50,
              payload: baseProduct,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    mockDbCatalog();
    const prodEnv = makeEnv({
      APP_ENV: 'production',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key-test',
    });
    const prodPromo = await validateAndPriceOrderItems(
      prodEnv,
      [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN', promoCode: 'DEMO10' },
    );
    expect(prodPromo.ok).toBe(true);
    if (prodPromo.ok) {
      expect(prodPromo.promoCode).toBeNull();
      expect(prodPromo.discountINR).toBe(0);
    }

    mockDbCatalog();
    const prodOptIn = await validateAndPriceOrderItems(
      makeEnv({
        APP_ENV: 'production',
        ENABLE_DEMO_PROMOS: 'true',
        SUPABASE_URL: 'https://test.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'srv-key-test',
      }),
      [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN', promoCode: 'WELCOME5' },
    );
    expect(prodOptIn.ok).toBe(true);
    if (prodOptIn.ok) {
      expect(prodOptIn.promoCode).toBeNull();
      expect(prodOptIn.discountINR).toBe(0);
    }
  });

  it('produces order-independent idempotency hashes', async () => {
    const hashA = await computeOrderRequestHash({
      items: [
        { productId: 'prod-b', variantId: 'v2', quantity: 3 },
        { productId: 'prod-a', variantId: 'v1', quantity: 2 },
      ],
      customer: {
        fullName: 'Aarav Sharma',
        phone: '+91 80573 84418',
        email: 'Buyer@Example.in',
        postalCode: '244927',
        countryCode: 'IN',
      },
      paymentMethod: 'upi',
      shippingMethod: 'domestic_standard',
      promoCode: null,
    });

    const hashB = await computeOrderRequestHash({
      items: [
        { productId: 'prod-a', variantId: 'v1', quantity: 2 },
        { productId: 'prod-b', variantId: 'v2', quantity: 3 },
      ],
      customer: {
        fullName: 'aarav sharma',
        phone: '+91 80573 84418',
        email: 'buyer@example.in',
        postalCode: '244927',
        countryCode: 'IN',
      },
      paymentMethod: 'upi',
      shippingMethod: 'domestic_standard',
      promoCode: '',
    });

    expect(hashA).toBe(hashB);
  });
});

describe('payment gateway config, bank transfer gating, and webhook security', () => {
  it('keeps unconfigured bank_transfer disabled in gateway config and rejects domestic create-order', async () => {
    const env = makeEnv({ APP_ENV: 'development' });
    const config = detectGatewayConfig(env);
    expect(config.bankTransferConfigured).toBe(false);
    expect(config.enabledMethods.bank_transfer).toBe(false);
    expect(config.demoPromosEnabled).toBe(false);

    const prodConfig = detectGatewayConfig(makeEnv({ APP_ENV: 'production' }));
    expect(prodConfig.demoPromosEnabled).toBe(false);

    const req = new Request('https://mktraders.in/api/payments/create-order', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'cf-connecting-ip': '203.0.113.55',
      },
      body: JSON.stringify({
        paymentMethod: 'bank_transfer',
        shippingMethod: 'domestic_standard',
        acceptedTerms: true,
        customer: VALID_CUSTOMER,
        items: [{ productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      }),
    });

    const res = await handlePaymentRoutes(req, env, '/api/payments/create-order');
    expect(res?.status).toBe(503);
    const body = (await res?.json()) as { code?: string };
    expect(body.code).toBe('BANK_TRANSFER_UNAVAILABLE');
  });

  it('rejects unsigned/invalid Razorpay webhooks and handles signed webhook replay idempotently', async () => {
    const webhookSecret = 'rzp_whsec_test_1234567890';
    const env = makeEnv({
      APP_ENV: 'development',
      RAZORPAY_WEBHOOK_SECRET: webhookSecret,
    });

    const orderNumber = `MKT-TEST-${Date.now()}`;
    const gatewayOrderId = `order_test_${Date.now()}`;
    runtimeState.orders.push({
      id: `ord-${Date.now()}`,
      orderNumber,
      paymentMethod: 'upi',
      paymentProvider: 'razorpay',
      paymentStatus: 'pending',
      fulfillmentStatus: 'pending',
      gatewayOrderId,
      totalINR: 5985,
      currency: 'INR',
      customer: {
        fullName: 'Unit Test Buyer',
        email: 'buyer@mktraders.in',
        phone: '+91 80573 84418',
      },
      items: [],
      createdAt: new Date().toISOString(),
    });

    const invalidReq = new Request('https://mktraders.in/api/payments/webhook/razorpay', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': 'deadbeef',
      },
      body: JSON.stringify({ event: 'payment.captured', payload: {} }),
    });
    const invalidRes = await handlePaymentRoutes(
      invalidReq,
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(invalidRes?.status).toBe(401);

    const payloadBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: `pay_test_${Date.now()}`,
            order_id: gatewayOrderId,
            amount: 598500,
            currency: 'INR',
          },
        },
        order: {
          entity: {
            id: gatewayOrderId,
            receipt: orderNumber,
            amount_paid: 598500,
            currency: 'INR',
          },
        },
      },
    });
    const sig = await hmacSha256Hex(webhookSecret, payloadBody);
    const eventId = `evt_unit_${Date.now()}`;

    const validReq1 = new Request('https://mktraders.in/api/payments/webhook/razorpay', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': sig,
        'x-razorpay-event-id': eventId,
      },
      body: payloadBody,
    });
    const validRes1 = await handlePaymentRoutes(
      validReq1,
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(validRes1?.status).toBe(200);
    const body1 = (await validRes1?.json()) as { received?: boolean; duplicate?: boolean };
    expect(body1.received).toBe(true);
    expect(body1.duplicate).not.toBe(true);

    const validReq2 = new Request('https://mktraders.in/api/payments/webhook/razorpay', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': sig,
        'x-razorpay-event-id': eventId,
      },
      body: payloadBody,
    });
    const validRes2 = await handlePaymentRoutes(
      validReq2,
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(validRes2?.status).toBe(200);
    const body2 = (await validRes2?.json()) as { received?: boolean; duplicate?: boolean };
    expect(body2.received).toBe(true);
    expect(body2.duplicate).toBe(true);
  });
});

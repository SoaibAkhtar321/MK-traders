import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getEffectiveUnitPriceINR } from '../../src/data/products';
import { PRODUCTS, seedTestProducts } from '../fixtures/isolatedProducts';
import { buildCartItemFromProduct, recalculateCartLine } from '../../src/lib/cartUtils';
import {
  clearPaymentGatewayClientCaches,
  fetchAuthoritativeOrderQuote,
  fetchPaymentGatewayConfig,
  fetchProductReviews,
} from '../../src/services/paymentGateway';
import { validateAndPriceOrderItems } from '../../worker/modules/orders';
import { resetRuntimeState } from '../../worker/lib/state';
import type { WorkerEnv } from '../../worker/types';

function makeDevEnv(): WorkerEnv {
  return {
    APP_ENV: 'development',
    ASSETS: { fetch: async () => new Response('ok') },
  };
}

describe('checkout stability, request deduplication, 429 handling & storefront cleanup', () => {
  beforeEach(() => {
    clearPaymentGatewayClientCaches();
    resetRuntimeState();
    seedTestProducts();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearPaymentGatewayClientCaches();
  });

  it('deduplicates concurrent and short-lived identical POST /api/orders/quote calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          items: [],
          pricing: {
            subtotalINR: 1200,
            volumeSavingsINR: 0,
            discountINR: 0,
            promoCode: null,
            shippingMethod: 'domestic_standard',
            shippingLabel: 'Domestic Delivery (India)',
            shippingINR: null,
            taxRatePercent: 5,
            taxINR: 60,
            totalINR: 1260,
            currency: 'INR',
            presentmentCurrency: 'INR',
            presentmentTotalSubunits: 126000,
          },
          paymentAvailability: {
            mode: 'sandbox',
            onlinePaymentsConfigured: false,
            internationalOnlinePaymentsConfigured: false,
            codEnabled: true,
            codAvailableForOrder: true,
            codMaxOrderINR: 50000,
            bankTransferConfigured: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const payload = {
      items: [{ productId: 'test-prod-honey-raw', variantId: 'v-honey-raw-1kg', quantity: 1 }],
      shippingMethod: 'domestic_standard' as const,
      countryCode: 'IN',
      currency: 'INR' as const,
    };

    // Concurrent calls coalesce into 1 network request
    const [resA, resB] = await Promise.all([
      fetchAuthoritativeOrderQuote(payload),
      fetchAuthoritativeOrderQuote(payload),
    ]);
    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Immediate subsequent call with identical payload reuses short cache (still 1 network call)
    const resC = await fetchAuthoritativeOrderQuote(payload);
    expect(resC.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('does not let an aborted first caller poison the shared in-flight quote for a second mount (React Strict Mode)', async () => {
    let resolveFetch!: (res: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const payload = {
      items: [{ productId: 'test-prod-honey-raw', variantId: 'v-honey-raw-5kg', quantity: 1 }],
      shippingMethod: 'domestic_standard' as const,
      countryCode: 'IN',
      currency: 'INR' as const,
    };

    const controller1 = new AbortController();
    const controller2 = new AbortController();

    // Simulate React Strict Mode: mount 1 starts fetch, immediately unmounts & aborts,
    // then mount 2 synchronously calls fetchAuthoritativeOrderQuote for the same payload.
    const mount1Promise = fetchAuthoritativeOrderQuote(payload, { signal: controller1.signal });
    controller1.abort();
    const mount2Promise = fetchAuthoritativeOrderQuote(payload, { signal: controller2.signal });

    const mount1Res = await mount1Promise;
    expect(mount1Res.ok).toBe(false);
    if (!mount1Res.ok) {
      expect(mount1Res.aborted).toBe(true);
    }

    resolveFetch(
      new Response(
        JSON.stringify({
          ok: true,
          items: [],
          pricing: {
            subtotalINR: 1850,
            volumeSavingsINR: 0,
            discountINR: 0,
            promoCode: null,
            shippingMethod: 'domestic_standard',
            shippingLabel: 'Domestic Delivery (India)',
            shippingINR: null,
            taxRatePercent: 5,
            taxINR: 93,
            totalINR: 1943,
            currency: 'INR',
            presentmentCurrency: 'INR',
            presentmentTotalSubunits: 194300,
          },
          paymentAvailability: {
            mode: 'sandbox',
            onlinePaymentsConfigured: false,
            internationalOnlinePaymentsConfigured: false,
            codEnabled: true,
            codAvailableForOrder: true,
            codMaxOrderINR: 50000,
            bankTransferConfigured: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const mount2Res = await mount2Promise;
    expect(mount2Res.ok).toBe(true);
    if (mount2Res.ok) {
      expect(mount2Res.data.pricing.totalINR).toBe(1943);
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('handles HTTP 429 on /api/orders/quote gracefully without retry loops', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'Too many requests. Please slow down and try again shortly.',
          retryAfterSeconds: 20,
        }),
        {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '20' },
        },
      ),
    );

    const payload = {
      items: [{ productId: 'test-prod-honey-raw', variantId: 'v-honey-raw-1kg', quantity: 1 }],
      shippingMethod: 'domestic_standard' as const,
      countryCode: 'IN',
      currency: 'INR' as const,
    };

    const first = await fetchAuthoritativeOrderQuote(payload);
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.status).toBe(429);
      expect(first.retryAfterSeconds).toBe(20);
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // During cooldown window, caller gets immediate 429 feedback without hammering server
    const second = await fetchAuthoritativeOrderQuote(payload);
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.status).toBe(429);
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('deduplicates GET /api/payments/config and GET /api/products/:id/reviews', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/payments/config')) {
        return new Response(
          JSON.stringify({
            mode: 'live',
            activeProvider: 'razorpay',
            preferredProvider: 'razorpay',
            codEnabled: true,
            codMaxOrderINR: 50000,
            onlinePaymentsConfigured: true,
            internationalOnlinePaymentsConfigured: false,
            bankTransferConfigured: false,
            supportedCurrencies: ['INR'],
            internationalCurrencies: [],
            providers: {
              razorpay: { configured: true, internationalEnabled: false, supportedCurrencies: ['INR'], keyId: 'rzp_test_123', webhookConfigured: true },
              paypal: { configured: false, clientId: null, env: 'sandbox', supportedCurrencies: [], webhookConfigured: false },
              stripe: { configured: false, indiaEligible: false, publishableKey: null, webhookConfigured: false },
              cashfree: { configured: false, env: 'sandbox', webhookConfigured: false },
            },
            enabledMethods: {
              cod: true,
              upi: true,
              card: true,
              netbanking: true,
              international_card: false,
              paypal: false,
              bank_transfer: false,
            },
            webhookPaths: {
              razorpay: '/api/payments/webhook/razorpay',
              paypal: '/api/payments/webhook/paypal',
              stripe: '/api/payments/webhook/stripe',
              cashfree: '/api/payments/webhook/cashfree',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ reviews: [], reviewCount: 0, averageRating: null }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    await Promise.all([fetchPaymentGatewayConfig(), fetchPaymentGatewayConfig()]);
    await fetchPaymentGatewayConfig();
    await Promise.all([
      fetchProductReviews('test-prod-honey-raw'),
      fetchProductReviews('test-prod-honey-raw'),
    ]);
    await fetchProductReviews('test-prod-honey-raw');

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('defaults all catalog product variants to minOrderQty 1 with zero volume discount tiers', () => {
    expect(PRODUCTS.length).toBeGreaterThan(0);
    for (const product of PRODUCTS) {
      for (const variant of product.variants) {
        expect(variant.minOrderQty).toBe(1);
        expect(variant.volumeDiscounts).toBeUndefined();
        const pricing10 = getEffectiveUnitPriceINR(variant, 10);
        expect(pricing10.discountPercent).toBe(0);
        expect(pricing10.unitPriceINR).toBe(variant.priceINR);
        expect(pricing10.lineTotalINR).toBe(variant.priceINR * 10);
      }
    }

    const honey = PRODUCTS.find((p) => p.id === 'test-prod-honey-raw')!;
    const variant = honey.variants[0];
    const line = buildCartItemFromProduct(honey, variant, 2);
    expect(line.quantity).toBe(2);
    const decreased = recalculateCartLine(line, 1);
    expect(decreased.quantity).toBe(1);
    expect(recalculateCartLine(decreased, 0).quantity).toBe(1);
  });

  it('normalizes domestic_express to neutral domestic delivery with no invented shipping rates', async () => {
    const honey = PRODUCTS.find((p) => p.id === 'test-prod-honey-raw')!;
    const variant = honey.variants[0];
    const res = await validateAndPriceOrderItems(
      makeDevEnv(),
      [{ productId: honey.id, variantId: variant.id, quantity: 1 }],
      { shippingMethod: 'domestic_express', countryCode: 'IN', promoCode: 'DEMO10' },
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.shippingMethod).toBe('domestic_standard');
      expect(res.shippingLabel).toBe('Domestic Delivery (India)');
      expect(res.shippingINR).toBeNull();
      expect(res.promoCode).toBeNull();
      expect(res.discountINR).toBe(0);
      expect(res.volumeSavingsINR).toBe(0);
      expect(res.totalINR).toBe(res.subtotalINR + res.taxINR);
    }
  });
});

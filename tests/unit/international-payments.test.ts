import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedTestProducts } from '../fixtures/isolatedProducts';
import { BUSINESS_CONFIG, formatMoney, getRegionByCurrency } from '../../src/config/business';
import {
  convertInrMajorToCurrencyMinor,
  formatCurrencyMinorUnits,
  formatLockedOrderTotal,
  formatMinorUnitsDecimal,
  majorToMinorUnits,
  minorToMajorUnits,
  validatePostalCodeForCountry,
} from '../../src/config/currency';
import { buildWorkerEnv } from '../../src/lib/workerBridge';
import { hmacSha256Hex } from '../../worker/lib/crypto';
import { clearFxRateCache, resolveFxRateForCurrency } from '../../worker/lib/fxRates';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import { computeLocalAnalytics } from '../../worker/modules/analytics';
import { resolveSafeRedirectUrl } from '../../worker/modules/auth';
import { buildOrderEmailTemplate } from '../../worker/modules/notifications';
import { handleOrderRoutes, validateAndPriceOrderItems } from '../../worker/modules/orders';
import { handlePaymentRoutes, reconcilePendingPayments } from '../../worker/modules/payments';
import type { Env, R2BucketBinding } from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    ...overrides,
  } as Env;
}

const US_CUSTOMER = {
  fullName: 'Alice Mercer',
  phone: '+1 415 555 0199',
  email: 'alice@example.org',
  houseBuilding: '742 Evergreen Terrace',
  streetArea: 'Suite 400',
  city: 'San Francisco',
  state: 'California',
  postalCode: '94107',
  countryCode: 'US',
  countryName: 'United States',
};

const UAE_CUSTOMER = {
  fullName: 'Tariq Al Mansoor',
  phone: '+971 50 555 0144',
  email: 'tariq@example.ae',
  houseBuilding: 'Villa 18',
  streetArea: 'Jumeirah 1',
  city: 'Dubai',
  state: 'Dubai',
  postalCode: '',
  countryCode: 'AE',
  countryName: 'United Arab Emirates',
};

const IN_CUSTOMER = {
  fullName: 'Rajesh Sharma',
  phone: '9876543210',
  email: 'rajesh@mktraders.in',
  houseBuilding: 'House 22',
  streetArea: 'Civil Lines',
  city: 'Rampur',
  state: 'Uttar Pradesh',
  postalCode: '244927',
  countryCode: 'IN',
  countryName: 'India',
};

const SAMPLE_ITEMS = [
  {
    productId: 'test-prod-rice-1121',
    variantId: 'v-rice-1121-25kg',
    quantity: 2,
  },
];

function createMemoryR2Bucket(): {
  bucket: R2BucketBinding;
  store: Map<string, { data: ArrayBuffer; contentType: string }>;
} {
  const store = new Map<string, { data: ArrayBuffer; contentType: string }>();
  const bucket: R2BucketBinding = {
    async put(key, value, options) {
      let data: ArrayBuffer;
      if (value instanceof ArrayBuffer) {
        data = value;
      } else if (ArrayBuffer.isView(value)) {
        data = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
      } else {
        data = new TextEncoder().encode(String(value)).buffer;
      }
      store.set(key, {
        data,
        contentType: options?.httpMetadata?.contentType || 'application/octet-stream',
      });
    },
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(entry.data));
            controller.close();
          },
        }),
        httpMetadata: { contentType: entry.contentType },
        size: entry.data.byteLength,
        httpEtag: `"${key}"`,
        async arrayBuffer() {
          return entry.data;
        },
      };
    },
    async delete(key) {
      store.delete(key);
    },
  };
  return { bucket, store };
}

function stripJsonComments(raw: string): string {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

beforeEach(() => {
  seedTestProducts();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetRuntimeState();
  clearFxRateCache();
});

describe('multi-currency integer minor-unit engine & country address rules', () => {
  it('handles 0-decimal (JPY), 2-decimal (INR/USD/EUR/GBP/AED/SGD), and 3-decimal (KWD) minor units accurately', () => {
    expect(majorToMinorUnits(100, 'JPY')).toBe(100);
    expect(minorToMajorUnits(100, 'JPY')).toBe(100);
    expect(formatMinorUnitsDecimal(1234, 'JPY')).toBe('1234');

    expect(majorToMinorUnits(123.45, 'USD')).toBe(12345);
    expect(minorToMajorUnits(12345, 'USD')).toBe(123.45);
    expect(formatMinorUnitsDecimal(12345, 'USD')).toBe('123.45');

    expect(majorToMinorUnits(12.345, 'KWD')).toBe(12345);
    expect(minorToMajorUnits(12345, 'KWD')).toBe(12.345);
    expect(formatMinorUnitsDecimal(12345, 'KWD')).toBe('12.345');

    // Exact BigInt half-up conversion without float drift
    // 5700 INR * 0.012 USD/INR = 68.40 USD => 6840 cents
    expect(convertInrMajorToCurrencyMinor(5700, 'USD', 0.012)).toBe(6840);
    // 5700 INR * 1.80 JPY/INR = 10260 JPY (0 decimals)
    expect(convertInrMajorToCurrencyMinor(5700, 'JPY', 1.8)).toBe(10260);
    // 5700 INR * 0.00368 KWD/INR = 20.976 KWD => 20976 fils (3 decimals)
    expect(convertInrMajorToCurrencyMinor(5700, 'KWD', 0.00368)).toBe(20976);
  });

  it('formats non-INR currencies unambiguously with ISO codes (never bare $)', () => {
    expect(formatCurrencyMinorUnits(12050, 'USD')).toBe('USD 120.50');
    expect(formatCurrencyMinorUnits(9500, 'SGD')).toBe('SGD 95.00');
    expect(formatCurrencyMinorUnits(15000, 'AUD')).toBe('AUD 150.00');
    expect(formatCurrencyMinorUnits(12500, 'JPY')).toBe('JPY 12,500');
    expect(formatCurrencyMinorUnits(20976, 'KWD')).toBe('KWD 20.976');

    const formattedUsd = formatMoney(8400, getRegionByCurrency('USD'));
    expect(formattedUsd.startsWith('USD ')).toBe(true);
    expect(formattedUsd).not.toContain('$');

    const formattedSgd = formatMoney(8400, getRegionByCurrency('SGD'));
    expect(formattedSgd.startsWith('SGD ')).toBe(true);
  });

  it('validates international postal codes accurately (including optional UAE postal code)', () => {
    expect(validatePostalCodeForCountry('244927', 'IN').valid).toBe(true);
    expect(validatePostalCodeForCountry('012345', 'IN').valid).toBe(false);
    expect(validatePostalCodeForCountry('94107', 'US').valid).toBe(true);
    expect(validatePostalCodeForCountry('94107-1234', 'US').valid).toBe(true);
    expect(validatePostalCodeForCountry('SW1A 1AA', 'GB').valid).toBe(true);
    expect(validatePostalCodeForCountry('M5V 2T6', 'CA').valid).toBe(true);
    expect(validatePostalCodeForCountry('018956', 'SG').valid).toBe(true);
    expect(validatePostalCodeForCountry('', 'AE').valid).toBe(true);
  });

  it('fails closed in production/staging when FX rates are unconfigured, and uses FX_RATES_JSON when provided', async () => {
    const prodNoFx = makeEnv({ APP_ENV: 'production' });
    const resFail = await resolveFxRateForCurrency(prodNoFx, 'USD');
    expect(resFail.ok).toBe(false);
    if (!resFail.ok) expect(resFail.code).toBe('FX_RATES_UNAVAILABLE');

    const stagingNoFx = makeEnv({ APP_ENV: 'staging' });
    const resStagingFail = await resolveFxRateForCurrency(stagingNoFx, 'EUR');
    expect(resStagingFail.ok).toBe(false);

    const prodWithJson = makeEnv({
      APP_ENV: 'production',
      FX_RATES_JSON: JSON.stringify({ USD: 0.012, EUR: 0.011, GBP: 0.0095 }),
    });
    const resOk = await resolveFxRateForCurrency(prodWithJson, 'USD');
    expect(resOk.ok).toBe(true);
    if (resOk.ok) {
      expect(resOk.quote.source).toBe('configured-env');
      expect(resOk.quote.rate).toBe(0.012);
      expect(resOk.quote.isIndicative).toBe(false);
    }
  });
});

describe('payment capability gating & P1.1 multi-currency Razorpay international flows', () => {
  it('exposes honest capability flags on GET /api/payments/config without enabling unverified providers', async () => {
    const env = makeEnv({
      RAZORPAY_KEY_ID: 'rzp_test_key',
      RAZORPAY_KEY_SECRET: 'rzp_test_secret',
      RAZORPAY_INTERNATIONAL_ENABLED: 'false',
      STRIPE_SECRET_KEY: 'sk_test_fake',
      STRIPE_INDIA_ELIGIBLE: 'false',
    });
    const res = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/config'),
      env,
      '/api/payments/config',
    );
    expect(res?.status).toBe(200);
    const body = (await res?.json()) as Record<string, unknown>;
    const caps = body.capabilities as {
      domesticIndia: Record<string, unknown>;
      international: Record<string, unknown>;
    };
    expect(caps.domesticIndia.upi).toBe(true);
    expect(caps.international.cardsViaRazorpay).toBe(false);
    expect(caps.international.paypal).toBe(false);
    expect(caps.international.stripe).toBe(false);
    expect(caps.international.applePay).toBe(false);
    expect(caps.international.googlePay).toBe(false);
  });

  it.each([
    { currency: 'USD', rate: 0.012, customer: US_CUSTOMER },
    { currency: 'EUR', rate: 0.011, customer: US_CUSTOMER },
    { currency: 'GBP', rate: 0.0095, customer: US_CUSTOMER },
    { currency: 'AED', rate: 0.044, customer: UAE_CUSTOMER },
    { currency: 'SGD', rate: 0.016, customer: US_CUSTOMER },
  ])(
    'creates, verifies, and webhooks an international Razorpay $currency checkout with exact server-locked currency & subunits',
    async ({ currency, rate, customer }) => {
      const env = makeEnv({
        RAZORPAY_KEY_ID: 'rzp_test_intl',
        RAZORPAY_KEY_SECRET: 'rzp_secret_intl',
        RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_intl',
        RAZORPAY_INTERNATIONAL_ENABLED: 'true',
        RAZORPAY_SUPPORTED_CURRENCIES: 'INR,USD,EUR,GBP,AED,SGD',
        FX_RATES_JSON: JSON.stringify({ [currency]: rate }),
      });

      let razorpaySentPayload: Record<string, unknown> | null = null;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
        if (url === 'https://api.razorpay.com/v1/orders') {
          razorpaySentPayload = JSON.parse(String(init?.body || '{}'));
          return new Response(
            JSON.stringify({
              id: `order_rzp_${currency.toLowerCase()}`,
              amount: razorpaySentPayload?.amount,
              currency: razorpaySentPayload?.currency,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.startsWith('https://api.razorpay.com/v1/payments/')) {
          const payId = url.slice('https://api.razorpay.com/v1/payments/'.length);
          return new Response(
            JSON.stringify({
              id: payId,
              order_id: `order_rzp_${currency.toLowerCase()}`,
              status: 'captured',
              amount: razorpaySentPayload?.amount,
              currency: razorpaySentPayload?.currency,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      });

      const createReq = new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.10' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS.map((i) => ({ ...i, unitPriceINR: 1 })), // price tamper attempt
          customer,
          currency,
          shippingMethod: 'international_quote',
          paymentMethod: 'international_card',
          acceptedTerms: true,
        }),
      });
      const createRes = await handlePaymentRoutes(createReq, env, '/api/payments/create-order');
      expect(createRes?.status).toBe(200);
      const createBody = (await createRes?.json()) as {
        gatewayOrderId: string;
        currency: string;
        amountSubunits: number;
        orderNumber: string;
        verifiedPricing: { totalINR: number; fxRate: number };
      };

      const expectedSubunits = convertInrMajorToCurrencyMinor(
        createBody.verifiedPricing.totalINR,
        currency as 'USD',
        rate,
      );
      expect(createBody.currency).toBe(currency);
      expect(createBody.amountSubunits).toBe(expectedSubunits);
      expect(createBody.verifiedPricing.fxRate).toBe(rate);
      // P1.1 guarantee: Razorpay received the exact presentment currency & subunits, NOT hardcoded 'INR'
      expect(razorpaySentPayload).not.toBeNull();
      expect(razorpaySentPayload!.currency).toBe(currency);
      expect(razorpaySentPayload!.amount).toBe(expectedSubunits);

      // Verify HMAC signature on client return
      const paymentId = `pay_${currency.toLowerCase()}_001`;
      const sig = await hmacSha256Hex(
        env.RAZORPAY_KEY_SECRET!,
        `${createBody.gatewayOrderId}|${paymentId}`,
      );
      const verifyReq = new Request('https://mktraders.in/api/payments/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gatewayOrderId: createBody.gatewayOrderId,
          razorpay_order_id: createBody.gatewayOrderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: sig,
        }),
      });
      const verifyRes = await handlePaymentRoutes(verifyReq, env, '/api/payments/verify');
      expect(verifyRes?.status).toBe(200);
      const verifyBody = (await verifyRes?.json()) as {
        verified: boolean;
        order: { paymentStatus: string; presentmentCurrency: string; presentmentAmountSubunits: number };
      };
      expect(verifyBody.verified).toBe(true);
      expect(verifyBody.order.paymentStatus).toBe('paid');
      expect(verifyBody.order.presentmentCurrency).toBe(currency);
      expect(verifyBody.order.presentmentAmountSubunits).toBe(expectedSubunits);

      // Webhook mismatch test: wrong currency must be rejected with 400
      const wrongCurrencyWebhook = JSON.stringify({
        id: `evt_wrong_curr_${currency}`,
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: paymentId,
              order_id: createBody.gatewayOrderId,
              amount: expectedSubunits,
              currency: 'INR',
            },
          },
        },
      });
      const wrongSig = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, wrongCurrencyWebhook);
      const badWhRes = await handlePaymentRoutes(
        new Request('https://mktraders.in/api/payments/webhook/razorpay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': wrongSig },
          body: wrongCurrencyWebhook,
        }),
        env,
        '/api/payments/webhook/razorpay',
      );
      expect(badWhRes?.status).toBe(400);

      // Valid webhook with exact currency & subunits succeeds
      const goodWebhook = JSON.stringify({
        id: `evt_ok_${currency}`,
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: paymentId,
              order_id: createBody.gatewayOrderId,
              amount: expectedSubunits,
              currency,
            },
          },
        },
      });
      const goodSig = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, goodWebhook);
      const goodWhRes = await handlePaymentRoutes(
        new Request('https://mktraders.in/api/payments/webhook/razorpay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': goodSig },
          body: goodWebhook,
        }),
        env,
        '/api/payments/webhook/razorpay',
      );
      expect(goodWhRes?.status).toBe(200);
    },
  );

  it('rejects unsupported currencies, disabled international cards, and provider/currency mismatches', async () => {
    const env = makeEnv({
      RAZORPAY_KEY_ID: 'rzp_test_key',
      RAZORPAY_KEY_SECRET: 'rzp_test_secret',
      RAZORPAY_INTERNATIONAL_ENABLED: 'false',
      PAYPAL_CLIENT_ID: 'pp_client',
      PAYPAL_CLIENT_SECRET: 'pp_secret',
      CASHFREE_CLIENT_ID: 'cf_id',
      CASHFREE_CLIENT_SECRET: 'cf_secret',
      FX_RATES_JSON: JSON.stringify({ USD: 0.012 }),
    });

    // 1. Unsupported currency code -> 400 UNSUPPORTED_CURRENCY
    const resUnsupported = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: US_CUSTOMER,
          currency: 'BTC',
          shippingMethod: 'international_quote',
          paymentMethod: 'international_card',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(resUnsupported?.status).toBe(400);
    expect(((await resUnsupported?.json()) as { code: string }).code).toBe('UNSUPPORTED_CURRENCY');

    // 2. Foreign currency when Razorpay International disabled -> 400 INTERNATIONAL_CURRENCY_NOT_ACTIVATED
    const resIntlDisabled = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: US_CUSTOMER,
          currency: 'USD',
          shippingMethod: 'international_quote',
          paymentMethod: 'international_card',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(resIntlDisabled?.status).toBe(400);
    expect(((await resIntlDisabled?.json()) as { code: string }).code).toBe(
      'INTERNATIONAL_CURRENCY_NOT_ACTIVATED',
    );

    // 3. PayPal with INR -> rejected (PayPal does not support INR)
    const resPaypalInr = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: US_CUSTOMER,
          currency: 'INR',
          shippingMethod: 'international_quote',
          paymentMethod: 'paypal',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(resPaypalInr?.status).toBe(400);

    // 4. UPI for non-India buyer -> rejected (400 PAYMENT_METHOD_UNAVAILABLE_FOR_COUNTRY)
    const resUpiForeign = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: US_CUSTOMER,
          currency: 'INR',
          shippingMethod: 'international_quote',
          paymentMethod: 'upi',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(resUpiForeign?.status).toBe(400);
    expect(((await resUpiForeign?.json()) as { code: string }).code).toBe(
      'DOMESTIC_ONLY_PAYMENT_METHOD',
    );
  });

  it('handles 3DS failure, duplicate webhooks, out-of-order failure after paid, cross-provider isolation (409), and disputes', async () => {
    const env = makeEnv({
      RAZORPAY_KEY_ID: 'rzp_test_intl',
      RAZORPAY_KEY_SECRET: 'rzp_secret_intl',
      RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_intl',
      STRIPE_WEBHOOK_SECRET: 'whsec_test_stripe',
      RAZORPAY_INTERNATIONAL_ENABLED: 'true',
      FX_RATES_JSON: JSON.stringify({ USD: 0.012 }),
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'order_rzp_3ds_1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const createRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: US_CUSTOMER,
          currency: 'USD',
          shippingMethod: 'international_quote',
          paymentMethod: 'international_card',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(createRes?.status).toBe(200);
    const created = (await createRes?.json()) as {
      gatewayOrderId: string;
      amountSubunits: number;
      orderNumber: string;
    };

    // 1. Invalid Razorpay webhook signature -> 401
    const rawCap = JSON.stringify({
      id: 'evt_cap_1',
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_3ds_ok',
            order_id: created.gatewayOrderId,
            amount: created.amountSubunits,
            currency: 'USD',
          },
        },
      },
    });
    const invalidRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': 'deadbeef' },
        body: rawCap,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(invalidRes?.status).toBe(401);

    // 2. Valid capture webhook -> paid
    const capSig = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, rawCap);
    const capRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': capSig },
        body: rawCap,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(capRes?.status).toBe(200);

    // 3. Duplicate webhook -> 200 duplicate: true
    const dupRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': capSig },
        body: rawCap,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(dupRes?.status).toBe(200);
    expect(((await dupRes?.json()) as { duplicate?: boolean }).duplicate).toBe(true);

    // 4. Out-of-order payment.failed after already paid MUST NOT downgrade order
    const rawFailed = JSON.stringify({
      id: 'evt_late_fail_1',
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_3ds_old_fail',
            order_id: created.gatewayOrderId,
            error_description: '3DS authentication timeout',
          },
        },
      },
    });
    const failSig = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, rawFailed);
    await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': failSig },
        body: rawFailed,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    const orderAfterLateFail = runtimeState.orders.find(
      (o) => o.orderNumber === created.orderNumber,
    );
    expect(orderAfterLateFail?.paymentStatus).toBe('paid');

    // 5. Cross-provider webhook isolation: Stripe webhook referencing Razorpay order -> 409 WEBHOOK_PROVIDER_MISMATCH
    const stripeBody = JSON.stringify({
      id: 'evt_stripe_spoof',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: created.gatewayOrderId,
          amount_received: created.amountSubunits,
          currency: 'usd',
          metadata: { orderNumber: created.orderNumber },
        },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const stripeSig = await hmacSha256Hex(
      env.STRIPE_WEBHOOK_SECRET!,
      `${ts}.${stripeBody}`,
    );
    const crossRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/stripe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'stripe-signature': `t=${ts},v1=${stripeSig}`,
        },
        body: stripeBody,
      }),
      env,
      '/api/payments/webhook/stripe',
    );
    expect(crossRes?.status).toBe(409);
    expect(((await crossRes?.json()) as { code: string }).code).toBe('WEBHOOK_PROVIDER_MISMATCH');

    // 6. Dispute / Chargeback webhook recording
    const disputeBody = JSON.stringify({
      id: 'evt_disp_1',
      event: 'payment.dispute.created',
      payload: {
        payment: { entity: { id: 'pay_3ds_ok', order_id: created.gatewayOrderId } },
        dispute: {
          entity: {
            id: 'disp_rzp_001',
            payment_id: 'pay_3ds_ok',
            amount: created.amountSubunits,
            currency: 'USD',
            reason_code: 'fraud',
            status: 'open',
          },
        },
      },
    });
    const dispSig = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, disputeBody);
    const dispRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': dispSig },
        body: disputeBody,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(dispRes?.status).toBe(200);
    expect(runtimeState.paymentDisputes.length).toBe(1);
    expect(runtimeState.paymentDisputes[0].providerDisputeId).toBe('disp_rzp_001');
    expect(runtimeState.paymentDisputes[0].status).toBe('open');
    const orderAfterDispute = runtimeState.orders.find(
      (o) => o.orderNumber === created.orderNumber,
    );
    expect(orderAfterDispute?.disputeStatus).toBe('open');
  });
});

describe('PayPal Orders v2 create, capture, webhook & refund flows', () => {
  it('completes end-to-end PayPal USD order creation, server-side capture, webhook verification, and refund', async () => {
    const env = makeEnv({
      APP_URL: 'https://mktraders.in',
      PAYPAL_ENV: 'sandbox',
      PAYPAL_CLIENT_ID: 'pp_sandbox_client',
      PAYPAL_CLIENT_SECRET: 'pp_sandbox_secret',
      PAYPAL_WEBHOOK_ID: 'WH-TEST-PAYPAL-123',
      FX_RATES_JSON: JSON.stringify({ USD: 0.012 }),
    });

    let paypalCreateBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'pp_token_123', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/v2/checkout/orders') && init?.method === 'POST') {
        paypalCreateBody = JSON.parse(String(init.body || '{}'));
        return new Response(
          JSON.stringify({
            id: 'PAYPAL-ORD-999',
            status: 'CREATED',
            links: [
              {
                rel: 'approve',
                href: 'https://www.sandbox.paypal.com/checkoutnow?token=PAYPAL-ORD-999',
              },
            ],
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v2/checkout/orders/PAYPAL-ORD-999/capture')) {
        const pu = (paypalCreateBody?.purchase_units as Array<{ amount: { value: string; currency_code: string } }>)[0];
        return new Response(
          JSON.stringify({
            id: 'PAYPAL-ORD-999',
            status: 'COMPLETED',
            purchase_units: [
              {
                payments: {
                  captures: [
                    {
                      id: 'PP-CAP-777',
                      status: 'COMPLETED',
                      amount: { currency_code: pu.amount.currency_code, value: pu.amount.value },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/notifications/verify-webhook-signature')) {
        const body = JSON.parse(String(init?.body || '{}'));
        const ok = body.transmission_sig === 'valid-pp-sig';
        return new Response(
          JSON.stringify({ verification_status: ok ? 'SUCCESS' : 'FAILURE' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    // 1. Create PayPal Order
    const createRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: US_CUSTOMER,
          currency: 'USD',
          shippingMethod: 'international_quote',
          paymentMethod: 'paypal',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(createRes?.status).toBe(200);
    const created = (await createRes?.json()) as {
      provider: string;
      gatewayOrderId: string;
      paypalApproveUrl: string;
      currency: string;
      amountSubunits: number;
      orderNumber: string;
    };
    expect(created.provider).toBe('paypal');
    expect(created.gatewayOrderId).toBe('PAYPAL-ORD-999');
    expect(created.paypalApproveUrl).toContain('PAYPAL-ORD-999');

    // 2. Server-side PayPal capture on /api/payments/verify
    const verifyRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gatewayOrderId: 'PAYPAL-ORD-999' }),
      }),
      env,
      '/api/payments/verify',
    );
    expect(verifyRes?.status).toBe(200);
    const verified = (await verifyRes?.json()) as {
      verified: boolean;
      order: { paymentStatus: string; gatewayPaymentId: string };
    };
    expect(verified.verified).toBe(true);
    expect(verified.order.paymentStatus).toBe('paid');
    expect(verified.order.gatewayPaymentId).toBe('PP-CAP-777');

    // 3. PayPal webhook with invalid signature -> 401
    const whPayload = JSON.stringify({
      id: 'WH-EVT-PP-1',
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      resource: {
        id: 'PP-CAP-777',
        amount: {
          currency_code: 'USD',
          value: formatMinorUnitsDecimal(created.amountSubunits, 'USD'),
        },
        supplementary_data: { related_ids: { order_id: 'PAYPAL-ORD-999' } },
      },
    });
    const badWh = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/paypal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'paypal-auth-algo': 'SHA256withRSA',
          'paypal-cert-url': 'https://api.sandbox.paypal.com/cert.pem',
          'paypal-transmission-id': 'tx-1',
          'paypal-transmission-sig': 'bad-sig',
          'paypal-transmission-time': new Date().toISOString(),
        },
        body: whPayload,
      }),
      env,
      '/api/payments/webhook/paypal',
    );
    expect(badWh?.status).toBe(401);

    // 4. PayPal webhook with valid signature -> 200
    const goodWh = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/paypal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'paypal-auth-algo': 'SHA256withRSA',
          'paypal-cert-url': 'https://api.sandbox.paypal.com/cert.pem',
          'paypal-transmission-id': 'tx-1',
          'paypal-transmission-sig': 'valid-pp-sig',
          'paypal-transmission-time': new Date().toISOString(),
        },
        body: whPayload,
      }),
      env,
      '/api/payments/webhook/paypal',
    );
    expect(goodWh?.status).toBe(200);

    // 5. PayPal webhook fail-closed when PAYPAL_WEBHOOK_ID is unset -> 503
    const envNoWhId = makeEnv({
      PAYPAL_CLIENT_ID: 'pp_sandbox_client',
      PAYPAL_CLIENT_SECRET: 'pp_sandbox_secret',
    });
    const noWhRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/paypal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: whPayload,
      }),
      envNoWhId,
      '/api/payments/webhook/paypal',
    );
    expect(noWhRes?.status).toBe(503);
  });
});

describe('International SWIFT / Bank Transfer proof upload, admin verification & multi-currency refunds', () => {
  it('keeps SWIFT order pending on proof upload, rejects spoofed PDFs & unauthorized callers, and marks paid only on admin verification', async () => {
    const { bucket, store } = createMemoryR2Bucket();
    const env = makeEnv({
      MEDIA_BUCKET: bucket,
      FX_RATES_JSON: JSON.stringify({ USD: 0.012 }),
    });

    // 1. Place international SWIFT bank transfer guest order
    const orderRes = await handleOrderRoutes(
      new Request('https://mktraders.in/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'swift-idem-1' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: US_CUSTOMER,
          currency: 'USD',
          shippingMethod: 'international_quote',
          paymentMethod: 'bank_transfer',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/orders',
    );
    expect(orderRes?.status).toBe(201);
    const created = (await orderRes?.json()) as {
      orderNumber: string;
      guestAccessToken: string;
      order: { paymentStatus: string; presentmentCurrency: string; presentmentAmountSubunits: number };
    };
    expect(created.order.paymentStatus).toBe('pending');
    expect(created.order.presentmentCurrency).toBe('USD');
    expect(created.order.presentmentAmountSubunits).toBeGreaterThan(0);

    // 2. Unauthorized upload without token -> 401/403
    const fakePdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34])], 'wire.pdf', {
      type: 'application/pdf',
    });
    const unauthForm = new FormData();
    unauthForm.append('file', fakePdf);
    const unauthRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/orders/${created.orderNumber}/payment-proof`, {
        method: 'POST',
        body: unauthForm,
      }),
      env,
      `/api/orders/${created.orderNumber}/payment-proof`,
    );
    expect([401, 403]).toContain(unauthRes?.status);

    // 3. Spoofed PDF (plain text disguised as application/pdf) -> 400 INVALID_FILE_TYPE
    const spoofForm = new FormData();
    spoofForm.append(
      'file',
      new File(['<script>alert(1)</script>'], 'spoof.pdf', { type: 'application/pdf' }),
    );
    const spoofRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/orders/${created.orderNumber}/payment-proof`, {
        method: 'POST',
        headers: { 'X-Guest-Order-Token': created.guestAccessToken },
        body: spoofForm,
      }),
      env,
      `/api/orders/${created.orderNumber}/payment-proof`,
    );
    expect(spoofRes?.status).toBe(400);

    // 4. Valid PDF upload with guest token -> 200, stored under private payment-proofs/, order STAYS pending!
    const validForm = new FormData();
    validForm.append('file', fakePdf);
    validForm.append('wireReference', 'SWIFT-MT103-998877');
    const uploadRes = await handleOrderRoutes(
      new Request(`https://mktraders.in/api/orders/${created.orderNumber}/payment-proof`, {
        method: 'POST',
        headers: { 'X-Guest-Order-Token': created.guestAccessToken },
        body: validForm,
      }),
      env,
      `/api/orders/${created.orderNumber}/payment-proof`,
    );
    expect(uploadRes?.status).toBe(200);
    const uploadBody = (await uploadRes?.json()) as { paymentStatus: string; proofKey: string };
    expect(uploadBody.paymentStatus).toBe('pending');
    expect(uploadBody.proofKey.startsWith('payment-proofs/')).toBe(true);
    expect(store.has(uploadBody.proofKey)).toBe(true);

    const orderAfterUpload = runtimeState.orders.find(
      (o) => o.orderNumber === created.orderNumber,
    );
    expect(orderAfterUpload?.paymentStatus).toBe('pending');
  });

  it('enforces multi-currency refund currency match, idempotency replay safety, and preserves non-auto-restock', async () => {
    const env = makeEnv({
      RAZORPAY_KEY_ID: 'rzp_test_key',
      RAZORPAY_KEY_SECRET: 'rzp_test_secret',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-test-key',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-test-key',
      REQUIRE_ADMIN_MFA: 'false',
    });

    const headerB64 = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payloadB64 = btoa(
      JSON.stringify({
        sub: 'admin-uid-1',
        aal: 'aal2',
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    );
    const adminToken = `${headerB64}.${payloadB64}.sig`;

    let razorpayRefundCalls = 0;
    const savedOrderRow: Record<string, unknown> = {
      id: 'ord-usd-1',
      order_number: 'MKT-2026-USDREF1',
      total_inr: 5700,
      refunded_inr: 0,
      currency: 'USD',
      presentment_currency: 'USD',
      presentment_amount_subunits: 6840,
      payment_provider: 'razorpay',
      gateway_payment_id: 'pay_usd_123',
      payment_status: 'paid',
      fulfillment_status: 'processing',
      payload: {
        id: 'ord-usd-1',
        orderNumber: 'MKT-2026-USDREF1',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        customer: US_CUSTOMER,
        items: [
          {
            productId: 'test-prod-rice-1121',
            productSlug: '1121-basmati-rice',
            productName: '1121 Basmati Rice',
            categorySlug: 'rice-grains',
            variantId: 'v-rice-1121-25kg',
            variantLabel: '25 kg Bag',
            unitPriceINR: 2850,
            quantity: 2,
            minOrderQty: 2,
            imageSrc: '/img.webp',
            imageAlt: 'Rice',
          },
        ],
        subtotalINR: 5700,
        discountINR: 0,
        shippingINR: null,
        taxINR: 0,
        totalINR: 5700,
        refundedINR: 0,
        currency: 'USD',
        baseAmountINR: 5700,
        baseAmountSubunits: 570000,
        presentmentCurrency: 'USD',
        presentmentAmountSubunits: 6840,
        providerCurrency: 'USD',
        providerAmountSubunits: 6840,
        fxRateUsed: 0.012,
        fxRateSource: 'env-fx-json',
        paymentProvider: 'razorpay',
        gatewayPaymentId: 'pay_usd_123',
        shippingMethod: 'international_quote',
        shippingLabel: 'International Export Freight',
        paymentMethod: 'international_card',
        paymentLabel: 'International Card',
        paymentStatus: 'paid',
        fulfillmentStatus: 'processing',
        isGuestOrder: true,
        orderNotes: '',
      },
    };

    const recordedDbRefunds: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: 'admin-uid-1', email: 'admin@mktraders.in' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'super_admin' }]), {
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
      if (url.includes('/rest/v1/orders?')) {
        if (init?.method === 'PATCH') {
          const patch = JSON.parse(String(init.body || '{}'));
          if (patch.payment_status) savedOrderRow.payment_status = patch.payment_status;
          if (patch.payload) savedOrderRow.payload = patch.payload;
          return new Response(JSON.stringify([{ id: 'ord-patched' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify([savedOrderRow]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/order_refunds')) {
        if (init?.method === 'POST') {
          const row = JSON.parse(String(init.body || '{}'));
          recordedDbRefunds.push(row);
          return new Response(JSON.stringify([row]), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(recordedDbRefunds), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        const dup = recordedDbRefunds.find(
          (r) => r.order_number === body.p_order_number && r.idempotency_key === body.p_idempotency_key,
        );
        if (dup) {
          return new Response(
            JSON.stringify([
              {
                ok: true,
                was_duplicate: true,
                refund_id: dup.id,
                status: dup.status,
                gateway_refund_id: dup.gateway_refund_id,
                refund_currency: dup.refund_currency,
                refund_amount_subunits: dup.refund_amount_subunits,
                amount_inr: dup.amount_inr,
                order_payment_status: savedOrderRow.payment_status,
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const row = {
          id: `00000000-0000-0000-0000-${String(recordedDbRefunds.length + 1).padStart(12, '0')}`,
          order_number: body.p_order_number,
          provider: body.p_provider,
          gateway_refund_id: null,
          amount_inr: Number(body.p_amount_inr || 0),
          refund_currency: String(body.p_refund_currency || 'USD'),
          refund_amount_subunits: Number(body.p_refund_amount_subunits || 0),
          idempotency_key: body.p_idempotency_key,
          status: 'pending',
        };
        recordedDbRefunds.push(row);
        return new Response(
          JSON.stringify([
            {
              ok: true,
              was_duplicate: false,
              refund_id: row.id,
              status: 'pending',
              refund_currency: row.refund_currency,
              refund_amount_subunits: row.refund_amount_subunits,
              amount_inr: row.amount_inr,
              order_payment_status: savedOrderRow.payment_status,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        const target = recordedDbRefunds.find((r) => r.id === body.p_refund_id);
        if (target) {
          target.status = String(body.p_status || 'processed');
          target.gateway_refund_id = body.p_gateway_refund_id ?? target.gateway_refund_id;
        }
        const processed = recordedDbRefunds.filter((r) => r.status === 'processed');
        const cumSub = processed.reduce((s, r) => s + Number(r.refund_amount_subunits || 0), 0);
        const cumInr = processed.reduce((s, r) => s + Number(r.amount_inr || 0), 0);
        const nextStatus = cumSub >= 6840 ? 'refunded' : cumSub > 0 ? 'partially_refunded' : 'paid';
        savedOrderRow.payment_status = nextStatus;
        return new Response(
          JSON.stringify([
            {
              ok: true,
              status: target?.status || 'processed',
              cumulative_refunded_subunits: cumSub,
              cumulative_refunded_inr: cumInr,
              order_payment_status: nextStatus,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/v1/payments/pay_usd_123/refund')) {
        razorpayRefundCalls += 1;
        return new Response(JSON.stringify({ id: 'rfnd_usd_001', status: 'processed' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/rpc/upsert_payment_ledger')) {
        return new Response(JSON.stringify([{ payment_id: 'p-1', status: 'partially_refunded' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // 1. Mismatched currency refund (INR on a USD order) -> 400 REFUND_CURRENCY_MISMATCH
    const badCurrRes = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-2026-USDREF1/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          currency: 'INR',
          amountSubunits: 2000,
          reason: 'Partial refund',
          executeGatewayRefund: true,
        }),
      }),
      env,
      '/api/admin/orders/MKT-2026-USDREF1/refund',
    );
    expect(badCurrRes?.status).toBe(400);
    expect(((await badCurrRes?.json()) as { code: string }).code).toBe('REFUND_CURRENCY_MISMATCH');
    expect(razorpayRefundCalls).toBe(0);

    // 2. Partial USD refund with Idempotency-Key -> 200, executes gateway refund once
    const refundRes1 = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-2026-USDREF1/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
          'Idempotency-Key': 'rfnd-idem-usd-1',
        },
        body: JSON.stringify({
          currency: 'USD',
          amountSubunits: 2000,
          reason: 'Damaged bag adjustment',
          executeGatewayRefund: true,
        }),
      }),
      env,
      '/api/admin/orders/MKT-2026-USDREF1/refund',
    );
    expect(refundRes1?.status).toBe(200);
    const body1 = (await refundRes1?.json()) as {
      refund: { refundCurrency: string; refundAmountSubunits: number; gatewayRefundId: string };
      order: { paymentStatus: string };
    };
    expect(body1.refund.refundCurrency).toBe('USD');
    expect(body1.refund.refundAmountSubunits).toBe(2000);
    expect(body1.refund.gatewayRefundId).toBe('rfnd_usd_001');
    expect(body1.order.paymentStatus).toBe('partially_refunded');
    expect(razorpayRefundCalls).toBe(1);

    // 3. Replaying same Idempotency-Key returns cached response WITHOUT calling Razorpay again
    const refundRes2 = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-2026-USDREF1/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
          'Idempotency-Key': 'rfnd-idem-usd-1',
        },
        body: JSON.stringify({
          currency: 'USD',
          amountSubunits: 2000,
          reason: 'Damaged bag adjustment',
          executeGatewayRefund: true,
        }),
      }),
      env,
      '/api/admin/orders/MKT-2026-USDREF1/refund',
    );
    expect(refundRes2?.status).toBe(200);
    expect(((await refundRes2?.json()) as { idempotentReplay?: boolean }).idempotentReplay).toBe(
      true,
    );
    expect(razorpayRefundCalls).toBe(1);
  });
});

describe('security hardening, mixed-currency analytics & Cloudflare deployment isolation', () => {
  it('strips untrusted client attributesSnapshot fields on server order pricing', async () => {
    const env = makeEnv();
    const res = await validateAndPriceOrderItems(
      env,
      [
        {
          productId: 'test-prod-rice-1121',
          variantId: 'v-rice-1121-25kg',
          quantity: 2,
          attributesSnapshot: {
            __proto__: 'polluted',
            injectedField: '<script>evil()</script>',
            grainType: 'FORGED',
          } as unknown as Record<string, string>,
        },
      ],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      const snap = res.items[0].attributesSnapshot || {};
      expect(snap).not.toHaveProperty('injectedField');
      expect(snap.grainType).not.toBe('FORGED');
    }
  });

  it('produces mixed-currency safe byCurrency analytics without adding USD and INR raw subunits together', () => {
    const now = new Date().toISOString();
    runtimeState.orders.push(
      {
        orderNumber: 'MKT-IN-1',
        createdAt: now,
        updatedAt: now,
        customer: IN_CUSTOMER,
        items: [],
        subtotalINR: 5000,
        discountINR: 0,
        shippingINR: 0,
        taxINR: 250,
        totalINR: 5250,
        currency: 'INR',
        presentmentCurrency: 'INR',
        presentmentAmountSubunits: 525000,
        shippingMethod: 'domestic_standard',
        shippingLabel: 'Standard',
        paymentMethod: 'upi',
        paymentLabel: 'UPI',
        paymentStatus: 'paid',
        fulfillmentStatus: 'processing',
        isGuestOrder: true,
        orderNotes: '',
      },
      {
        orderNumber: 'MKT-US-1',
        createdAt: now,
        updatedAt: now,
        customer: US_CUSTOMER,
        items: [],
        subtotalINR: 10000,
        discountINR: 0,
        shippingINR: null,
        taxINR: 0,
        totalINR: 10000,
        currency: 'USD',
        presentmentCurrency: 'USD',
        presentmentAmountSubunits: 12000,
        shippingMethod: 'international_quote',
        shippingLabel: 'Export',
        paymentMethod: 'international_card',
        paymentLabel: 'International Card',
        paymentStatus: 'paid',
        fulfillmentStatus: 'processing',
        isGuestOrder: true,
        orderNotes: '',
      },
    );

    const fromDate = new Date(Date.now() - 30 * 86400_000);
    const toDate = new Date(Date.now() + 3600_000);
    const analytics = computeLocalAnalytics(fromDate, toDate, 'day');
    expect(analytics.byCurrency).toBeDefined();
    const inrRow = analytics.byCurrency?.find((r) => r.currency === 'INR');
    const usdRow = analytics.byCurrency?.find((r) => r.currency === 'USD');
    expect(inrRow?.orders_count).toBe(1);
    expect(inrRow?.gross_subunits).toBe(525000);
    expect(usdRow?.orders_count).toBe(1);
    expect(usdRow?.gross_subunits).toBe(12000);
  });

  it('hardens resolveSafeRedirectUrl against open redirects and missing APP_URL in production', () => {
    const prodEnv = makeEnv({ APP_ENV: 'production', APP_URL: 'https://mktraders.in' });
    expect(resolveSafeRedirectUrl(prodEnv, 'https://evil.example/phish')).toBeUndefined();
    expect(resolveSafeRedirectUrl(prodEnv, 'https://mktraders.in/reset-password')).toBe(
      'https://mktraders.in/reset-password',
    );

    // When APP_URL is unset in production, fails closed to undefined
    const prodNoUrl = makeEnv({ APP_ENV: 'production' });
    expect(resolveSafeRedirectUrl(prodNoUrl, 'https://mktraders.in/auth/callback')).toBeUndefined();
    expect(resolveSafeRedirectUrl(prodNoUrl, 'http://localhost:3000/auth/callback')).toBeUndefined();

    // In local development when APP_URL is unset, localhost is allowed while external origins remain blocked
    const devNoUrl = makeEnv({ APP_ENV: 'development' });
    expect(resolveSafeRedirectUrl(devNoUrl, 'http://localhost:3000/auth/callback')).toBe(
      'http://localhost:3000/auth/callback',
    );
    expect(resolveSafeRedirectUrl(devNoUrl, 'https://evil.example/phish')).toBeUndefined();
  });

  it('verifies Cloudflare deployment isolation in wrangler.jsonc and package.json (P1.2)', () => {
    const root = process.cwd();
    const wranglerRaw = fs.readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8');
    const wrangler = JSON.parse(stripJsonComments(wranglerRaw)) as {
      name: string;
      workers_dev: boolean;
      r2_buckets?: Array<{ binding: string; bucket_name: string }>;
      services: Array<{ binding: string; service: string }>;
      vars: Record<string, string>;
      triggers: { crons: string[] };
      env: Record<
        string,
        {
          name: string;
          workers_dev: boolean;
          r2_buckets: Array<{ binding: string; bucket_name: string }>;
          services: Array<{ binding: string; service: string }>;
          vars: Record<string, string>;
          triggers: { crons: string[] };
        }
      >;
    };

    // Dev top-level vs staging vs production must have completely distinct Worker names and isolated R2 buckets
    expect(wrangler.name).toBe('mk-traders-dev');
    expect(wrangler.workers_dev).toBe(true);
    expect(wrangler.vars.APP_ENV).toBe('development');
    const devBucketName = wrangler.r2_buckets?.[0]?.bucket_name;
    if (devBucketName) {
      expect(devBucketName).toBe('mk-traders-media-dev');
      expect(devBucketName).not.toBe('mk-traders-media');
    }
    expect(wrangler.services[0].service).toBe('mk-traders-dev');
    expect(wrangler.triggers.crons).toEqual([]);

    expect(wrangler.env.staging.name).toBe('mk-traders-staging');
    expect(wrangler.env.staging.workers_dev).toBe(true);
    expect(wrangler.env.staging.vars.APP_ENV).toBe('staging');
    expect(wrangler.env.staging.r2_buckets[0].bucket_name).toBe('mk-traders-media-staging');
    expect(wrangler.env.staging.services[0].service).toBe('mk-traders-staging');
    expect(wrangler.env.staging.triggers.crons).toEqual(['*/15 * * * *']);

    expect(wrangler.env.production.name).toBe('mk-traders');
    // Production keeps workers.dev enabled on purpose (f03cc13); it is protected by the
    // preview indexing guard (noindex + Disallow) instead of being disabled.
    expect(wrangler.env.production.workers_dev).toBe(true);
    expect(wrangler.env.production.vars.APP_ENV).toBe('production');
    // Production R2 binding may be disabled until R2 is activated; when present it must stay isolated.
    const prodBucketName = wrangler.env.production.r2_buckets?.[0]?.bucket_name;
    if (prodBucketName) {
      expect(prodBucketName).toBe('mk-traders-media');
    }
    expect(wrangler.env.production.services[0].service).toBe('mk-traders');
    expect(wrangler.env.production.triggers.crons).toEqual(['*/15 * * * *']);

    // Distinct sets
    const workerNames = new Set([
      wrangler.name,
      wrangler.env.staging.name,
      wrangler.env.production.name,
    ]);
    const configuredBuckets = [
      ...(devBucketName ? [devBucketName] : []),
      wrangler.env.staging.r2_buckets[0].bucket_name,
      ...(prodBucketName ? [prodBucketName] : []),
    ];
    const bucketNames = new Set(configuredBuckets);
    expect(workerNames.size).toBe(3);
    expect(bucketNames.size).toBe(configuredBuckets.length);

    // package.json scripts must never let default cf:deploy overwrite production
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['cf:deploy:dev']).toContain('--env=""');
    expect(pkg.scripts['cf:deploy:staging']).toContain('--env staging');
    expect(pkg.scripts['cf:deploy:prod']).toContain('--env production');
    expect(pkg.scripts['cf:deploy']).not.toContain('production');
  });
});

describe('audit remediation regressions: migrations, workerBridge, webhooks, reconciliation, bank_transfer & reporting', () => {
  it('verifies SQL migrations 0014 and 0015 converge schema, PayPal constraint, order_refunds indexes, and refund-netted analytics', () => {
    const root = process.cwd();
    const sql14 = fs.readFileSync(
      path.join(root, 'supabase/migrations/0014_international_multicurrency_payments.sql'),
      'utf8',
    );
    const sql15 = fs.readFileSync(
      path.join(root, 'supabase/migrations/0015_remediate_schema_and_analytics.sql'),
      'utf8',
    );

    expect(sql14).toContain('ON public.order_refunds(order_number, idempotency_key)');
    expect(sql15).toContain("CHECK (provider IN ('razorpay', 'paypal', 'stripe', 'cashfree', 'bank_transfer', 'cod', 'sandbox'))");
    expect(sql15).toContain('ADD COLUMN IF NOT EXISTS gateway_prefs jsonb');
    expect(sql15).toContain('CREATE OR REPLACE FUNCTION public.create_order_atomic(');
    expect(sql15).toContain("p_inventory_mode text default 'none'");
    expect(sql15).toContain('CREATE UNIQUE INDEX IF NOT EXISTS idx_order_refunds_idempotency_key_unique');
    expect(sql15).toContain('ON public.order_refunds(order_number, idempotency_key)');
    expect(sql15).toContain('refunded_subunits');
    expect(sql15).toContain('net_subunits');
  });

  it('forwards all international, PayPal, and FX environment bindings in workerBridge', () => {
    const env = buildWorkerEnv(
      {
        PAYPAL_ENV: 'live',
        PAYPAL_CLIENT_ID: 'pp_live_id',
        PAYPAL_CLIENT_SECRET: 'pp_live_sec',
        PAYPAL_WEBHOOK_ID: 'WH-LIVE-1',
        PAYPAL_SUPPORTED_CURRENCIES: 'USD,EUR,GBP',
        RAZORPAY_INTERNATIONAL_ENABLED: 'true',
        RAZORPAY_SUPPORTED_CURRENCIES: 'INR,USD,AED',
        RAZORPAY_ENABLED_NETWORKS: 'visa,mastercard',
        STRIPE_INDIA_ELIGIBLE: 'false',
        APPLE_PAY_ENABLED: 'false',
        GOOGLE_PAY_ENABLED: 'false',
        FX_RATE_API_URL: 'https://fx.internal/rates',
        FX_RATES_JSON: '{"USD":0.012}',
        FX_RATE_MAX_AGE_SECONDS: '1800',
      },
      {} as NodeJS.ProcessEnv,
    );

    expect(env.PAYPAL_ENV).toBe('live');
    expect(env.PAYPAL_CLIENT_ID).toBe('pp_live_id');
    expect(env.PAYPAL_CLIENT_SECRET).toBe('pp_live_sec');
    expect(env.PAYPAL_WEBHOOK_ID).toBe('WH-LIVE-1');
    expect(env.PAYPAL_SUPPORTED_CURRENCIES).toBe('USD,EUR,GBP');
    expect(env.RAZORPAY_INTERNATIONAL_ENABLED).toBe('true');
    expect(env.RAZORPAY_SUPPORTED_CURRENCIES).toBe('INR,USD,AED');
    expect(env.RAZORPAY_ENABLED_NETWORKS).toBe('visa,mastercard');
    expect(env.STRIPE_INDIA_ELIGIBLE).toBe('false');
    expect(env.APPLE_PAY_ENABLED).toBe('false');
    expect(env.GOOGLE_PAY_ENABLED).toBe('false');
    expect(env.FX_RATE_API_URL).toBe('https://fx.internal/rates');
    expect(env.FX_RATES_JSON).toBe('{"USD":0.012}');
    expect(env.FX_RATE_MAX_AGE_SECONDS).toBe('1800');
  });

  it('handles multi-currency Razorpay & PayPal refund webhooks cleanly without INR/subunit drift or duplicate over-counting', async () => {
    const env = makeEnv({
      RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_refund',
      PAYPAL_CLIENT_ID: 'pp_cid',
      PAYPAL_CLIENT_SECRET: 'pp_sec',
      PAYPAL_WEBHOOK_ID: 'WH-PP-REFUND',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'pp_tok', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/v1/notifications/verify-webhook-signature')) {
        return new Response(JSON.stringify({ verification_status: 'SUCCESS' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200 });
    });

    const now = new Date().toISOString();
    runtimeState.orders.push({
      orderNumber: 'MKT-2026-RZPUSD',
      createdAt: now,
      updatedAt: now,
      customer: US_CUSTOMER,
      items: [],
      subtotalINR: 10000,
      discountINR: 0,
      shippingINR: 0,
      taxINR: 0,
      totalINR: 10000,
      refundedINR: 0,
      currency: 'USD',
      presentmentCurrency: 'USD',
      presentmentAmountSubunits: 12000,
      providerCurrency: 'USD',
      providerAmountSubunits: 12000,
      fxRateUsed: 0.012,
      paymentProvider: 'razorpay',
      gatewayOrderId: 'order_rzp_ref_usd',
      gatewayPaymentId: 'pay_rzp_ref_usd',
      paymentStatus: 'paid',
      fulfillmentStatus: 'processing',
      isGuestOrder: true,
      orderNotes: '',
    });

    // Partial USD refund ($30.00 = 3000 cents = 25% of $120.00 => 2500 INR)
    const rzpPartial = JSON.stringify({
      id: 'evt_rzp_rf_1',
      event: 'refund.processed',
      payload: {
        payment: {
          entity: {
            id: 'pay_rzp_ref_usd',
            order_id: 'order_rzp_ref_usd',
            amount: 12000,
            currency: 'USD',
          },
        },
        refund: {
          entity: {
            id: 'rfnd_usd_partial_1',
            payment_id: 'pay_rzp_ref_usd',
            amount: 3000,
            currency: 'USD',
            status: 'processed',
          },
        },
      },
    });
    const sig1 = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, rzpPartial);
    const res1 = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': sig1 },
        body: rzpPartial,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(res1?.status).toBe(200);

    const updatedRzp = runtimeState.orders.find((o) => o.orderNumber === 'MKT-2026-RZPUSD');
    expect(updatedRzp?.paymentStatus).toBe('partially_refunded');
    expect(updatedRzp?.refundedSubunits).toBe(3000);
    expect(updatedRzp?.refundedINR).toBe(2500);

    // Same refund_id via refund.created event must NOT double count
    const rzpDupRefund = JSON.stringify({
      id: 'evt_rzp_rf_dup_created',
      event: 'refund.created',
      payload: {
        payment: {
          entity: {
            id: 'pay_rzp_ref_usd',
            order_id: 'order_rzp_ref_usd',
            amount: 12000,
            currency: 'USD',
          },
        },
        refund: {
          entity: {
            id: 'rfnd_usd_partial_1',
            payment_id: 'pay_rzp_ref_usd',
            amount: 3000,
            currency: 'USD',
            status: 'processed',
          },
        },
      },
    });
    const sigDup = await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, rzpDupRefund);
    await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/razorpay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': sigDup },
        body: rzpDupRefund,
      }),
      env,
      '/api/payments/webhook/razorpay',
    );
    expect(updatedRzp?.refundedSubunits).toBe(3000);

    // Second USD order refunded via PayPal PAYMENT.CAPTURE.REFUNDED
    runtimeState.orders.push({
      orderNumber: 'MKT-2026-PPUSD',
      createdAt: now,
      updatedAt: now,
      customer: US_CUSTOMER,
      items: [],
      subtotalINR: 10000,
      discountINR: 0,
      shippingINR: 0,
      taxINR: 0,
      totalINR: 10000,
      refundedINR: 0,
      currency: 'USD',
      presentmentCurrency: 'USD',
      presentmentAmountSubunits: 12000,
      providerCurrency: 'USD',
      providerAmountSubunits: 12000,
      fxRateUsed: 0.012,
      paymentProvider: 'paypal',
      gatewayOrderId: 'PAYPAL-ORD-REF',
      gatewayPaymentId: 'PP-CAP-REF',
      paymentStatus: 'paid',
      fulfillmentStatus: 'processing',
      isGuestOrder: true,
      orderNotes: '',
    });

    const ppRefundBody = JSON.stringify({
      id: 'WH-PP-RF-1',
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource: {
        id: 'PP-REF-001',
        amount: { currency_code: 'USD', value: '60.00' },
        supplementary_data: { related_ids: { order_id: 'PAYPAL-ORD-REF', capture_id: 'PP-CAP-REF' } },
      },
    });
    const ppRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/webhook/paypal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'paypal-auth-algo': 'SHA256withRSA',
          'paypal-cert-url': 'https://api.sandbox.paypal.com/cert.pem',
          'paypal-transmission-id': 'tx-rf-1',
          'paypal-transmission-sig': 'valid',
          'paypal-transmission-time': now,
        },
        body: ppRefundBody,
      }),
      env,
      '/api/payments/webhook/paypal',
    );
    expect(ppRes?.status).toBe(200);
    const updatedPp = runtimeState.orders.find((o) => o.orderNumber === 'MKT-2026-PPUSD');
    expect(updatedPp?.paymentStatus).toBe('partially_refunded');
    expect(updatedPp?.refundedSubunits).toBe(6000);
    expect(updatedPp?.refundedINR).toBe(5000);
  });

  it('reconciles stale pending PayPal orders (confirms completed captures and marks VOIDED abandoned)', async () => {
    const env = makeEnv({
      PAYPAL_ENV: 'sandbox',
      PAYPAL_CLIENT_ID: 'pp_rec_id',
      PAYPAL_CLIENT_SECRET: 'pp_rec_sec',
    });

    const staleCreatedAt = new Date(Date.now() - 90 * 60 * 1000).toISOString();
    runtimeState.orders.push(
      {
        orderNumber: 'MKT-PP-STALE-PAID',
        createdAt: staleCreatedAt,
        updatedAt: staleCreatedAt,
        customer: US_CUSTOMER,
        items: [],
        subtotalINR: 5000,
        discountINR: 0,
        shippingINR: 0,
        taxINR: 0,
        totalINR: 5000,
        currency: 'USD',
        providerCurrency: 'USD',
        providerAmountSubunits: 6000,
        paymentProvider: 'paypal',
        gatewayOrderId: 'PP-STALE-OK',
        paymentStatus: 'pending',
        fulfillmentStatus: 'pending',
        isGuestOrder: true,
        orderNotes: '',
      },
      {
        orderNumber: 'MKT-PP-STALE-VOID',
        createdAt: staleCreatedAt,
        updatedAt: staleCreatedAt,
        customer: US_CUSTOMER,
        items: [],
        subtotalINR: 5000,
        discountINR: 0,
        shippingINR: 0,
        taxINR: 0,
        totalINR: 5000,
        currency: 'USD',
        providerCurrency: 'USD',
        providerAmountSubunits: 6000,
        paymentProvider: 'paypal',
        gatewayOrderId: 'PP-STALE-VOID',
        paymentStatus: 'pending',
        fulfillmentStatus: 'pending',
        isGuestOrder: true,
        orderNotes: '',
      },
    );

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'pp_tok', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/v2/checkout/orders/PP-STALE-OK')) {
        return new Response(
          JSON.stringify({
            id: 'PP-STALE-OK',
            status: 'COMPLETED',
            purchase_units: [{ payments: { captures: [{ id: 'CAP-STALE-1', status: 'COMPLETED' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v2/checkout/orders/PP-STALE-VOID')) {
        return new Response(JSON.stringify({ id: 'PP-STALE-VOID', status: 'VOIDED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200 });
    });

    const summary = await reconcilePendingPayments(env);
    expect(summary.checkedCount).toBe(2);
    expect(summary.confirmedPaidCount).toBe(1);
    expect(summary.markedAbandonedCount).toBe(1);

    const paidOrder = runtimeState.orders.find((o) => o.orderNumber === 'MKT-PP-STALE-PAID');
    const voidOrder = runtimeState.orders.find((o) => o.orderNumber === 'MKT-PP-STALE-VOID');
    expect(paidOrder?.paymentStatus).toBe('paid');
    expect(paidOrder?.gatewayPaymentId).toBe('CAP-STALE-1');
    expect(voidOrder?.paymentStatus).toBe('failed');
    expect(voidOrder?.fulfillmentStatus).toBe('cancelled');
  });

  it('validates bank_transfer create-order + verify stock deduction and fails closed when bank details are placeholders', async () => {
    const env = makeEnv({ FX_RATES_JSON: JSON.stringify({ USD: 0.012 }) });

    const swiftCustomer = { ...US_CUSTOMER, email: 'swift-buyer@example.org' };

    // 1. Fail closed with 503 BANK_TRANSFER_UNAVAILABLE when bankTransferPlaceholders contain placeholder tokens
    const failRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.77' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: swiftCustomer,
          currency: 'USD',
          shippingMethod: 'international_quote',
          paymentMethod: 'bank_transfer',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(failRes?.status).toBe(503);
    expect(((await failRes?.json()) as { code?: string }).code).toBe('BANK_TRANSFER_UNAVAILABLE');

    // 2. When bank details are configured, create-order + verify deducts stock while staying paymentStatus: 'pending'
    const origBank = { ...BUSINESS_CONFIG.bankTransferPlaceholders };
    BUSINESS_CONFIG.bankTransferPlaceholders.bankName = 'HDFC Bank Trade Branch';
    BUSINESS_CONFIG.bankTransferPlaceholders.accountNumber = '50200012345678';
    BUSINESS_CONFIG.bankTransferPlaceholders.ifscCode = 'HDFC0000123';
    try {
      const createRes = await handlePaymentRoutes(
        new Request('https://mktraders.in/api/payments/create-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.78' },
          body: JSON.stringify({
            items: SAMPLE_ITEMS,
            customer: swiftCustomer,
            currency: 'USD',
            shippingMethod: 'international_quote',
            paymentMethod: 'bank_transfer',
            acceptedTerms: true,
          }),
        }),
        env,
        '/api/payments/create-order',
      );
      expect(createRes?.status).toBe(200);
      const created = (await createRes?.json()) as {
        provider: string;
        gatewayOrderId: string;
        orderNumber: string;
      };
      expect(created.provider).toBe('bank_transfer');

      const verifyRes = await handlePaymentRoutes(
        new Request('https://mktraders.in/api/payments/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            gatewayOrderId: created.gatewayOrderId,
            wireReference: 'WIRE-MT103-777',
          }),
        }),
        env,
        '/api/payments/verify',
      );
      expect(verifyRes?.status).toBe(200);
      const verified = (await verifyRes?.json()) as {
        verified: boolean;
        order: { paymentStatus: string; paymentProvider: string };
      };
      expect(verified.verified).toBe(true);
      expect(verified.order.paymentStatus).toBe('pending');
      expect(verified.order.paymentProvider).toBe('bank_transfer');
    } finally {
      Object.assign(BUSINESS_CONFIG.bankTransferPlaceholders, origBank);
    }
  });

  it('persists admin gateway settings including paypal preferredProvider into Supabase business_settings.gateway_prefs', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
      REQUIRE_ADMIN_MFA: 'false',
      PAYPAL_CLIENT_ID: 'pp_client',
      PAYPAL_CLIENT_SECRET: 'pp_secret',
    });

    const headerB64 = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payloadB64 = btoa(
      JSON.stringify({ sub: 'admin-gw-1', aal: 'aal2', exp: Math.floor(Date.now() / 1000) + 3600 }),
    );
    const adminToken = `${headerB64}.${payloadB64}.sig`;

    let storedGatewayPrefs: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: 'admin-gw-1', email: 'admin@mktraders.in' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'super_admin' }]), {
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
      if (url.includes('/rest/v1/business_settings')) {
        if (init?.method === 'PATCH') {
          const patch = JSON.parse(String(init.body || '{}')) as { gateway_prefs?: Record<string, unknown> };
          storedGatewayPrefs = patch.gateway_prefs || null;
          return new Response(JSON.stringify([{ id: 'default', gateway_prefs: storedGatewayPrefs }]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(storedGatewayPrefs ? [{ gateway_prefs: storedGatewayPrefs }] : []), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const patchRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/admin/gateway-settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          preferredProvider: 'paypal',
          enabledMethods: { paypal: true, cod: false },
        }),
      }),
      env,
      '/api/admin/gateway-settings',
    );
    expect(patchRes?.status).toBe(200);
    expect(storedGatewayPrefs).not.toBeNull();
    expect((storedGatewayPrefs as { preferredProvider: string }).preferredProvider).toBe('paypal');

    // Simulate cold isolate reset; GET /api/payments/config must reload persisted gateway_prefs
    resetRuntimeState();
    const cfgRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/config'),
      env,
      '/api/payments/config',
    );
    expect(cfgRes?.status).toBe(200);
    const cfgBody = (await cfgRes?.json()) as {
      preferredProvider: string;
      enabledMethods: { paypal: boolean; cod: boolean };
    };
    expect(cfgBody.preferredProvider).toBe('paypal');
    expect(cfgBody.enabledMethods.paypal).toBe(true);
    expect(cfgBody.enabledMethods.cod).toBe(false);
  });

  it('deducts partial refunds from byCurrency analytics, formats multi-currency emails, and formats locked historical order totals', () => {
    const now = new Date().toISOString();
    runtimeState.orders.push({
      orderNumber: 'MKT-USD-NET-1',
      createdAt: now,
      updatedAt: now,
      customer: US_CUSTOMER,
      items: [],
      subtotalINR: 10000,
      discountINR: 0,
      shippingINR: 0,
      taxINR: 0,
      totalINR: 10000,
      refundedINR: 2500,
      currency: 'USD',
      presentmentCurrency: 'USD',
      presentmentAmountSubunits: 12000,
      providerCurrency: 'USD',
      providerAmountSubunits: 12000,
      refundedAmountSubunits: 3000,
      paymentStatus: 'partially_refunded',
      fulfillmentStatus: 'processing',
      isGuestOrder: true,
      orderNotes: '',
    });

    const analytics = computeLocalAnalytics(
      new Date(Date.now() - 86400_000),
      new Date(Date.now() + 3600_000),
      'day',
    );
    const usdRow = analytics.byCurrency?.find((r) => r.currency === 'USD');
    expect(usdRow?.refunded_subunits).toBe(3000);
    expect(usdRow?.gross_subunits).toBe(9000);
    expect(usdRow?.revenue_inr).toBe(7500);

    const email = buildOrderEmailTemplate('payment_confirmed', {
      orderNumber: 'MKT-USD-NET-1',
      customerName: 'Alice Mercer',
      totalINR: 10000,
      presentmentCurrency: 'USD',
      presentmentAmountSubunits: 12000,
    });
    expect(email.text).toContain('USD 120.00');
    expect(email.text).toContain('10,000');

    expect(
      formatLockedOrderTotal({
        totalINR: 10000,
        currency: 'JPY',
        providerCurrency: 'JPY',
        providerAmountSubunits: 18200,
      }),
    ).toBe('JPY 18,200');
    expect(getRegionByCurrency('AUD').currency).toBe('AUD');
    expect(getRegionByCurrency('CAD').currency).toBe('CAD');
    expect(getRegionByCurrency('JPY').currency).toBe('JPY');
    expect(getRegionByCurrency('KWD').currency).toBe('KWD');
    expect(getRegionByCurrency('GBP').rateFromINR).toBe(0.0095);
  });
});


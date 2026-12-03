import { describe, expect, it } from 'vitest';
import { hmacSha256Hex } from '../../worker/lib/crypto';
import { runtimeState } from '../../worker/lib/state';
import {
  computeOrderRequestHash,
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

    // prod-rice-1121 / v-rice-1121-25kg has minOrderQty: 2
    const belowMoq = await validateAndPriceOrderItems(
      env,
      [{ productId: 'prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 1 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(belowMoq.ok).toBe(false);
    if (!belowMoq.ok) expect(belowMoq.code).toBe('BELOW_MOQ');
  });

  it('computes authoritative volume discount, free domestic shipping, and GST', async () => {
    const env = makeEnv();
    // 5 x ₹2850 with 4% volume discount => 2736 * 5 = 13680 INR (free shipping >= 2500, 5% GST)
    const res = await validateAndPriceOrderItems(
      env,
      [{ productId: 'prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 5 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.items[0].volumeDiscountPercent).toBe(4);
      expect(res.items[0].unitPriceINR).toBe(2736);
      expect(res.subtotalINR).toBe(13680);
      expect(res.shippingINR).toBe(0);
      expect(res.taxRatePercent).toBe(5);
      expect(res.taxINR).toBe(Math.round(13680 * 0.05));
      expect(res.totalINR).toBe(13680 + res.taxINR);
    }
  });

  it('applies international export quote shipping rules and gates demo promo codes in production', async () => {
    const devEnv = makeEnv({ APP_ENV: 'development' });
    const devPromo = await validateAndPriceOrderItems(
      devEnv,
      [{ productId: 'prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      { shippingMethod: 'domestic_standard', countryCode: 'AE', promoCode: 'DEMO10' },
    );
    expect(devPromo.ok).toBe(true);
    if (devPromo.ok) {
      expect(devPromo.shippingMethod).toBe('international_quote');
      expect(devPromo.shippingINR).toBeNull();
      expect(devPromo.taxINR).toBe(0);
      expect(devPromo.promoCode).toBe('DEMO10');
      expect(devPromo.discountINR).toBeGreaterThan(0);
    }

    const prodEnv = makeEnv({ APP_ENV: 'production' });
    const prodPromo = await validateAndPriceOrderItems(
      prodEnv,
      [{ productId: 'prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN', promoCode: 'DEMO10' },
    );
    expect(prodPromo.ok).toBe(true);
    if (prodPromo.ok) {
      expect(prodPromo.promoCode).toBeNull();
      expect(prodPromo.discountINR).toBe(0);
    }

    const prodOptIn = await validateAndPriceOrderItems(
      makeEnv({ APP_ENV: 'production', ENABLE_DEMO_PROMOS: 'true' }),
      [{ productId: 'prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN', promoCode: 'DEMO10' },
    );
    expect(prodOptIn.ok).toBe(true);
    if (prodOptIn.ok) {
      expect(prodOptIn.promoCode).toBe('DEMO10');
      expect(prodOptIn.discountINR).toBeGreaterThan(0);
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
    expect(config.demoPromosEnabled).toBe(true);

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
        customer: {
          fullName: 'Test Buyer',
          phone: '9876543210',
          email: 'buyer@mktraders.in',
          houseBuilding: 'House 12',
          streetArea: 'Market Road',
          city: 'Rampur',
          state: 'Uttar Pradesh',
          postalCode: '244927',
          countryCode: 'IN',
        },
        items: [{ productId: 'prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2 }],
      }),
    });

    const res = await handlePaymentRoutes(
      req,
      env,
      '/api/payments/create-order',
    );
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

    // Seed a matching pending order in runtimeState so payment.captured succeeds cleanly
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

    // Replay the exact same event ID => idempotent duplicate response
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

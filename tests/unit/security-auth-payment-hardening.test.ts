import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS, seedTestProducts } from '../fixtures/isolatedProducts';
import { hmacSha256Hex } from '../../worker/lib/crypto';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import { handleAuthRoutes } from '../../worker/modules/auth';
import { validateAndPriceOrderItems } from '../../worker/modules/orders';
import { handlePaymentRoutes } from '../../worker/modules/payments';
import type { Env } from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    ...overrides,
  } as Env;
}

const VALID_IN_CUSTOMER = {
  fullName: 'Ananya Verma',
  phone: '9876543210',
  email: 'ananya@mktraders.in',
  houseBuilding: 'Plot 14, Sector 8',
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

describe('security, auth, catalog, and payment verification hardening', () => {
  beforeEach(() => {
    seedTestProducts();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetRuntimeState();
  });

  it('enforces Turnstile, safe redirects, anti-enumeration, and rate limits on POST /api/auth/resend-verification', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://demo.supabase.co',
      SUPABASE_ANON_KEY: 'anon-test-key',
      TURNSTILE_SECRET_KEY: 'turnstile-secret-test',
      APP_URL: 'https://mktraders.in',
    });

    // Missing Turnstile token must fail with 400
    const missingTokenRes = await handleAuthRoutes(
      new Request('https://mktraders.in/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.21' },
        body: JSON.stringify({ email: 'buyer@example.com' }),
      }),
      env,
      '/api/auth/resend-verification',
    );
    expect(missingTokenRes?.status).toBe(400);

    // Unsafe external redirect URL must be rejected
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('turnstile')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.includes('/auth/v1/resend')) {
        return new Response(JSON.stringify({ message: 'User not found' }), { status: 400 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const badRedirectRes = await handleAuthRoutes(
      new Request('https://mktraders.in/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.22' },
        body: JSON.stringify({
          email: 'buyer@example.com',
          emailRedirectTo: 'https://evil.example.com/steal',
          turnstileToken: 'valid-turnstile-token',
        }),
      }),
      env,
      '/api/auth/resend-verification',
    );
    expect(badRedirectRes?.status).toBe(400);

    // Even when Supabase returns an error, response stays generic 200 to prevent account enumeration
    const okRes = await handleAuthRoutes(
      new Request('https://mktraders.in/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.23' },
        body: JSON.stringify({
          email: 'nonexistent@example.com',
          emailRedirectTo: 'https://mktraders.in/auth/callback',
          turnstileToken: 'valid-turnstile-token',
        }),
      }),
      env,
      '/api/auth/resend-verification',
    );
    expect(okRes?.status).toBe(200);
    const okBody = (await okRes?.json()) as { ok: boolean; message: string };
    expect(okBody.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('enforces progressive failure lockout on POST /api/auth/login after repeated invalid passwords', async () => {
    const env = makeEnv({
      SUPABASE_URL: 'https://demo.supabase.co',
      SUPABASE_ANON_KEY: 'anon-test-key',
    });

    let supabaseCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      supabaseCalls += 1;
      return new Response(JSON.stringify({ error_description: 'Invalid login credentials' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    for (let i = 0; i < 5; i += 1) {
      const res = await handleAuthRoutes(
        new Request('https://mktraders.in/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.45' },
          body: JSON.stringify({ email: 'victim@example.com', password: `wrong-pass-${i}` }),
        }),
        env,
        '/api/auth/login',
      );
      expect(res?.status).toBe(401);
    }

    // 6th invalid attempt triggers the progressive 15-minute lockout
    const sixthRes = await handleAuthRoutes(
      new Request('https://mktraders.in/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.45' },
        body: JSON.stringify({ email: 'victim@example.com', password: 'wrong-pass-5' }),
      }),
      env,
      '/api/auth/login',
    );
    expect(sixthRes?.status).toBe(429);

    // 7th attempt must be blocked by lockout BEFORE hitting Supabase Auth
    const lockedRes = await handleAuthRoutes(
      new Request('https://mktraders.in/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.45' },
        body: JSON.stringify({ email: 'victim@example.com', password: 'correct-password' }),
      }),
      env,
      '/api/auth/login',
    );
    expect(lockedRes?.status).toBe(429);
    expect(supabaseCalls).toBe(6);
  });

  it('blocks duplicate line-item stock bypass and bulk_enquiry direct checkout in validateAndPriceOrderItems', async () => {
    const env = makeEnv();
    const baseProduct = PRODUCTS.find((p) => p.id === 'test-prod-rice-1121');
    expect(baseProduct).toBeDefined();

    runtimeState.products = [
      {
        ...baseProduct!,
        stockQuantity: 3,
      } as unknown as Record<string, unknown>,
      {
        ...baseProduct!,
        id: 'prod-bulk-only-test',
        availability: 'bulk_enquiry',
        enableBuyNow: false,
      } as unknown as Record<string, unknown>,
    ];

    // Two line items of qty 2 each for the same product with stockQuantity 3 => cumulative qty 4 > 3
    const splitRes = await validateAndPriceOrderItems(
      env,
      [
        { productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2, selectedSize: 'A' },
        { productId: 'test-prod-rice-1121', variantId: 'v-rice-1121-25kg', quantity: 2, selectedSize: 'B' },
      ],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(splitRes.ok).toBe(false);
    if (!splitRes.ok) {
      expect(splitRes.status).toBe(409);
      expect(splitRes.code).toBe('INSUFFICIENT_STOCK');
    }

    // Bulk-enquiry-only product with enableBuyNow: false cannot be bought directly
    const bulkRes = await validateAndPriceOrderItems(
      env,
      [{ productId: 'prod-bulk-only-test', variantId: 'v-rice-1121-25kg', quantity: 1 }],
      { shippingMethod: 'domestic_standard', countryCode: 'IN' },
    );
    expect(bulkRes.ok).toBe(false);
    if (!bulkRes.ok) {
      expect(bulkRes.status).toBe(400);
      expect(bulkRes.code).toBe('PRODUCT_UNAVAILABLE');
    }
  });

  it('validates customer address and enforces Idempotency-Key replay/conflict on POST /api/payments/create-order', async () => {
    const env = makeEnv({
      RAZORPAY_KEY_ID: 'rzp_test_idem',
      RAZORPAY_KEY_SECRET: 'rzp_secret_idem',
    });

    // Reject invalid address (bad Indian PIN & missing street)
    const badAddrRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.31' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: { fullName: 'A', phone: '123', postalCode: '000', countryCode: 'IN' },
          currency: 'INR',
          shippingMethod: 'domestic_standard',
          paymentMethod: 'upi',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(badAddrRes?.status).toBe(400);

    let razorpayCreateCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        razorpayCreateCalls += 1;
        const sent = JSON.parse(String(init?.body || '{}'));
        return new Response(
          JSON.stringify({ id: `order_rzp_idem_${razorpayCreateCalls}`, amount: sent.amount, currency: sent.currency }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const payload = {
      items: SAMPLE_ITEMS,
      customer: VALID_IN_CUSTOMER,
      currency: 'INR',
      shippingMethod: 'domestic_standard',
      paymentMethod: 'upi',
      acceptedTerms: true,
    };

    const firstRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'pay_idem_test_123456',
          'cf-connecting-ip': '198.51.100.32',
        },
        body: JSON.stringify(payload),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(firstRes?.status).toBe(200);
    const firstBody = (await firstRes?.json()) as { gatewayOrderId: string; orderNumber: string };

    // Replay identical request with same Idempotency-Key -> no second Razorpay API call
    const replayRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'pay_idem_test_123456',
          'cf-connecting-ip': '198.51.100.32',
        },
        body: JSON.stringify(payload),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(replayRes?.status).toBe(200);
    const replayBody = (await replayRes?.json()) as {
      idempotentReplay?: boolean;
      gatewayOrderId: string;
      orderNumber: string;
    };
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.gatewayOrderId).toBe(firstBody.gatewayOrderId);
    expect(razorpayCreateCalls).toBe(1);

    // Different cart payload reusing same Idempotency-Key -> 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'pay_idem_test_123456',
          'cf-connecting-ip': '198.51.100.32',
        },
        body: JSON.stringify({
          ...payload,
          items: [{ ...SAMPLE_ITEMS[0], quantity: 3 }],
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(conflictRes?.status).toBe(409);
  });

  it('verifies Razorpay payment status/amount/currency via API, auto-captures authorized payments, and recovers webhook-before-verify races', async () => {
    const env = makeEnv({
      RAZORPAY_KEY_ID: 'rzp_test_verify',
      RAZORPAY_KEY_SECRET: 'rzp_secret_verify',
      RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_verify',
    });

    let createdAmount = 0;
    let paymentApiState: {
      status: string;
      amount?: number;
      currency?: string;
      orderId?: string;
    } = { status: 'failed' };
    let captureCalled = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        const sent = JSON.parse(String(init?.body || '{}'));
        createdAmount = Number(sent.amount);
        return new Response(
          JSON.stringify({ id: 'order_rzp_srv_check', amount: createdAmount, currency: 'INR' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/capture')) {
        captureCalled = true;
        return new Response(
          JSON.stringify({
            id: 'pay_rzp_auth_1',
            order_id: 'order_rzp_srv_check',
            status: 'captured',
            amount: createdAmount,
            currency: 'INR',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://api.razorpay.com/v1/payments/')) {
        return new Response(
          JSON.stringify({
            id: url.split('/').pop(),
            order_id: paymentApiState.orderId ?? 'order_rzp_srv_check',
            status: paymentApiState.status,
            amount: paymentApiState.amount ?? createdAmount,
            currency: paymentApiState.currency ?? 'INR',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const createRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.40' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: VALID_IN_CUSTOMER,
          currency: 'INR',
          shippingMethod: 'domestic_standard',
          paymentMethod: 'upi',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(createRes?.status).toBe(200);

    const paymentId = 'pay_rzp_auth_1';
    const validSig = await hmacSha256Hex(env.RAZORPAY_KEY_SECRET!, `order_rzp_srv_check|${paymentId}`);

    // 1. Failed payment on Razorpay API must be rejected even with a valid signature
    paymentApiState = { status: 'failed' };
    const failedRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gatewayOrderId: 'order_rzp_srv_check',
          razorpay_order_id: 'order_rzp_srv_check',
          razorpay_payment_id: paymentId,
          razorpay_signature: validSig,
        }),
      }),
      env,
      '/api/payments/verify',
    );
    expect(failedRes?.status).toBe(400);

    // 2. Amount mismatch on Razorpay API must be rejected
    paymentApiState = { status: 'captured', amount: createdAmount - 100 };
    const mismatchRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gatewayOrderId: 'order_rzp_srv_check',
          razorpay_order_id: 'order_rzp_srv_check',
          razorpay_payment_id: paymentId,
          razorpay_signature: validSig,
        }),
      }),
      env,
      '/api/payments/verify',
    );
    expect(mismatchRes?.status).toBe(400);

    // 3. Authorized payment triggers server auto-capture and confirms order
    paymentApiState = { status: 'authorized', amount: createdAmount, currency: 'INR' };
    const authCaptureRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gatewayOrderId: 'order_rzp_srv_check',
          razorpay_order_id: 'order_rzp_srv_check',
          razorpay_payment_id: paymentId,
          razorpay_signature: validSig,
        }),
      }),
      env,
      '/api/payments/verify',
    );
    expect(authCaptureRes?.status).toBe(200);
    expect(captureCalled).toBe(true);
    const authCaptureBody = (await authCaptureRes?.json()) as {
      verified: boolean;
      order: { paymentStatus: string; orderNumber: string };
    };
    expect(authCaptureBody.verified).toBe(true);
    expect(authCaptureBody.order.paymentStatus).toBe('paid');

    // 4. Subsequent verify retry after session is deleted (simulating webhook-before-verify race)
    // must recover with 200 alreadyVerified:true ONLY when valid HMAC signature is presented
    const forgedRetryRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gatewayOrderId: 'order_rzp_srv_check',
          razorpay_order_id: 'order_rzp_srv_check',
          razorpay_payment_id: paymentId,
          razorpay_signature: 'deadbeef',
        }),
      }),
      env,
      '/api/payments/verify',
    );
    expect(forgedRetryRes?.status).toBe(400);

    // Simulate order already refunded — late verify must NOT downgrade paymentStatus back to 'paid'
    const storedOrder = runtimeState.orders.find(
      (o) => o.orderNumber === authCaptureBody.order.orderNumber,
    );
    expect(storedOrder).toBeDefined();
    storedOrder!.paymentStatus = 'refunded';

    const raceRecoveryRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gatewayOrderId: 'order_rzp_srv_check',
          razorpay_order_id: 'order_rzp_srv_check',
          razorpay_payment_id: paymentId,
          razorpay_signature: validSig,
        }),
      }),
      env,
      '/api/payments/verify',
    );
    expect(raceRecoveryRes?.status).toBe(200);
    const raceBody = (await raceRecoveryRes?.json()) as {
      verified: boolean;
      alreadyVerified?: boolean;
      order: { paymentStatus: string };
    };
    expect(raceBody.verified).toBe(true);
    expect(raceBody.alreadyVerified).toBe(true);
    expect(raceBody.order.paymentStatus).toBe('refunded');
  });

  it('rejects Cashfree order_currency or order_amount mismatches during POST /api/payments/verify', async () => {
    const env = makeEnv({
      PAYMENT_PROVIDER: 'cashfree',
      CASHFREE_CLIENT_ID: 'cf_app_test',
      CASHFREE_CLIENT_SECRET: 'cf_secret_test',
      CASHFREE_ENV: 'sandbox',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/pg/orders')) {
        return new Response(
          JSON.stringify({ order_id: 'cf_ord_mismatch', payment_session_id: 'cf_sess_1' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/pg/orders/')) {
        return new Response(
          JSON.stringify({
            order_id: 'cf_ord_mismatch',
            order_status: 'PAID',
            order_currency: 'USD', // tampered currency mismatch against INR session
            order_amount: 1.0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const createRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.55' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: VALID_IN_CUSTOMER,
          currency: 'INR',
          shippingMethod: 'domestic_standard',
          paymentMethod: 'upi',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(createRes?.status).toBe(200);
    const createBody = (await createRes?.json()) as { gatewayOrderId: string };

    const verifyRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gatewayOrderId: createBody.gatewayOrderId }),
      }),
      env,
      '/api/payments/verify',
    );
    expect(verifyRes?.status).toBe(400);
    const verifyBody = (await verifyRes?.json()) as { code?: string };
    expect(verifyBody.code).toBe('CURRENCY_MISMATCH');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedTestProducts } from '../fixtures/isolatedProducts';
import { hmacSha256Hex } from '../../worker/lib/crypto';
import {
  detectCashfreeCredentials,
  detectPayPalCredentials,
  detectRazorpayCredentials,
  detectStripeCredentials,
  resolvePaymentModePolicy,
  validateWorkerEnv,
} from '../../worker/lib/env';
import {
  buildPaymentSetupChecklist,
  detectGatewayConfig,
  handlePaymentRoutes,
} from '../../worker/modules/payments';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import type { Env } from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    ENABLE_COD: 'true',
    PAYMENT_PROVIDER: 'auto',
    ...overrides,
  };
}

const VALID_CUSTOMER = {
  fullName: 'Aarav Sharma',
  email: 'aarav@example.in',
  phone: '+91 98765 43210',
  houseBuilding: '14 Civil Lines',
  streetArea: 'Station Road',
  city: 'Rampur',
  state: 'Uttar Pradesh',
  postalCode: '244901',
  countryCode: 'IN',
  countryName: 'India',
};

const SAMPLE_ITEMS = [
  {
    productId: 'test-prod-rice-1121',
    variantId: 'v-rice-1121-25kg',
    quantity: 1,
  },
];

describe('Payment Environment Detection, PAYMENT_MODE Safety Guard, and Razorpay Verification Hardening', () => {
  beforeEach(() => {
    resetRuntimeState();
    seedTestProducts();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // 1. Razorpay rzp_test_ detected as test, never live
  it('detects Razorpay rzp_test_ credentials as test and never live', () => {
    const env = makeEnv({
      APP_ENV: 'development',
      PAYMENT_MODE: 'test',
      RAZORPAY_KEY_ID: 'rzp_test_local123',
      RAZORPAY_KEY_SECRET: 'rzp_test_secret_abc',
    });

    const cred = detectRazorpayCredentials(env);
    expect(cred.configured).toBe(true);
    expect(cred.environment).toBe('test');

    const cfg = detectGatewayConfig(env);
    expect(cfg.mode).toBe('test');
    expect(cfg.paymentMode).toBe('test');
    expect(cfg.paymentEnvironment).toBe('test');
    expect(cfg.livePaymentsEnabled).toBe(false);
    expect(cfg.testCheckoutAllowed).toBe(true);
    expect(cfg.onlinePaymentsConfigured).toBe(true);
    expect(cfg.activeProvider).toBe('razorpay');
    expect(cfg.providers.razorpay.environment).toBe('test');
    expect(cfg.providers.razorpay.available).toBe(true);
    expect(cfg.providers.razorpay.keyId).toBe('rzp_test_local123');
  });

  // 2. Razorpay rzp_live_ detected as live only when PAYMENT_MODE=live
  it('detects Razorpay rzp_live_ as live only when PAYMENT_MODE=live', () => {
    const env = makeEnv({
      APP_ENV: 'production',
      PAYMENT_MODE: 'live',
      RAZORPAY_KEY_ID: 'rzp_live_prod123',
      RAZORPAY_KEY_SECRET: 'rzp_live_secret_xyz',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
      TURNSTILE_SECRET_KEY: 'turnstile-sec',
    });

    const cfg = detectGatewayConfig(env);
    expect(cfg.mode).toBe('live');
    expect(cfg.paymentMode).toBe('live');
    expect(cfg.paymentEnvironment).toBe('live');
    expect(cfg.livePaymentsEnabled).toBe(true);
    expect(cfg.testCheckoutAllowed).toBe(false);
    expect(cfg.onlinePaymentsConfigured).toBe(true);
    expect(cfg.activeProvider).toBe('razorpay');
    expect(cfg.providers.razorpay.environment).toBe('live');
    expect(cfg.providers.razorpay.available).toBe(true);
  });

  // 3. Missing Razorpay key ID or secret -> unavailable
  it('marks Razorpay unavailable when key ID or secret is missing', () => {
    const missingSecret = detectGatewayConfig(
      makeEnv({
        PAYMENT_MODE: 'test',
        RAZORPAY_KEY_ID: 'rzp_test_onlyid',
      }),
    );
    expect(missingSecret.onlinePaymentsConfigured).toBe(false);
    expect(missingSecret.livePaymentsEnabled).toBe(false);
    expect(missingSecret.testCheckoutAllowed).toBe(false);
    expect(missingSecret.providers.razorpay.environment).toBe('invalid');
    expect(missingSecret.providers.razorpay.keyId).toBeNull();
    expect(missingSecret.paymentEnvironment).toBe('misconfigured');

    const missingKeyId = detectGatewayConfig(
      makeEnv({
        PAYMENT_MODE: 'test',
        RAZORPAY_KEY_SECRET: 'rzp_only_secret',
      }),
    );
    expect(missingKeyId.onlinePaymentsConfigured).toBe(false);
    expect(missingKeyId.providers.razorpay.environment).toBe('invalid');

    const missingBoth = detectGatewayConfig(makeEnv({ PAYMENT_MODE: 'test' }));
    expect(missingBoth.onlinePaymentsConfigured).toBe(false);
    expect(missingBoth.providers.razorpay.environment).toBe('unconfigured');
    expect(missingBoth.paymentEnvironment).toBe('disabled');
  });

  // 4. Invalid Razorpay key prefix -> unavailable
  it('rejects invalid Razorpay key prefixes as unavailable', () => {
    const invalid = detectGatewayConfig(
      makeEnv({
        PAYMENT_MODE: 'test',
        RAZORPAY_KEY_ID: 'rzp_custom_12345',
        RAZORPAY_KEY_SECRET: 'secret_12345',
      }),
    );
    expect(invalid.onlinePaymentsConfigured).toBe(false);
    expect(invalid.providers.razorpay.environment).toBe('invalid');
    expect(invalid.providers.razorpay.keyId).toBeNull();
    expect(invalid.paymentEnvironment).toBe('misconfigured');
    expect(invalid.configErrorCode).toBe('INVALID_PAYMENT_CREDENTIALS');
  });

  // 5 & 6. PAYMENT_MODE=test allows rzp_test_ in dev and rejects rzp_live_
  it('blocks live Razorpay keys when PAYMENT_MODE=test (explicit or dev default)', async () => {
    const env = makeEnv({
      APP_ENV: 'development',
      PAYMENT_MODE: 'test',
      RAZORPAY_KEY_ID: 'rzp_live_accidental',
      RAZORPAY_KEY_SECRET: 'rzp_live_secret_accidental',
    });

    const cfg = detectGatewayConfig(env);
    expect(cfg.onlinePaymentsConfigured).toBe(false);
    expect(cfg.livePaymentsEnabled).toBe(false);
    expect(cfg.testCheckoutAllowed).toBe(false);
    expect(cfg.paymentEnvironment).toBe('misconfigured');
    expect(cfg.configErrorCode).toBe('LIVE_KEYS_FORBIDDEN_IN_TEST_MODE');
    expect(cfg.providers.razorpay.keyId).toBeNull();

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.11' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: VALID_CUSTOMER,
          currency: 'INR',
          shippingMethod: 'domestic_standard',
          paymentMethod: 'upi',
          acceptedTerms: true,
        }),
      }),
      env,
      '/api/payments/create-order',
    );
    expect(res?.status).toBe(503);
    const body = (await res?.json()) as { code?: string; error?: string };
    expect(body.code).toBe('LIVE_KEYS_FORBIDDEN_IN_TEST_MODE');
    expect(body.error).not.toContain('rzp_live_accidental');
    expect(body.error).not.toContain('rzp_live_secret_accidental');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // 7. PAYMENT_MODE=live with rzp_test_ -> rejected in both dev and production
  it('blocks Razorpay test keys when PAYMENT_MODE=live in development and production', async () => {
    const devLiveMismatch = makeEnv({
      APP_ENV: 'development',
      PAYMENT_MODE: 'live',
      RAZORPAY_KEY_ID: 'rzp_test_mismatch',
      RAZORPAY_KEY_SECRET: 'rzp_test_sec',
    });
    const devCfg = detectGatewayConfig(devLiveMismatch);
    expect(devCfg.onlinePaymentsConfigured).toBe(false);
    expect(devCfg.livePaymentsEnabled).toBe(false);
    expect(devCfg.paymentEnvironment).toBe('misconfigured');
    expect(devCfg.configErrorCode).toBe('PAYMENT_ENV_MISMATCH');

    const devRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.12' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: VALID_CUSTOMER,
          currency: 'INR',
          shippingMethod: 'domestic_standard',
          paymentMethod: 'upi',
          acceptedTerms: true,
        }),
      }),
      devLiveMismatch,
      '/api/payments/create-order',
    );
    expect(devRes?.status).toBe(503);
    expect(((await devRes?.json()) as { code?: string }).code).toBe('PAYMENT_ENV_MISMATCH');

    const prodTestKeys = makeEnv({
      APP_ENV: 'production',
      PAYMENT_MODE: 'live',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
      TURNSTILE_SECRET_KEY: 'turnstile-sec',
      RAZORPAY_KEY_ID: 'rzp_test_prod_attempt',
      RAZORPAY_KEY_SECRET: 'rzp_test_sec_prod',
    });
    const prodCfg = detectGatewayConfig(prodTestKeys);
    expect(prodCfg.onlinePaymentsConfigured).toBe(false);
    expect(prodCfg.livePaymentsEnabled).toBe(false);
    expect(prodCfg.testCheckoutAllowed).toBe(false);
    expect(prodCfg.paymentEnvironment).toBe('misconfigured');
    expect(prodCfg.configErrorCode).toBe('TEST_KEYS_FORBIDDEN_IN_PRODUCTION');
    expect(prodCfg.codEnabled).toBe(true);
  });

  // 8, 9, 10, 11. Production guards (PAYMENT_MODE=test, unset, invalid)
  it('forbids PAYMENT_MODE=test in production, defaults safely to disabled when unset, and rejects invalid PAYMENT_MODE', async () => {
    // APP_ENV=production + PAYMENT_MODE=test
    const prodTestMode = makeEnv({
      APP_ENV: 'production',
      PAYMENT_MODE: 'test',
      RAZORPAY_KEY_ID: 'rzp_test_prod',
      RAZORPAY_KEY_SECRET: 'rzp_test_sec',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
      TURNSTILE_SECRET_KEY: 'turnstile-sec',
    });
    const prodTestCfg = detectGatewayConfig(prodTestMode);
    expect(prodTestCfg.onlinePaymentsConfigured).toBe(false);
    expect(prodTestCfg.livePaymentsEnabled).toBe(false);
    expect(prodTestCfg.testCheckoutAllowed).toBe(false);
    expect(prodTestCfg.paymentEnvironment).toBe('misconfigured');
    expect(prodTestCfg.configErrorCode).toBe('TEST_MODE_FORBIDDEN_IN_PRODUCTION');
    expect(prodTestCfg.codEnabled).toBe(true);

    // APP_ENV=production + PAYMENT_MODE unset -> defaults safely to disabled even if keys exist
    const prodUnset = makeEnv({
      APP_ENV: 'production',
      RAZORPAY_KEY_ID: 'rzp_live_waiting',
      RAZORPAY_KEY_SECRET: 'rzp_live_secret_waiting',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
      TURNSTILE_SECRET_KEY: 'turnstile-sec',
    });
    const prodUnsetPolicy = resolvePaymentModePolicy(prodUnset);
    expect(prodUnsetPolicy.paymentMode).toBe('disabled');
    expect(prodUnsetPolicy.blocksOnlinePayments).toBe(true);
    const prodUnsetCfg = detectGatewayConfig(prodUnset);
    expect(prodUnsetCfg.onlinePaymentsConfigured).toBe(false);
    expect(prodUnsetCfg.livePaymentsEnabled).toBe(false);
    expect(prodUnsetCfg.paymentEnvironment).toBe('disabled');
    expect(prodUnsetCfg.codEnabled).toBe(true);

    // Invalid PAYMENT_MODE value
    const invalidModeEnv = makeEnv({
      APP_ENV: 'development',
      PAYMENT_MODE: 'sandbox_invalid',
      RAZORPAY_KEY_ID: 'rzp_test_abc',
      RAZORPAY_KEY_SECRET: 'rzp_test_sec',
    });
    const invalidCfg = detectGatewayConfig(invalidModeEnv);
    expect(invalidCfg.onlinePaymentsConfigured).toBe(false);
    expect(invalidCfg.paymentEnvironment).toBe('misconfigured');
    expect(invalidCfg.configErrorCode).toBe('INVALID_PAYMENT_MODE');

    const invalidRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.13' },
        body: JSON.stringify({
          items: SAMPLE_ITEMS,
          customer: VALID_CUSTOMER,
          currency: 'INR',
          shippingMethod: 'domestic_standard',
          paymentMethod: 'upi',
          acceptedTerms: true,
        }),
      }),
      invalidModeEnv,
      '/api/payments/create-order',
    );
    expect(invalidRes?.status).toBe(503);
    expect(((await invalidRes?.json()) as { code?: string }).code).toBe('INVALID_PAYMENT_MODE');
  });

  // 12, 13, 14, 15, 16, 17, 18. Full Razorpay test checkout + verification hardening + idempotency
  it('preserves Razorpay test checkout and strictly validates signature, gateway fields, authorized capture, refunded, failed, and duplicate verification', async () => {
    const env = makeEnv({
      APP_ENV: 'development',
      PAYMENT_MODE: 'test',
      RAZORPAY_KEY_ID: 'rzp_test_checkout_ok',
      RAZORPAY_KEY_SECRET: 'rzp_test_secret_ok',
    });

    let createdAmount = 0;
    let orderCounter = 0;
    let mockPaymentResponse: Record<string, unknown> = {};
    let mockCaptureResponse: { status: number; body: Record<string, unknown> } = {
      status: 200,
      body: {},
    };
    const captureRequests: Array<{ amount: number; currency: string }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        orderCounter += 1;
        const sent = JSON.parse(String(init?.body || '{}'));
        createdAmount = Number(sent.amount);
        return new Response(
          JSON.stringify({ id: `order_rzp_sec_${orderCounter}`, amount: createdAmount, currency: sent.currency }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/capture')) {
        const sent = JSON.parse(String(init?.body || '{}'));
        captureRequests.push({ amount: sent.amount, currency: sent.currency });
        return new Response(JSON.stringify(mockCaptureResponse.body), {
          status: mockCaptureResponse.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('https://api.razorpay.com/v1/payments/')) {
        return new Response(JSON.stringify(mockPaymentResponse), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const createSession = async (ip: string) => {
      const res = await handlePaymentRoutes(
        new Request('https://mktraders.in/api/payments/create-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': ip },
          body: JSON.stringify({
            items: SAMPLE_ITEMS,
            customer: VALID_CUSTOMER,
            currency: 'INR',
            shippingMethod: 'domestic_standard',
            paymentMethod: 'upi',
            acceptedTerms: true,
          }),
        }),
        env,
        '/api/payments/create-order',
      );
      expect(res?.status).toBe(200);
      return (await res?.json()) as {
        mode: string;
        paymentEnvironment: string;
        livePaymentsEnabled: boolean;
        testCheckoutAllowed: boolean;
        gatewayOrderId: string;
        razorpayKeyId: string;
        orderNumber: string;
        amountSubunits: number;
      };
    };

    const s1 = await createSession('198.51.100.21');
    expect(s1.mode).toBe('test');
    expect(s1.paymentEnvironment).toBe('test');
    expect(s1.livePaymentsEnabled).toBe(false);
    expect(s1.testCheckoutAllowed).toBe(true);
    expect(s1.razorpayKeyId).toBe('rzp_test_checkout_ok');

    const payId = 'pay_rzp_sec_001';
    const validSig = await hmacSha256Hex(env.RAZORPAY_KEY_SECRET!, `${s1.gatewayOrderId}|${payId}`);

    const verify = (payload: Record<string, unknown>) =>
      handlePaymentRoutes(
        new Request('https://mktraders.in/api/payments/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        env,
        '/api/payments/verify',
      );

    // 13. Invalid signature rejected
    const badSigRes = await verify({
      gatewayOrderId: s1.gatewayOrderId,
      razorpay_order_id: s1.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: '0000deadbeef',
    });
    expect(badSigRes?.status).toBe(400);
    expect(((await badSigRes?.json()) as { code?: string }).code).toBe('INVALID_SIGNATURE');

    // 14a. Missing required fields from Razorpay API must fail closed (never silently skipped!)
    mockPaymentResponse = { id: payId, status: 'captured' }; // missing order_id, amount, currency
    const missingFieldsRes = await verify({
      gatewayOrderId: s1.gatewayOrderId,
      razorpay_order_id: s1.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: validSig,
    });
    expect(missingFieldsRes?.status).toBe(502);
    expect(((await missingFieldsRes?.json()) as { code?: string }).code).toBe('INVALID_GATEWAY_RESPONSE');

    // 14b. Payment ID mismatch rejected
    mockPaymentResponse = {
      id: 'pay_different_999',
      order_id: s1.gatewayOrderId,
      amount: createdAmount,
      currency: 'INR',
      status: 'captured',
    };
    const payIdMismatch = await verify({
      gatewayOrderId: s1.gatewayOrderId,
      razorpay_order_id: s1.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: validSig,
    });
    expect(payIdMismatch?.status).toBe(400);
    expect(((await payIdMismatch?.json()) as { code?: string }).code).toBe('PAYMENT_ID_MISMATCH');

    // 14c. Order ID mismatch rejected
    mockPaymentResponse = {
      id: payId,
      order_id: 'order_other_999',
      amount: createdAmount,
      currency: 'INR',
      status: 'captured',
    };
    const orderMismatch = await verify({
      gatewayOrderId: s1.gatewayOrderId,
      razorpay_order_id: s1.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: validSig,
    });
    expect(orderMismatch?.status).toBe(400);
    expect(((await orderMismatch?.json()) as { code?: string }).code).toBe('ORDER_MISMATCH');

    // 14d. Amount mismatch rejected
    mockPaymentResponse = {
      id: payId,
      order_id: s1.gatewayOrderId,
      amount: createdAmount - 100,
      currency: 'INR',
      status: 'captured',
    };
    const amtMismatch = await verify({
      gatewayOrderId: s1.gatewayOrderId,
      razorpay_order_id: s1.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: validSig,
    });
    expect(amtMismatch?.status).toBe(400);
    expect(((await amtMismatch?.json()) as { code?: string }).code).toBe('AMOUNT_MISMATCH');

    // 14e. Currency mismatch rejected
    mockPaymentResponse = {
      id: payId,
      order_id: s1.gatewayOrderId,
      amount: createdAmount,
      currency: 'USD',
      status: 'captured',
    };
    const currMismatch = await verify({
      gatewayOrderId: s1.gatewayOrderId,
      razorpay_order_id: s1.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: validSig,
    });
    expect(currMismatch?.status).toBe(400);
    expect(((await currMismatch?.json()) as { code?: string }).code).toBe('CURRENCY_MISMATCH');

    // 16. Failed / created payment rejected without marking paid
    for (const badStatus of ['failed', 'created', 'pending']) {
      mockPaymentResponse = {
        id: payId,
        order_id: s1.gatewayOrderId,
        amount: createdAmount,
        currency: 'INR',
        status: badStatus,
      };
      const badStatusRes = await verify({
        gatewayOrderId: s1.gatewayOrderId,
        razorpay_order_id: s1.gatewayOrderId,
        razorpay_payment_id: payId,
        razorpay_signature: validSig,
      });
      expect(badStatusRes?.status).toBe(400);
      expect(((await badStatusRes?.json()) as { code?: string }).code).toBe('RAZORPAY_NOT_CAPTURED');
    }

    // 17. Refunded payment on unconfirmed order must NOT mark order paid
    mockPaymentResponse = {
      id: payId,
      order_id: s1.gatewayOrderId,
      amount: createdAmount,
      currency: 'INR',
      status: 'refunded',
    };
    const refundedRes = await verify({
      gatewayOrderId: s1.gatewayOrderId,
      razorpay_order_id: s1.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: validSig,
    });
    expect(refundedRes?.status).toBe(400);
    expect(((await refundedRes?.json()) as { code?: string }).code).toBe('PAYMENT_ALREADY_REFUNDED');
    const orderAfterRefundCheck = runtimeState.orders.find((o) => o.orderNumber === s1.orderNumber);
    expect(orderAfterRefundCheck?.paymentStatus).toBe('pending');

    // 15a. Authorized payment where capture returns missing status -> MUST NOT default to 'captured'!
    mockPaymentResponse = {
      id: payId,
      order_id: s1.gatewayOrderId,
      amount: createdAmount,
      currency: 'INR',
      status: 'authorized',
    };
    mockCaptureResponse = { status: 200, body: { id: payId, amount: createdAmount, currency: 'INR' } };
    const missingCapStatusRes = await verify({
      gatewayOrderId: s1.gatewayOrderId,
      razorpay_order_id: s1.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: validSig,
    });
    expect(missingCapStatusRes?.status).toBe(409);
    expect(((await missingCapStatusRes?.json()) as { code?: string }).code).toBe('PAYMENT_PENDING_CAPTURE');
    expect(captureRequests[captureRequests.length - 1]).toEqual({ amount: createdAmount, currency: 'INR' });

    // 15b. Authorized payment where capture HTTP fails -> 409, order stays pending
    mockCaptureResponse = { status: 400, body: { error: { description: 'Capture failed' } } };
    const failedCapRes = await verify({
      gatewayOrderId: s1.gatewayOrderId,
      razorpay_order_id: s1.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: validSig,
    });
    expect(failedCapRes?.status).toBe(409);
    expect(runtimeState.orders.find((o) => o.orderNumber === s1.orderNumber)?.paymentStatus).toBe('pending');

    // 15c. Authorized payment where capture returns exact captured status -> succeeds!
    mockCaptureResponse = {
      status: 200,
      body: { id: payId, amount: createdAmount, currency: 'INR', status: 'captured' },
    };
    const capturedRes = await verify({
      gatewayOrderId: s1.gatewayOrderId,
      razorpay_order_id: s1.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: validSig,
    });
    expect(capturedRes?.status).toBe(200);
    const capturedBody = (await capturedRes?.json()) as {
      verified: boolean;
      transactionRef: string;
      order: { paymentStatus: string; orderNumber: string };
    };
    expect(capturedBody.verified).toBe(true);
    expect(capturedBody.transactionRef).toBe(payId);
    expect(capturedBody.order.paymentStatus).toBe('paid');

    // 18. Duplicate verification on already-paid order (re-seeded session to simulate concurrent verify) is idempotent
    runtimeState.pendingPayments.set(s1.gatewayOrderId, {
      orderNumber: s1.orderNumber,
      provider: 'razorpay',
      paymentEnvironment: 'test',
      gatewayOrderId: s1.gatewayOrderId,
      amountSubunits: createdAmount,
      currency: 'INR',
      providerCurrency: 'INR',
      method: 'upi',
      createdAt: Date.now(),
      guestAccessToken: 'tok-dup',
      guestAccessTokenHash: 'hash-dup',
      draftOrder: { orderNumber: s1.orderNumber, totalINR: createdAmount / 100 },
    });
    mockPaymentResponse = {
      id: payId,
      order_id: s1.gatewayOrderId,
      amount: createdAmount,
      currency: 'INR',
      status: 'captured',
    };
    const dupRes = await verify({
      gatewayOrderId: s1.gatewayOrderId,
      razorpay_order_id: s1.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: validSig,
    });
    expect(dupRes?.status).toBe(200);
    const dupBody = (await dupRes?.json()) as { verified: boolean; alreadyVerified?: boolean };
    expect(dupBody.verified).toBe(true);
    expect(dupBody.alreadyVerified).toBe(true);
  });

  // 19. Multi-provider environment detection (Stripe, PayPal, Cashfree) & honest R2 status
  it('validates Stripe, PayPal, Cashfree environment detection and reports honest R2 activation status', () => {
    // Stripe mixed test/live pair rejected
    const mixedStripe = detectStripeCredentials(
      makeEnv({
        STRIPE_PUBLISHABLE_KEY: 'pk_test_123',
        STRIPE_SECRET_KEY: 'sk_live_456',
      }),
    );
    expect(mixedStripe.configured).toBe(false);
    expect(mixedStripe.environment).toBe('invalid');

    const testStripe = detectStripeCredentials(
      makeEnv({
        STRIPE_PUBLISHABLE_KEY: 'pk_test_123',
        STRIPE_SECRET_KEY: 'sk_test_456',
      }),
    );
    expect(testStripe.configured).toBe(true);
    expect(testStripe.environment).toBe('test');

    // PayPal sandbox blocked when PAYMENT_MODE=live
    const paypalSandboxInLive = detectGatewayConfig(
      makeEnv({
        APP_ENV: 'development',
        PAYMENT_MODE: 'live',
        PAYPAL_CLIENT_ID: 'pp-client-id',
        PAYPAL_CLIENT_SECRET: 'pp-client-secret',
        PAYPAL_ENV: 'sandbox',
      }),
    );
    expect(paypalSandboxInLive.providers.paypal.available).toBe(false);
    expect(paypalSandboxInLive.providers.paypal.environment).toBe('test');
    expect(paypalSandboxInLive.livePaymentsEnabled).toBe(false);

    // Cashfree production blocked when PAYMENT_MODE=test
    const cashfreeProdInTest = detectGatewayConfig(
      makeEnv({
        APP_ENV: 'development',
        PAYMENT_MODE: 'test',
        CASHFREE_CLIENT_ID: 'cf-client-id',
        CASHFREE_CLIENT_SECRET: 'cf-client-secret',
        CASHFREE_ENV: 'production',
      }),
    );
    expect(cashfreeProdInTest.providers.cashfree.available).toBe(false);
    expect(cashfreeProdInTest.providers.cashfree.environment).toBe('live');
    expect(cashfreeProdInTest.configErrorCode).toBe('LIVE_KEYS_FORBIDDEN_IN_TEST_MODE');

    // PayPal & Cashfree credential detectors
    expect(
      detectPayPalCredentials(
        makeEnv({ PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_ENV: 'live' }),
      ).environment,
    ).toBe('live');
    expect(
      detectCashfreeCredentials(
        makeEnv({
          CASHFREE_CLIENT_ID: 'id',
          CASHFREE_CLIENT_SECRET: 'sec',
          CASHFREE_ENV: 'sandbox',
        }),
      ).environment,
    ).toBe('test');

    // Honest R2 status: local binding without R2_PUBLIC_BASE_URL must NOT report r2Activated=true
    const envWithLocalR2 = makeEnv({
      MEDIA_BUCKET: {} as Env['MEDIA_BUCKET'],
    });
    const report = validateWorkerEnv(envWithLocalR2);
    expect(report.configured.r2Binding).toBe(true);
    expect(report.configured.r2PublicBaseUrl).toBe(false);
    expect(report.configured.r2Activated).toBe(false);

    const checklist = buildPaymentSetupChecklist(envWithLocalR2);
    expect(checklist.checks.r2BindingConfigured).toBe(true);
    expect(checklist.checks.r2Activated).toBe(false);
  });
});

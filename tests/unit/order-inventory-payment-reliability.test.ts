import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS, seedTestProducts } from '../fixtures/isolatedProducts';
import { hmacSha256Hex, sha256Hex } from '../../worker/lib/crypto';
import { resetDevRateLimitBuckets } from '../../worker/lib/rateLimit';
import {
  beginWebhookProcessing,
  failWebhookProcessing,
  listFinancialReconciliationRecords,
  listPaymentsForOrder,
  resetRuntimeState,
  runtimeState,
} from '../../worker/lib/state';
import { handleOrderRoutes } from '../../worker/modules/orders';
import {
  commitStockReservationForPayment,
  handlePaymentRoutes,
  reconcilePendingPayments,
} from '../../worker/modules/payments';
import type { Env } from '../../worker/types';

function makeTestEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    APP_URL: 'https://mktraders.in',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    ENABLE_COD: 'true',
    PAYMENT_MODE: 'test',
    PAYMENT_PROVIDER: 'auto',
    REQUIRE_ADMIN_MFA: 'false',
    RAZORPAY_KEY_ID: 'rzp_test_reliability_123',
    RAZORPAY_KEY_SECRET: 'rzp_test_secret_reliability_456',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_test_wh_secret_789',
    ...overrides,
  } as Env;
}

const VALID_CUSTOMER = {
  fullName: 'Rohan Verma',
  email: 'rohan@example.in',
  phone: '+91 98765 43210',
  houseBuilding: '42 Civil Lines',
  streetArea: 'Station Road',
  city: 'Rampur',
  state: 'Uttar Pradesh',
  postalCode: '244901',
  countryCode: 'IN',
  countryName: 'India',
};

const TEST_PRODUCT = PRODUCTS[0];
const TEST_VARIANT = TEST_PRODUCT.variants[0];

function makeItem(quantity = 1) {
  return {
    productId: TEST_PRODUCT.id,
    variantId: TEST_VARIANT.id,
    quantity,
  };
}

function seedProductStock(quantity: number) {
  runtimeState.stockLedger.set(TEST_PRODUCT.id, {
    available: quantity,
    reserved: 0,
    sold: 0,
    received: quantity,
    damaged: 0,
    returned: 0,
  });
  runtimeState.inventoryOverrides.set(TEST_PRODUCT.id, {
    productId: TEST_PRODUCT.id,
    stockQuantity: quantity,
    availability: quantity > 0 ? 'in_stock' : 'out_of_stock',
    updatedAt: new Date().toISOString(),
  });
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

async function sendSignedRazorpayWebhook(
  env: Env,
  bodyObj: Record<string, unknown>,
  eventId: string,
  overrideSignature?: string,
) {
  const rawBody = JSON.stringify(bodyObj);
  const sig =
    overrideSignature ?? (await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET!, rawBody));
  const req = new Request('https://mktraders.in/api/payments/webhook/razorpay', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-razorpay-signature': sig,
      'x-razorpay-event-id': eventId,
    },
    body: rawBody,
  });
  return handlePaymentRoutes(req, env, '/api/payments/webhook/razorpay');
}

function createOrderRequest(
  idempotencyKey: string,
  items = [makeItem(1)],
  paymentMethod = 'cod',
  extra: Record<string, unknown> = {},
) {
  return new Request('https://mktraders.in/api/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({
      items,
      customer: VALID_CUSTOMER,
      currency: 'INR',
      shippingMethod: 'domestic_standard',
      paymentMethod,
      acceptedTerms: true,
      ...extra,
    }),
  });
}

function createPaymentOrderRequest(
  idempotencyKey: string,
  items = [makeItem(1)],
  extra: Record<string, unknown> = {},
) {
  return new Request('https://mktraders.in/api/payments/create-order', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({
      items,
      customer: VALID_CUSTOMER,
      currency: 'INR',
      shippingMethod: 'domestic_standard',
      paymentMethod: 'upi',
      paymentLabel: 'UPI',
      acceptedTerms: true,
      ...extra,
    }),
  });
}

describe('MK Traders — Order, Inventory & Payment Reliability (20 Production Scenarios)', () => {
  beforeEach(() => {
    resetRuntimeState();
    seedTestProducts();
    resetDevRateLimitBuckets();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Scenario 1: Two customers simultaneously buy the final 1 unit of a product -> only one succeeds
  it('1. prevents overselling when two customers simultaneously buy the last 1 unit (COD and Razorpay)', async () => {
    const env = makeTestEnv();

    // 1a. Concurrent COD checkouts for final 1 unit
    seedProductStock(1);
    const [codA, codB] = await Promise.all([
      handleOrderRoutes(createOrderRequest('idem-cod-race-a'), env, '/api/orders'),
      handleOrderRoutes(createOrderRequest('idem-cod-race-b'), env, '/api/orders'),
    ]);
    const codStatuses = [codA?.status, codB?.status].sort();
    expect(codStatuses).toEqual([201, 409]);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(0);

    // 1b. Concurrent Razorpay checkouts for final 1 unit
    resetRuntimeState();
    seedTestProducts();
    seedProductStock(1);
    let rzpCreateCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        rzpCreateCalls += 1;
        return new Response(JSON.stringify({ id: `order_rzp_race_${rzpCreateCalls}` }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const [rzpA, rzpB] = await Promise.all([
      handlePaymentRoutes(createPaymentOrderRequest('idem-rzp-race-a'), env, '/api/payments/create-order'),
      handlePaymentRoutes(createPaymentOrderRequest('idem-rzp-race-b'), env, '/api/payments/create-order'),
    ]);
    const rzpStatuses = [rzpA?.status, rzpB?.status].sort();
    expect(rzpStatuses).toEqual([200, 409]);
    // Stock was reserved BEFORE calling Razorpay -> only 1 Razorpay order created!
    expect(rzpCreateCalls).toBe(1);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.reserved).toBe(1);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(1);
  });

  // Scenario 2: 20 simultaneous identical checkout requests with the same idempotency key
  it('2. collapses 20 simultaneous identical checkout requests into 1 order and 1 Razorpay order', async () => {
    const env = makeTestEnv();
    seedProductStock(50);

    let rzpCreateCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        rzpCreateCalls += 1;
        return new Response(JSON.stringify({ id: `order_rzp_burst_${rzpCreateCalls}` }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    // 20 simultaneous /api/payments/create-order calls with identical Idempotency-Key
    // (10 pass per-identifier rate limit & collapse into 1 order; remaining 10 hit 429 rate limit — never creating duplicates)
    const rzpResponses = await Promise.all(
      Array.from({ length: 20 }, () =>
        handlePaymentRoutes(
          createPaymentOrderRequest('idem-burst-20-rzp'),
          env,
          '/api/payments/create-order',
        ),
      ),
    );
    const rzpOkResponses = rzpResponses.filter((r) => r?.status === 200);
    expect(rzpResponses.every((r) => r?.status === 200 || r?.status === 429)).toBe(true);
    expect(rzpOkResponses.length).toBeGreaterThanOrEqual(10);
    const rzpBodies = await Promise.all(
      rzpOkResponses.map((r) => r!.json() as Promise<Record<string, unknown>>),
    );
    expect(rzpCreateCalls).toBe(1);
    const uniqueRzpOrders = new Set(rzpBodies.map((b) => b.gatewayOrderId));
    const uniqueOrderNumbers = new Set(rzpBodies.map((b) => b.orderNumber));
    expect(uniqueRzpOrders.size).toBe(1);
    expect(uniqueOrderNumbers.size).toBe(1);
    expect(runtimeState.orders.length).toBe(1);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.reserved).toBe(1);

    // 20 simultaneous /api/orders (COD) calls with identical Idempotency-Key
    resetDevRateLimitBuckets();
    const codResponses = await Promise.all(
      Array.from({ length: 20 }, () =>
        handleOrderRoutes(createOrderRequest('idem-burst-20-cod'), env, '/api/orders'),
      ),
    );
    const codOkResponses = codResponses.filter((r) => r?.status === 200 || r?.status === 201);
    expect(codResponses.every((r) => r?.status === 200 || r?.status === 201 || r?.status === 429)).toBe(true);
    expect(codOkResponses.length).toBeGreaterThanOrEqual(1);
    const codBodies = await Promise.all(
      codOkResponses.map((r) => r!.json() as Promise<Record<string, unknown>>),
    );
    expect(new Set(codBodies.map((b) => b.orderNumber)).size).toBe(1);
    expect(runtimeState.orders.length).toBe(2);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(49);
  });

  // Scenario 3: Repeated checkout requests cannot create duplicate orders
  it('3. returns idempotent replay on repeated sequential checkout requests without creating duplicate orders', async () => {
    const env = makeTestEnv();
    seedProductStock(10);

    let rzpCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        rzpCalls += 1;
        return new Response(JSON.stringify({ id: `order_rzp_seq_${rzpCalls}` }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const first = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-seq-replay'),
      env,
      '/api/payments/create-order',
    );
    const second = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-seq-replay'),
      env,
      '/api/payments/create-order',
    );
    expect(first?.status).toBe(200);
    expect(second?.status).toBe(200);
    const body1 = (await first!.json()) as Record<string, unknown>;
    const body2 = (await second!.json()) as Record<string, unknown>;
    expect(body2.orderNumber).toBe(body1.orderNumber);
    expect(body2.gatewayOrderId).toBe(body1.gatewayOrderId);
    expect(body2.idempotentReplay).toBe(true);
    expect(rzpCalls).toBe(1);
    expect(runtimeState.orders.length).toBe(1);
  });

  // Scenario 4: Reusing an idempotency key with different cart contents is rejected
  it('4. rejects reusing an idempotency key with modified cart contents (409 IDEMPOTENCY_CONFLICT)', async () => {
    const env = makeTestEnv();
    seedProductStock(10);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_conflict_1' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const firstRzp = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-conflict-key', [makeItem(1)]),
      env,
      '/api/payments/create-order',
    );
    expect(firstRzp?.status).toBe(200);

    const conflictRzp = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-conflict-key', [makeItem(2)]),
      env,
      '/api/payments/create-order',
    );
    expect(conflictRzp?.status).toBe(409);
    const conflictRzpBody = (await conflictRzp!.json()) as { code?: string };
    expect(conflictRzpBody.code).toBe('IDEMPOTENCY_CONFLICT');

    // Same for COD /api/orders
    const firstCod = await handleOrderRoutes(
      createOrderRequest('idem-cod-conflict-key', [makeItem(1)]),
      env,
      '/api/orders',
    );
    expect(firstCod?.status).toBe(201);

    const conflictCod = await handleOrderRoutes(
      createOrderRequest('idem-cod-conflict-key', [makeItem(2)]),
      env,
      '/api/orders',
    );
    expect(conflictCod?.status).toBe(409);
    const conflictCodBody = (await conflictCod!.json()) as { code?: string };
    expect(conflictCodBody.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  // Scenario 5: Repeated payment verification cannot confirm an order twice or deduct inventory twice
  it('5. makes repeated payment verification idempotent and deducts inventory exactly once', async () => {
    const env = makeTestEnv();
    seedProductStock(5);

    let createdAmountSubunits = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_verify_once' }), { status: 200 });
      }
      if (url === 'https://api.razorpay.com/v1/payments/pay_rzp_verify_once') {
        return new Response(
          JSON.stringify({
            id: 'pay_rzp_verify_once',
            order_id: 'order_rzp_verify_once',
            status: 'captured',
            amount: createdAmountSubunits,
            currency: 'INR',
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createRes = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-verify-once', [makeItem(2)]),
      env,
      '/api/payments/create-order',
    );
    expect(createRes?.status).toBe(200);
    const created = (await createRes!.json()) as { amountSubunits: number; gatewayOrderId: string };
    createdAmountSubunits = created.amountSubunits;

    const sig = await hmacSha256Hex(
      env.RAZORPAY_KEY_SECRET!,
      'order_rzp_verify_once|pay_rzp_verify_once',
    );
    const verifyPayload = {
      gatewayOrderId: 'order_rzp_verify_once',
      razorpay_order_id: 'order_rzp_verify_once',
      razorpay_payment_id: 'pay_rzp_verify_once',
      razorpay_signature: sig,
    };

    const v1 = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(verifyPayload),
      }),
      env,
      '/api/payments/verify',
    );
    const v2 = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(verifyPayload),
      }),
      env,
      '/api/payments/verify',
    );

    expect(v1?.status).toBe(200);
    expect(v2?.status).toBe(200);
    const v2Body = (await v2!.json()) as { verified?: boolean; alreadyVerified?: boolean };
    expect(v2Body.verified).toBe(true);
    expect(v2Body.alreadyVerified).toBe(true);

    // Stock deducted ONCE (5 -> 3), never twice!
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(3);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.reserved).toBe(0);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.sold).toBe(2);
  });

  // Scenario 6: Duplicate Razorpay webhook delivery does not duplicate payment or inventory effects
  it('6. deduplicates duplicate Razorpay webhook deliveries without double inventory deduction', async () => {
    const env = makeTestEnv();
    seedProductStock(4);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_wh_dup' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createRes = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-wh-dup', [makeItem(1)]),
      env,
      '/api/payments/create-order',
    );
    const created = (await createRes!.json()) as { orderNumber: string; amountSubunits: number };

    const whBody = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_rzp_wh_dup_1',
            order_id: 'order_rzp_wh_dup',
            amount: created.amountSubunits,
            currency: 'INR',
            status: 'captured',
            notes: { order_number: created.orderNumber },
          },
        },
      },
    };

    const w1 = await sendSignedRazorpayWebhook(env, whBody, 'evt_dup_1');
    const w2 = await sendSignedRazorpayWebhook(env, whBody, 'evt_dup_1');
    expect(w1?.status).toBe(200);
    expect(w2?.status).toBe(200);
    const w2Data = (await w2!.json()) as { duplicate?: boolean };
    expect(w2Data.duplicate).toBe(true);

    // Inventory deducted exactly once (4 -> 3)
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(3);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.sold).toBe(1);
  });

  // Scenario 7: Webhook processing failure can be retried successfully
  it('7. allows a failed webhook event to be retried and succeed cleanly', async () => {
    const env = makeTestEnv();
    seedProductStock(4);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_wh_retry' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createRes = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-wh-retry', [makeItem(1)]),
      env,
      '/api/payments/create-order',
    );
    const created = (await createRes!.json()) as { orderNumber: string; amountSubunits: number };

    // Simulate a previous attempt that claimed and failed during transient processing error
    const firstClaim = await beginWebhookProcessing(env, 'razorpay', 'evt_retry_ok_1', 'payment.captured');
    expect(firstClaim.outcome).toBe('claimed');
    await failWebhookProcessing(env, 'razorpay', 'evt_retry_ok_1', 'Simulated transient DB timeout');

    // Now Razorpay retries the exact same event ID -> must be reclaimed and processed!
    const retryRes = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_rzp_wh_retry_1',
              order_id: 'order_rzp_wh_retry',
              amount: created.amountSubunits,
              currency: 'INR',
              status: 'captured',
              notes: { order_number: created.orderNumber },
            },
          },
        },
      },
      'evt_retry_ok_1',
    );

    expect(retryRes?.status).toBe(200);
    const updatedOrder = runtimeState.orders.find((o) => o.orderNumber === created.orderNumber);
    expect(updatedOrder?.paymentStatus).toBe('paid');
    expect(updatedOrder?.fulfillmentStatus).toBe('confirmed');
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(3);
  });

  // Scenario 8: Payment succeeds while browser loses network connection -> recovered via recover-status & lookup
  it('8. recovers a captured payment when customer browser disconnects before /verify', async () => {
    const env = makeTestEnv();
    seedProductStock(3);

    let amountSubunits = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_browser_drop' }), { status: 200 });
      }
      if (url === 'https://api.razorpay.com/v1/orders/order_rzp_browser_drop/payments') {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'pay_rzp_browser_drop_1',
                status: 'captured',
                amount: amountSubunits,
                currency: 'INR',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createRes = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-browser-drop', [makeItem(1)]),
      env,
      '/api/payments/create-order',
    );
    expect(createRes?.status).toBe(200);
    const created = (await createRes!.json()) as {
      orderNumber: string;
      gatewayOrderId: string;
      guestAccessToken: string;
      amountSubunits: number;
    };
    amountSubunits = created.amountSubunits;
    expect(created.guestAccessToken).toBeTruthy();

    // Browser dropped before calling /api/payments/verify!
    // Later, customer reloads or clicks "Check Payment Status" -> POST /api/payments/recover-status
    const recoverRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/recover-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderNumber: created.orderNumber,
          gatewayOrderId: created.gatewayOrderId,
          accessToken: created.guestAccessToken,
        }),
      }),
      env,
      '/api/payments/recover-status',
    );

    expect(recoverRes?.status).toBe(200);
    const recBody = (await recoverRes!.json()) as {
      ok: boolean;
      reconciled: boolean;
      paymentStatus: string;
      fulfillmentStatus: string;
    };
    expect(recBody.ok).toBe(true);
    expect(recBody.reconciled).toBe(true);
    expect(recBody.paymentStatus).toBe('paid');
    expect(recBody.fulfillmentStatus).toBe('confirmed');
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(2);

    // Also verify POST /api/orders/lookup returns confirmed state
    const lookupRes = await handleOrderRoutes(
      new Request('https://mktraders.in/api/orders/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderNumber: created.orderNumber,
          accessToken: created.guestAccessToken,
        }),
      }),
      env,
      '/api/orders/lookup',
    );
    expect(lookupRes?.status).toBe(200);
    const lookupBody = (await lookupRes!.json()) as { paymentStatus: string; fulfillmentStatus: string };
    expect(lookupBody.paymentStatus).toBe('paid');
    expect(lookupBody.fulfillmentStatus).toBe('confirmed');
  });

  // Scenario 9: Payment succeeds while website is unavailable -> recovered by reconciliation AND delayed webhook
  it('9. recovers a payment captured during website downtime via cron reconciliation', async () => {
    const env = makeTestEnv();
    seedProductStock(5);

    let amountSubunits = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_downtime' }), { status: 200 });
      }
      if (url === 'https://api.razorpay.com/v1/orders/order_rzp_downtime/payments') {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'pay_rzp_downtime_1',
                status: 'captured',
                amount: amountSubunits,
                currency: 'INR',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createRes = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-downtime', [makeItem(1)]),
      env,
      '/api/payments/create-order',
    );
    const created = (await createRes!.json()) as { orderNumber: string; amountSubunits: number };
    amountSubunits = created.amountSubunits;

    // Age the pending order to 20 minutes ago (website came back online after downtime)
    const pendingOrder = runtimeState.orders.find((o) => o.orderNumber === created.orderNumber)!;
    pendingOrder.createdAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();

    const recon = await reconcilePendingPayments(env);
    expect(recon.confirmedPaidCount).toBe(1);
    const recoveredOrder = runtimeState.orders.find((o) => o.orderNumber === created.orderNumber)!;
    expect(recoveredOrder.paymentStatus).toBe('paid');
    expect(recoveredOrder.gatewayPaymentId).toBe('pay_rzp_downtime_1');
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(4);
  });

  // Scenario 10: Customer attempts to pay twice for the same order -> reuses same Razorpay order
  it('10. prevents duplicate Razorpay orders when customer attempts to pay twice for the same checkout', async () => {
    const env = makeTestEnv();
    seedProductStock(10);

    let rzpCreateCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        rzpCreateCalls += 1;
        return new Response(JSON.stringify({ id: `order_rzp_single_${rzpCreateCalls}` }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const attempt1 = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-double-pay-attempt', [makeItem(1)]),
      env,
      '/api/payments/create-order',
    );
    const attempt2 = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-double-pay-attempt', [makeItem(1)]),
      env,
      '/api/payments/create-order',
    );

    const data1 = (await attempt1!.json()) as { orderNumber: string; gatewayOrderId: string };
    const data2 = (await attempt2!.json()) as {
      orderNumber: string;
      gatewayOrderId: string;
      idempotentReplay?: boolean;
    };
    expect(rzpCreateCalls).toBe(1);
    expect(data2.orderNumber).toBe(data1.orderNumber);
    expect(data2.gatewayOrderId).toBe(data1.gatewayOrderId);
    expect(data2.idempotentReplay).toBe(true);
  });

  // Scenario 11: Two distinct payments captured for the same order -> detected, recorded, refunded/reconciled, fulfilled once
  it('11. detects two distinct captured payments for the same order, refunds the extra payment, and fulfills once', async () => {
    const env = makeTestEnv();
    seedProductStock(5);

    let amountSubunits = 0;
    let refundApiCalledWithPaymentId = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_two_pays' }), { status: 200 });
      }
      if (url.startsWith('https://api.razorpay.com/v1/payments/pay_dup_second/refund') && init?.method === 'POST') {
        refundApiCalledWithPaymentId = 'pay_dup_second';
        return new Response(
          JSON.stringify({ id: 'rfnd_auto_dup_001', status: 'processed', amount: amountSubunits }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createRes = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-two-pays', [makeItem(2)]),
      env,
      '/api/payments/create-order',
    );
    const created = (await createRes!.json()) as { orderNumber: string; amountSubunits: number };
    amountSubunits = created.amountSubunits;

    // First captured payment arrives via webhook
    const w1 = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_primary_first',
              order_id: 'order_rzp_two_pays',
              amount: amountSubunits,
              currency: 'INR',
              status: 'captured',
              notes: { order_number: created.orderNumber },
            },
          },
        },
      },
      'evt_two_pays_1',
    );
    expect(w1?.status).toBe(200);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(3);

    // Second DISTINCT captured payment arrives for the EXACT same order!
    const w2 = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_dup_second',
              order_id: 'order_rzp_two_pays',
              amount: amountSubunits,
              currency: 'INR',
              status: 'captured',
              notes: { order_number: created.orderNumber },
            },
          },
        },
      },
      'evt_two_pays_2',
    );
    expect(w2?.status).toBe(200);
    const w2Body = (await w2!.json()) as {
      duplicatePaymentDetected?: boolean;
      duplicatePaymentRefund?: {
        primaryGatewayPaymentId: string;
        duplicateGatewayPaymentId: string;
        refundStatus: string;
        gatewayRefundId: string;
      };
    };

    expect(w2Body.duplicatePaymentDetected).toBe(true);
    expect(w2Body.duplicatePaymentRefund?.primaryGatewayPaymentId).toBe('pay_primary_first');
    expect(w2Body.duplicatePaymentRefund?.duplicateGatewayPaymentId).toBe('pay_dup_second');
    expect(w2Body.duplicatePaymentRefund?.refundStatus).toBe('processed');
    expect(w2Body.duplicatePaymentRefund?.gatewayRefundId).toBe('rfnd_auto_dup_001');
    expect(refundApiCalledWithPaymentId).toBe('pay_dup_second');

    // Primary order payment ID untouched & stock NOT deducted a second time (still 3 available, 2 sold)
    const order = runtimeState.orders.find((o) => o.orderNumber === created.orderNumber)!;
    expect(order.gatewayPaymentId).toBe('pay_primary_first');
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(3);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.sold).toBe(2);

    // Both payment IDs persisted in payments ledger + reconciliation record created
    const payments = await listPaymentsForOrder(env, created.orderNumber);
    const paymentIds = payments.map((p) => p.gatewayPaymentId);
    expect(paymentIds).toContain('pay_primary_first');
    expect(paymentIds).toContain('pay_dup_second');
    const recs = await listFinancialReconciliationRecords(env, {
      orderNumber: created.orderNumber,
      status: 'all',
    });
    expect(recs.items.some((r) => r.recordType === 'duplicate_captured_payment')).toBe(true);
  });

  // Scenario 12: Failed payment does not confirm an order
  it('12. does not confirm an order when payment fails (verify and webhook)', async () => {
    const env = makeTestEnv();
    seedProductStock(5);

    let amountSubunits = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_failed_1' }), { status: 200 });
      }
      if (url === 'https://api.razorpay.com/v1/payments/pay_rzp_failed_1') {
        return new Response(
          JSON.stringify({
            id: 'pay_rzp_failed_1',
            order_id: 'order_rzp_failed_1',
            status: 'failed',
            amount: amountSubunits,
            currency: 'INR',
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createRes = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-failed-pay', [makeItem(1)]),
      env,
      '/api/payments/create-order',
    );
    const created = (await createRes!.json()) as { orderNumber: string; amountSubunits: number };
    amountSubunits = created.amountSubunits;

    const sig = await hmacSha256Hex(env.RAZORPAY_KEY_SECRET!, 'order_rzp_failed_1|pay_rzp_failed_1');
    const verifyRes = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gatewayOrderId: 'order_rzp_failed_1',
          razorpay_order_id: 'order_rzp_failed_1',
          razorpay_payment_id: 'pay_rzp_failed_1',
          razorpay_signature: sig,
        }),
      }),
      env,
      '/api/payments/verify',
    );
    expect(verifyRes?.status).toBe(400);

    const whFailed = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: 'pay_rzp_failed_1',
              order_id: 'order_rzp_failed_1',
              amount: amountSubunits,
              currency: 'INR',
              status: 'failed',
              error_code: 'BAD_REQUEST_ERROR',
              error_description: 'Payment declined by bank',
              notes: { order_number: created.orderNumber },
            },
          },
        },
      },
      'evt_failed_1',
    );
    expect(whFailed?.status).toBe(200);
    const order = runtimeState.orders.find((o) => o.orderNumber === created.orderNumber)!;
    expect(order.paymentStatus).toBe('failed');
    expect(order.fulfillmentStatus).not.toBe('confirmed');
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.reserved).toBe(0);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(5);
  });

  // Scenario 13: Expired unpaid reservation is released safely ONLY after reconciliation confirms unpaid
  it('13. releases expired unpaid reservation safely only after Razorpay reconciliation confirms unpaid', async () => {
    const env = makeTestEnv();
    seedProductStock(1);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_exp_unpaid' }), { status: 200 });
      }
      if (url === 'https://api.razorpay.com/v1/orders/order_rzp_exp_unpaid/payments') {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createRes = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-exp-unpaid', [makeItem(1)]),
      env,
      '/api/payments/create-order',
    );
    const created = (await createRes!.json()) as { orderNumber: string };

    // Expire reservation timer AND age order > 60 min
    const rsv = runtimeState.stockReservations.get('order_rzp_exp_unpaid')!;
    rsv.expiresAt = Date.now() - 10_000;
    const order = runtimeState.orders.find((o) => o.orderNumber === created.orderNumber)!;
    order.createdAt = new Date(Date.now() - 75 * 60 * 1000).toISOString();

    // BEFORE reconciliation runs, another buyer attempting checkout MUST NOT steal this un-reconciled reservation!
    const stealAttempt = await handleOrderRoutes(
      createOrderRequest('idem-steal-before-recon', [makeItem(1)]),
      env,
      '/api/orders',
    );
    expect(stealAttempt?.status).toBe(409);

    // Now run reconciliation -> confirms 0 captured/authorized payments at Razorpay -> abandons & releases stock!
    const recon = await reconcilePendingPayments(env);
    expect(recon.markedAbandonedCount).toBe(1);
    const updatedOrder = runtimeState.orders.find((o) => o.orderNumber === created.orderNumber)!;
    expect(updatedOrder.paymentStatus).toBe('abandoned');
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.reserved).toBe(0);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(1);

    // Now another buyer can safely buy the released unit!
    const nextBuyer = await handleOrderRoutes(
      createOrderRequest('idem-buy-after-safe-release', [makeItem(1)]),
      env,
      '/api/orders',
    );
    expect(nextBuyer?.status).toBe(201);
  });

  // Scenario 14: Captured payment is NEVER lost because a reservation timer expired
  it('14. never loses a captured payment when its stock reservation timer expires before reconciliation', async () => {
    const env = makeTestEnv();
    seedProductStock(1);

    let amountSubunits = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_exp_paid' }), { status: 200 });
      }
      if (url === 'https://api.razorpay.com/v1/orders/order_rzp_exp_paid/payments') {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'pay_rzp_exp_paid_1',
                status: 'captured',
                amount: amountSubunits,
                currency: 'INR',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createRes = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-exp-paid', [makeItem(1)]),
      env,
      '/api/payments/create-order',
    );
    const created = (await createRes!.json()) as { orderNumber: string; amountSubunits: number };
    amountSubunits = created.amountSubunits;

    // Reservation timer expires (e.g. 35 minutes passed) AND order is aged 70 min,
    // while payment WAS captured at Razorpay!
    const rsv = runtimeState.stockReservations.get('order_rzp_exp_paid')!;
    rsv.expiresAt = Date.now() - 60_000;
    const order = runtimeState.orders.find((o) => o.orderNumber === created.orderNumber)!;
    order.createdAt = new Date(Date.now() - 70 * 60 * 1000).toISOString();

    // Reconciliation checks Razorpay FIRST -> confirms payment & commits stock!
    const recon = await reconcilePendingPayments(env);
    expect(recon.confirmedPaidCount).toBe(1);
    expect(recon.markedAbandonedCount).toBe(0);
    const updatedOrder = runtimeState.orders.find((o) => o.orderNumber === created.orderNumber)!;
    expect(updatedOrder.paymentStatus).toBe('paid');
    expect(updatedOrder.fulfillmentStatus).toBe('confirmed');
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(0);
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.sold).toBe(1);

    // Also test late capture commit safety if a reservation was already expired and stock is 0:
    // inventory clamps at 0 (never negative) and opens late_capture_oversell_review
    runtimeState.stockReservations.set('order_late_cap_test', {
      gatewayOrderId: 'order_late_cap_test',
      orderNumber: 'MKT-LATE-CAP-1',
      items: [{ productId: TEST_PRODUCT.id, variantId: TEST_VARIANT.id, quantity: 1 }],
      status: 'expired',
      expiresAt: Date.now() - 10_000,
    });
    await commitStockReservationForPayment(env, 'order_late_cap_test');
    expect(runtimeState.stockLedger.get(TEST_PRODUCT.id)?.available).toBe(0);
    const lateRecs = await listFinancialReconciliationRecords(env, { orderNumber: 'MKT-LATE-CAP-1' });
    expect(lateRecs.items.some((r) => r.recordType === 'late_capture_oversell_review')).toBe(true);
  });

  // Scenario 15: Duplicate refund requests with same idempotency key do not create duplicate refunds
  it('15. deduplicates duplicate refund requests with the same idempotency key', async () => {
    const env = makeTestEnv({
      SUPABASE_URL: 'https://supa-rel-15.supabase.co',
      SUPABASE_ANON_KEY: 'anon-rel-15',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-rel-15',
    });
    const adminToken = makeFakeJwt('00000000-0000-0000-0000-000000000001', 'admin@mktraders.in');

    const orderStore: Record<string, unknown> = {
      orderNumber: 'MKT-REFUND-IDEM-1',
      createdAt: new Date().toISOString(),
      paymentMethod: 'upi',
      paymentProvider: 'razorpay',
      paymentStatus: 'paid',
      fulfillmentStatus: 'delivered',
      gatewayOrderId: 'order_rzp_ref_idem_1',
      gatewayPaymentId: 'pay_rzp_ref_idem_1',
      totalINR: 1000,
      currency: 'INR',
      paymentCurrency: 'INR',
      providerCurrency: 'INR',
      providerAmountSubunits: 100000,
      refundedINR: 0,
      refundedSubunits: 0,
      customer: VALID_CUSTOMER,
      items: [makeItem(1)],
    };

    const refundRows: Array<Record<string, unknown>> = [];
    const seenRefundKeys = new Map<string, Record<string, unknown>>();
    let rzpRefundCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '00000000-0000-0000-0000-000000000001', email: 'admin@mktraders.in' }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'super_admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/check_rate_limit')) {
        return new Response(JSON.stringify([{ allowed: true, retry_after_seconds: 0, locked: false, current_count: 1 }]), {
          status: 200,
        });
      }
      if (url.includes('/rest/v1/orders')) {
        return new Response(
          JSON.stringify([
            {
              id: 'uuid-ref-idem-1',
              order_number: orderStore.orderNumber,
              payment_method: 'upi',
              payment_provider: 'razorpay',
              payment_status: orderStore.paymentStatus,
              fulfillment_status: orderStore.fulfillmentStatus,
              gateway_order_id: orderStore.gatewayOrderId,
              gateway_payment_id: orderStore.gatewayPaymentId,
              total_inr: 1000,
              refunded_inr: orderStore.refundedINR,
              currency: 'INR',
              provider_currency: 'INR',
              provider_amount_subunits: 100000,
              payload: orderStore,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/order_refunds')) {
        return new Response(JSON.stringify(refundRows), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        const payload = JSON.parse(String(init?.body || '{}')) as { p_idempotency_key: string; p_amount_subunits: number };
        const existing = seenRefundKeys.get(payload.p_idempotency_key);
        if (existing) {
          return new Response(
            JSON.stringify([
              {
                ok: true,
                code: 'IDEMPOTENT_REPLAY',
                refund_id: existing.id,
                was_duplicate: true,
                status: existing.status,
                gateway_refund_id: existing.gateway_refund_id,
              },
            ]),
            { status: 200 },
          );
        }
        const row = {
          id: '00000000-0000-0000-0000-000000000901',
          order_number: 'MKT-REFUND-IDEM-1',
          provider: 'razorpay',
          gateway_refund_id: null as string | null,
          amount_inr: 500,
          refund_currency: 'INR',
          refund_amount_subunits: payload.p_amount_subunits,
          status: 'pending',
          idempotency_key: payload.p_idempotency_key,
          created_at: new Date().toISOString(),
        };
        seenRefundKeys.set(payload.p_idempotency_key, row);
        refundRows.push(row);
        return new Response(
          JSON.stringify([
            {
              ok: true,
              code: 'RESERVED',
              refund_id: row.id,
              was_duplicate: false,
              status: 'pending',
            },
          ]),
          { status: 200 },
        );
      }
      if (url === 'https://api.razorpay.com/v1/payments/pay_rzp_ref_idem_1/refund') {
        rzpRefundCalls += 1;
        return new Response(
          JSON.stringify({
            id: `rfnd_idem_${rzpRefundCalls}`,
            status: 'processed',
            payment_id: 'pay_rzp_ref_idem_1',
            amount: 50000,
            currency: 'INR',
          }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/finalize_order_refund_atomic')) {
        const payload = JSON.parse(String(init?.body || '{}')) as { p_gateway_refund_id?: string; p_status?: string };
        const row = refundRows[0];
        if (row) {
          row.status = payload.p_status || 'processed';
          row.gateway_refund_id = payload.p_gateway_refund_id || 'rfnd_idem_1';
        }
        orderStore.refundedINR = 500;
        orderStore.paymentStatus = 'partially_refunded';
        return new Response(
          JSON.stringify([
            {
              ok: true,
              code: 'FINALIZED',
              status: 'processed',
              cumulative_refunded_subunits: 50000,
              cumulative_refunded_inr: 500,
              order_payment_status: 'partially_refunded',
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const makeRefundReq = () =>
      new Request('https://mktraders.in/api/admin/orders/MKT-REFUND-IDEM-1/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
          'Idempotency-Key': 'ref-idem-key-500',
        },
        body: JSON.stringify({ amountINR: 500, reason: 'Partial quality credit' }),
      });

    const [r1, r2] = await Promise.all([
      handleOrderRoutes(makeRefundReq(), env, '/api/admin/orders/MKT-REFUND-IDEM-1/refund'),
      handleOrderRoutes(makeRefundReq(), env, '/api/admin/orders/MKT-REFUND-IDEM-1/refund'),
    ]);

    expect([r1?.status, r2?.status].every((s) => s === 200 || s === 202)).toBe(true);
    expect(rzpRefundCalls).toBe(1);
    expect(refundRows.length).toBe(1);
  });

  // Scenario 16: Refund processing + cancellation state machine updates payment, order & inventory accurately
  it('16. handles Razorpay pending refunds accurately, enforces state transitions, and never inflates stock on unpaid online cancellation', async () => {
    const env = makeTestEnv({
      SUPABASE_URL: 'https://supa-rel-16.supabase.co',
      SUPABASE_ANON_KEY: 'anon-rel-16',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-rel-16',
    });
    const adminToken = makeFakeJwt('00000000-0000-0000-0000-000000000001', 'admin@mktraders.in');

    const ordersDb = new Map<string, Record<string, unknown>>([
      [
        'MKT-REFUND-PEND-1',
        {
          orderNumber: 'MKT-REFUND-PEND-1',
          createdAt: new Date().toISOString(),
          paymentMethod: 'upi',
          paymentProvider: 'razorpay',
          paymentStatus: 'paid',
          fulfillmentStatus: 'delivered',
          gatewayOrderId: 'order_rzp_ref_pend_1',
          gatewayPaymentId: 'pay_rzp_ref_pend_1',
          totalINR: 1000,
          currency: 'INR',
          paymentCurrency: 'INR',
          providerCurrency: 'INR',
          providerAmountSubunits: 100000,
          refundedINR: 0,
          refundedSubunits: 0,
          customer: VALID_CUSTOMER,
          items: [makeItem(1)],
        },
      ],
      [
        'MKT-UNPAID-CANCEL-1',
        {
          orderNumber: 'MKT-UNPAID-CANCEL-1',
          createdAt: new Date().toISOString(),
          paymentMethod: 'upi',
          paymentProvider: 'razorpay',
          paymentStatus: 'pending',
          fulfillmentStatus: 'pending',
          gatewayOrderId: 'order_unpaid_cancel',
          totalINR: 1000,
          currency: 'INR',
          customer: VALID_CUSTOMER,
          items: [makeItem(2)],
        },
      ],
    ]);
    const refundRows: Array<Record<string, unknown>> = [];
    let releaseReservationCalls = 0;
    let restockRpcCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '00000000-0000-0000-0000-000000000001', email: 'admin@mktraders.in' }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'super_admin' }]), { status: 200 });
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/check_rate_limit')) {
        return new Response(JSON.stringify([{ allowed: true, retry_after_seconds: 0, locked: false, current_count: 1 }]), {
          status: 200,
        });
      }
      if (url.includes('/rest/v1/orders')) {
        const orderKey = url.includes('MKT-UNPAID-CANCEL-1') ? 'MKT-UNPAID-CANCEL-1' : 'MKT-REFUND-PEND-1';
        const ord = ordersDb.get(orderKey)!;
        if (method === 'PATCH') {
          const patch = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          if (patch.fulfillment_status) ord.fulfillmentStatus = patch.fulfillment_status;
          if (patch.payment_status) ord.paymentStatus = patch.payment_status;
          if (patch.payload && typeof patch.payload === 'object') {
            Object.assign(ord, patch.payload);
          }
        }
        return new Response(
          JSON.stringify([
            {
              id: `uuid-${orderKey}`,
              order_number: ord.orderNumber,
              payment_method: ord.paymentMethod,
              payment_provider: ord.paymentProvider,
              payment_status: ord.paymentStatus,
              fulfillment_status: ord.fulfillmentStatus,
              gateway_order_id: ord.gatewayOrderId,
              gateway_payment_id: ord.gatewayPaymentId || null,
              total_inr: ord.totalINR,
              refunded_inr: ord.refundedINR || 0,
              currency: 'INR',
              provider_currency: 'INR',
              provider_amount_subunits: 100000,
              payload: ord,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/order_refunds')) {
        if (method === 'PATCH') {
          const patch = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          if (refundRows[0]) Object.assign(refundRows[0], patch);
        }
        return new Response(JSON.stringify(refundRows), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/reserve_order_refund_atomic')) {
        const row = {
          id: '00000000-0000-0000-0000-000000000902',
          order_number: 'MKT-REFUND-PEND-1',
          provider: 'razorpay',
          gateway_refund_id: null as string | null,
          amount_inr: 1000,
          refund_currency: 'INR',
          refund_amount_subunits: 100000,
          status: 'pending',
          created_at: new Date().toISOString(),
        };
        refundRows.push(row);
        return new Response(
          JSON.stringify([{ ok: true, code: 'RESERVED', refund_id: row.id, was_duplicate: false, status: 'pending' }]),
          { status: 200 },
        );
      }
      if (url === 'https://api.razorpay.com/v1/payments/pay_rzp_ref_pend_1/refund') {
        return new Response(
          JSON.stringify({
            id: 'rfnd_pending_001',
            status: 'pending',
            payment_id: 'pay_rzp_ref_pend_1',
            amount: 100000,
            currency: 'INR',
          }),
          { status: 200 },
        );
      }
      if (url.includes('/rest/v1/rpc/release_stock_reservation')) {
        releaseReservationCalls += 1;
        return new Response(JSON.stringify(2), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/adjust_inventory_atomic') || url.includes('/rest/v1/rpc/restock_order_inventory')) {
        restockRpcCalls += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    // 16a. Razorpay refund returning status: 'pending' must NOT prematurely mark order refunded (202)
    const pendRes = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-REFUND-PEND-1/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
          'Idempotency-Key': 'ref-pend-1000',
        },
        body: JSON.stringify({ amountINR: 1000, reason: 'Full refund pending settlement' }),
      }),
      env,
      '/api/admin/orders/MKT-REFUND-PEND-1/refund',
    );
    expect(pendRes?.status).toBe(202);
    const pendOrder = ordersDb.get('MKT-REFUND-PEND-1')!;
    expect(pendOrder.paymentStatus).toBe('paid');
    expect(refundRows[0]?.gateway_refund_id).toBe('rfnd_pending_001');
    expect(refundRows[0]?.status).toBe('pending');

    // 16b. State machine rejects invalid transition (delivered -> pending) and payment regression (paid -> pending)
    const badFulfillment = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-REFUND-PEND-1/fulfillment', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ fulfillmentStatus: 'pending' }),
      }),
      env,
      '/api/admin/orders/MKT-REFUND-PEND-1/fulfillment',
    );
    expect(badFulfillment?.status).toBe(409);

    const badPayment = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-REFUND-PEND-1/fulfillment', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ paymentStatus: 'pending' }),
      }),
      env,
      '/api/admin/orders/MKT-REFUND-PEND-1/fulfillment',
    );
    expect(badPayment?.status).toBe(409);

    // 16c. Cancelling an UNPAID pending Razorpay order releases its reservation WITHOUT inflating available stock!
    const cancelUnpaid = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-UNPAID-CANCEL-1/fulfillment', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ fulfillmentStatus: 'cancelled' }),
      }),
      env,
      '/api/admin/orders/MKT-UNPAID-CANCEL-1/fulfillment',
    );
    expect(cancelUnpaid?.status).toBe(200);
    expect(releaseReservationCalls).toBe(1);
    expect(restockRpcCalls).toBe(0);
  });

  // Scenario 17: Invalid webhook signatures are rejected
  it('17. rejects Razorpay webhooks with invalid signatures (401)', async () => {
    const env = makeTestEnv();
    const res = await sendSignedRazorpayWebhook(
      env,
      { event: 'payment.captured', payload: {} },
      'evt_bad_sig_1',
      '0000000000000000000000000000000000000000000000000000000000000000',
    );
    expect(res?.status).toBe(401);
  });

  // Scenario 18: Out-of-order webhook events cannot corrupt payment state
  it('18. ignores out-of-order payment.failed and payment.authorized webhooks after payment.captured', async () => {
    const env = makeTestEnv();
    seedProductStock(5);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url === 'https://api.razorpay.com/v1/orders') {
        return new Response(JSON.stringify({ id: 'order_rzp_ooo_1' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createRes = await handlePaymentRoutes(
      createPaymentOrderRequest('idem-ooo-1', [makeItem(1)]),
      env,
      '/api/payments/create-order',
    );
    const created = (await createRes!.json()) as { orderNumber: string; amountSubunits: number };

    // Capture arrives first
    const wCap = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_rzp_ooo_1',
              order_id: 'order_rzp_ooo_1',
              amount: created.amountSubunits,
              currency: 'INR',
              status: 'captured',
              notes: { order_number: created.orderNumber },
            },
          },
        },
      },
      'evt_ooo_cap_1',
    );
    expect(wCap?.status).toBe(200);

    // Late out-of-order payment.failed arrives afterwards
    const wFail = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: 'pay_rzp_ooo_1',
              order_id: 'order_rzp_ooo_1',
              amount: created.amountSubunits,
              currency: 'INR',
              status: 'failed',
              notes: { order_number: created.orderNumber },
            },
          },
        },
      },
      'evt_ooo_fail_2',
    );
    expect(wFail?.status).toBe(200);

    // Late out-of-order payment.authorized arrives afterwards
    const wAuth = await sendSignedRazorpayWebhook(
      env,
      {
        event: 'payment.authorized',
        payload: {
          payment: {
            entity: {
              id: 'pay_rzp_ooo_1',
              order_id: 'order_rzp_ooo_1',
              amount: created.amountSubunits,
              currency: 'INR',
              status: 'authorized',
              notes: { order_number: created.orderNumber },
            },
          },
        },
      },
      'evt_ooo_auth_3',
    );
    expect(wAuth?.status).toBe(200);

    const order = runtimeState.orders.find((o) => o.orderNumber === created.orderNumber)!;
    expect(order.paymentStatus).toBe('paid');
    expect(order.fulfillmentStatus).toBe('confirmed');
  });

  // Scenario 19: Customers cannot access or modify another customer's orders
  it('19. blocks unauthorized access to another customer order across lookup, GET, and recover-status', async () => {
    const env = makeTestEnv();
    const ownerTokenHash = await sha256Hex('owner-secret-token-abc');
    const attackerJwt = makeFakeJwt('user-attacker-999', 'attacker@example.com');

    runtimeState.orders.push({
      orderNumber: 'MKT-PRIVATE-ORDER-1',
      userId: 'user-owner-111',
      guestAccessTokenHash: ownerTokenHash,
      paymentMethod: 'upi',
      paymentProvider: 'razorpay',
      paymentStatus: 'paid',
      fulfillmentStatus: 'confirmed',
      gatewayOrderId: 'order_rzp_private_1',
      totalINR: 2500,
      currency: 'INR',
      customer: VALID_CUSTOMER,
      items: [makeItem(1)],
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: 'user-attacker-999', email: 'attacker@example.com' }), {
          status: 200,
        });
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    // Wrong guest token on POST /api/orders/lookup -> 403
    const lookupBlocked = await handleOrderRoutes(
      new Request('https://mktraders.in/api/orders/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderNumber: 'MKT-PRIVATE-ORDER-1', accessToken: 'wrong-token' }),
      }),
      env,
      '/api/orders/lookup',
    );
    expect(lookupBlocked?.status).toBe(403);

    // Another customer's JWT on GET /api/orders/:orderNumber -> 403
    const getBlocked = await handleOrderRoutes(
      new Request('https://mktraders.in/api/orders/MKT-PRIVATE-ORDER-1', {
        method: 'GET',
        headers: { Authorization: `Bearer ${attackerJwt}` },
      }),
      env,
      '/api/orders/MKT-PRIVATE-ORDER-1',
    );
    expect(getBlocked?.status).toBe(403);

    // Another customer's JWT on POST /api/payments/recover-status -> 403
    const recoverBlocked = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/recover-status', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${attackerJwt}`,
        },
        body: JSON.stringify({ orderNumber: 'MKT-PRIVATE-ORDER-1' }),
      }),
      env,
      '/api/payments/recover-status',
    );
    expect(recoverBlocked?.status).toBe(403);

    // Unauthenticated call to POST /api/payments/recover-status -> 401
    const recoverUnauth = await handlePaymentRoutes(
      new Request('https://mktraders.in/api/payments/recover-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderNumber: 'MKT-PRIVATE-ORDER-1' }),
      }),
      env,
      '/api/payments/recover-status',
    );
    expect(recoverUnauth?.status).toBe(401);
  });

  // Scenario 20: Inventory never becomes negative (concurrency stress + migration 0037 DB constraints verified)
  it('20. guarantees inventory never becomes negative under concurrent demand and verifies SQL migration 0037 constraints', async () => {
    const env = makeTestEnv();
    seedProductStock(3);

    // 10 concurrent buyers each trying to buy 1 unit when only 3 exist
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        handleOrderRoutes(createOrderRequest(`idem-stress-${idx}`, [makeItem(1)]), env, '/api/orders'),
      ),
    );
    const successes = responses.filter((r) => r?.status === 201);
    const conflicts = responses.filter((r) => r?.status === 409);
    expect(successes.length).toBe(3);
    expect(conflicts.length).toBe(7);

    const bucket = runtimeState.stockLedger.get(TEST_PRODUCT.id)!;
    expect(bucket.available).toBe(0);
    expect(bucket.available).toBeGreaterThanOrEqual(0);
    expect(bucket.reserved).toBeGreaterThanOrEqual(0);

    // Static verification of forward-only PostgreSQL migration 0037
    const migrationSql = readFileSync(
      join(process.cwd(), 'supabase/migrations/0037_order_inventory_payment_reliability.sql'),
      'utf8',
    );
    expect(migrationSql).toContain('products_stock_quantity_non_negative');
    expect(migrationSql).toContain('products_reserved_quantity_non_negative');
    expect(migrationSql).toContain('inventory_reserved_qty_non_negative');
    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS public.checkout_payment_idempotency');
    expect(migrationSql).toContain('claim_checkout_idempotency_atomic');
    expect(migrationSql).toContain('complete_checkout_idempotency_atomic');
    expect(migrationSql).toContain('fail_checkout_idempotency_atomic');
    expect(migrationSql).toContain('bind_stock_reservation_gateway_order');
    expect(migrationSql).toContain('record_duplicate_captured_payment_atomic');
    expect(migrationSql).toContain('duplicate_captured_payment');
    expect(migrationSql).toContain('late_capture_oversell_review');
    // Ensure release_expired_stock_reservations protects pending online & paid orders
    expect(migrationSql).toContain("o.payment_status IN ('paid', 'partially_refunded', 'refunded')");
    expect(migrationSql).toContain(
      "LOWER(COALESCE(o.payment_provider, '')) IN ('razorpay', 'paypal', 'stripe', 'cashfree')",
    );
    // Ensure all SECURITY DEFINER RPCs are restricted to service_role
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION public.claim_checkout_idempotency_atomic');
    expect(migrationSql).toContain('GRANT EXECUTE ON FUNCTION public.claim_checkout_idempotency_atomic');
  });
});

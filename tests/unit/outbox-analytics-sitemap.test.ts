import { afterEach, describe, expect, it, vi } from 'vitest';
import { metadata as adminLayoutMetadata } from '../../src/app/admin/layout';
import sitemap from '../../src/app/sitemap';
import { resetRuntimeState, runtimeState } from '../../worker/lib/state';
import {
  computeLocalAnalytics,
  handleAnalyticsRoutes,
  toIstBucketKey,
} from '../../worker/modules/analytics';
import {
  processEmailOutbox,
  sendOrderNotification,
} from '../../worker/modules/notifications';
import type { Env } from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    ...overrides,
  } as Env;
}

afterEach(() => {
  vi.restoreAllMocks();
  resetRuntimeState();
});

describe('persistent transactional email outbox & retry processor', () => {
  it('enqueues, delivers immediately via Resend, and deduplicates duplicate event keys', async () => {
    const env = makeEnv({
      EMAIL_API_KEY: 're_test_key',
      EMAIL_FROM: 'orders@mktraders.in',
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 'resend_msg_1' }), { status: 200 }),
    );

    const first = await sendOrderNotification(env, 'order_received', 'buyer@mktraders.in', {
      orderNumber: 'MKT-2026-OUT1',
      customerName: 'Rohan',
      totalINR: 2400,
    });
    expect(first.sent).toBe(true);
    expect(first.messageId).toBe('resend_msg_1');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Second identical call is deduplicated without calling Resend again
    const dup = await sendOrderNotification(env, 'order_received', 'buyer@mktraders.in', {
      orderNumber: 'MKT-2026-OUT1',
      customerName: 'Rohan',
      totalINR: 2400,
    });
    expect(dup.duplicate).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('queues transient Resend failures with backoff, retries via processEmailOutbox, and marks failed after maxAttempts', async () => {
    const env = makeEnv({
      EMAIL_API_KEY: 're_test_key',
      EMAIL_FROM: 'orders@mktraders.in',
    });

    let shouldSucceed = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (!shouldSucceed) {
        return new Response(JSON.stringify({ error: 'rate limit' }), { status: 500 });
      }
      return new Response(JSON.stringify({ id: 'resend_retry_ok' }), { status: 200 });
    });

    const res = await sendOrderNotification(env, 'payment_confirmed', 'buyer@mktraders.in', {
      orderNumber: 'MKT-2026-RETRY1',
      customerName: 'Meera',
      totalINR: 4500,
    });
    expect(res.sent).toBe(false);
    expect(res.queued).toBe(true);

    const outboxRow = runtimeState.emailOutbox.get('payment_confirmed:MKT-2026-RETRY1')!;
    expect(outboxRow.status).toBe('pending');
    expect(outboxRow.attemptCount).toBe(1);

    // Before nextRetryAt, cron flush skips it
    const earlyFlush = await processEmailOutbox(env, 10, Date.now());
    expect(earlyFlush.processed).toBe(0);

    // Advance time past backoff and recover Resend -> cron marks it sent!
    shouldSucceed = true;
    const dueMs = Date.parse(outboxRow.nextRetryAt) + 5_000;
    const flush = await processEmailOutbox(env, 10, dueMs);
    expect(flush.processed).toBe(1);
    expect(flush.sent).toBe(1);
    expect(outboxRow.status).toBe('sent');
    expect(outboxRow.providerMessageId).toBe('resend_retry_ok');

    // Separate email that exhausts maxAttempts transitions to permanent 'failed'
    shouldSucceed = false;
    await sendOrderNotification(env, 'order_cancelled', 'buyer2@mktraders.in', {
      orderNumber: 'MKT-2026-FAILMAX',
      customerName: 'Kabir',
      totalINR: 900,
    });
    const failingRow = runtimeState.emailOutbox.get('order_cancelled:MKT-2026-FAILMAX')!;
    failingRow.attemptCount = failingRow.maxAttempts - 1;
    const finalFlush = await processEmailOutbox(
      env,
      10,
      Date.parse(failingRow.nextRetryAt) + 5_000,
    );
    expect(finalFlush.failed).toBe(1);
    expect(failingRow.status).toBe('failed');
  });

  it('blocks live Resend delivery to placeholder/test recipient domains', async () => {
    const env = makeEnv({
      EMAIL_API_KEY: 're_test_key',
      EMAIL_FROM: 'orders@mktraders.in',
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const res = await sendOrderNotification(env, 'order_received', 'nobody@example.com', {
      orderNumber: 'MKT-TEST-BLK',
      customerName: 'Test User',
      totalINR: 500,
    });
    expect(res.sent).toBe(false);
    expect(res.reason).toBe('TEST_RECIPIENT_BLOCKED');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('analytics IST (Asia/Kolkata) boundary & partial/full refund correctness', () => {
  it('buckets orders across UTC midnight using Asia/Kolkata (+05:30) day and month boundaries', () => {
    // 2026-03-31 18:20 UTC = 2026-03-31 23:50 IST (March 31)
    // 2026-03-31 18:45 UTC = 2026-04-01 00:15 IST (April 1!)
    expect(toIstBucketKey('2026-03-31T18:20:00.000Z', 'day')).toBe('2026-03-31');
    expect(toIstBucketKey('2026-03-31T18:45:00.000Z', 'day')).toBe('2026-04-01');
    expect(toIstBucketKey('2026-03-31T18:20:00.000Z', 'month')).toBe('2026-03-01');
    expect(toIstBucketKey('2026-03-31T18:45:00.000Z', 'month')).toBe('2026-04-01');
  });

  it('calculates net revenue accurately across paid, partially refunded, fully refunded, pending, cancelled, and delivered COD orders', () => {
    runtimeState.orders.push(
      // 1. Paid prepaid order at 23:50 IST Mar 31 => ₹2000 net
      {
        orderNumber: 'MKT-A1',
        createdAt: '2026-03-31T18:20:00.000Z',
        paymentProvider: 'razorpay',
        paymentStatus: 'paid',
        fulfillmentStatus: 'confirmed',
        totalINR: 2000,
        refundedINR: 0,
        items: [{ productId: 'p1', productName: 'Rice', categoryName: 'Rice', quantity: 2, lineTotalINR: 2000 }],
      },
      // 2. Partially refunded order at 00:15 IST Apr 1 => ₹1500 total - ₹500 refunded = ₹1000 net
      {
        orderNumber: 'MKT-A2',
        createdAt: '2026-03-31T18:45:00.000Z',
        paymentProvider: 'razorpay',
        paymentStatus: 'partially_refunded',
        fulfillmentStatus: 'delivered',
        totalINR: 1500,
        refundedINR: 500,
        items: [{ productId: 'p2', productName: 'Honey', categoryName: 'Honey', quantity: 1, lineTotalINR: 1500 }],
      },
      // 3. Delivered COD order on Apr 1 IST => ₹800 net
      {
        orderNumber: 'MKT-A3',
        createdAt: '2026-04-01T06:00:00.000Z',
        paymentProvider: 'cod',
        paymentStatus: 'pending',
        fulfillmentStatus: 'delivered',
        totalINR: 800,
        refundedINR: 0,
        items: [],
      },
      // 4. Undelivered COD order => excluded from qualified revenue
      {
        orderNumber: 'MKT-A4',
        createdAt: '2026-04-01T07:00:00.000Z',
        paymentProvider: 'cod',
        paymentStatus: 'pending',
        fulfillmentStatus: 'shipped',
        totalINR: 900,
        refundedINR: 0,
        items: [],
      },
      // 5. Fully refunded order => excluded from qualified revenue, counted in refunds
      {
        orderNumber: 'MKT-A5',
        createdAt: '2026-04-01T08:00:00.000Z',
        paymentProvider: 'razorpay',
        paymentStatus: 'refunded',
        fulfillmentStatus: 'delivered',
        totalINR: 1200,
        refundedINR: 1200,
        items: [],
      },
      // 6. Cancelled order => excluded
      {
        orderNumber: 'MKT-A6',
        createdAt: '2026-04-01T09:00:00.000Z',
        paymentProvider: 'razorpay',
        paymentStatus: 'paid',
        fulfillmentStatus: 'cancelled',
        totalINR: 600,
        refundedINR: 0,
        items: [],
      },
    );

    const analytics = computeLocalAnalytics(
      new Date('2026-03-31T00:00:00+05:30'),
      new Date('2026-04-02T23:59:59+05:30'),
      'day',
    );

    expect(analytics.timezone).toBe('Asia/Kolkata');
    // Qualified = MKT-A1 (2000) + MKT-A2 net (1000) + MKT-A3 (800) = 3800 across 3 orders
    expect(analytics.kpis.ordersCount).toBe(3);
    expect(analytics.kpis.revenueINR).toBe(3800);
    expect(analytics.kpis.prepaidOrders).toBe(2);
    expect(analytics.kpis.prepaidRevenueINR).toBe(3000);
    expect(analytics.kpis.codOrders).toBe(1);
    expect(analytics.kpis.codRevenueINR).toBe(800);
    // Refunds = MKT-A2 (500) + MKT-A5 (1200) = 1700 across 2 orders
    expect(analytics.kpis.refundsCount).toBe(2);
    expect(analytics.kpis.refundsINR).toBe(1700);

    // IST day series splits 2026-03-31 (₹2000, 1 order) and 2026-04-01 (₹1800, 2 orders)
    expect(analytics.series).toEqual([
      { bucket_date: '2026-03-31', revenue_inr: 2000, orders_count: 1 },
      { bucket_date: '2026-04-01', revenue_inr: 1800, orders_count: 2 },
    ]);
  });

  it('fails closed with 503 in production when Supabase analytics RPC fails', async () => {
    const env = makeEnv({
      APP_ENV: 'production',
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-test',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-test',
      REQUIRE_ADMIN_MFA: 'false',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({ id: '00000000-0000-0000-0000-000000000001', email: 'admin@mktraders.in' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/user_roles')) {
        return new Response(JSON.stringify([{ role: 'admin' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/revoked_admin_sessions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/rpc/get_admin_analytics')) {
        return new Response(JSON.stringify({ code: '42883', message: 'function does not exist' }), {
          status: 500,
        });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const res = await handleAnalyticsRoutes(
      new Request('https://mktraders.in/api/admin/analytics', {
        headers: { Authorization: 'Bearer fake-admin-jwt' },
      }),
      env,
      '/api/admin/analytics',
    );
    expect(res?.status).toBe(503);
    const text = await res!.text();
    expect(text).not.toContain('42883');
  });
});

describe('sitemap truthfulness and admin noindex metadata', () => {
  it('excludes /llms.txt and omits fabricated lastModified timestamps on static policy routes', async () => {
    const entries = await sitemap();
    const urls = entries.map((e) => e.url);

    expect(urls.some((u) => u.endsWith('/llms.txt'))).toBe(false);
    expect(urls.some((u) => u.endsWith('/shop'))).toBe(true);

    const privacyEntry = entries.find((e) => e.url.endsWith('/privacy-policy'));
    expect(privacyEntry).toBeTruthy();
    expect(privacyEntry?.lastModified).toBeUndefined();
  });

  it('enforces noindex and nofollow robots metadata in /admin layout', () => {
    const robots = adminLayoutMetadata.robots as {
      index?: boolean;
      follow?: boolean;
      nocache?: boolean;
    };
    expect(robots.index).toBe(false);
    expect(robots.follow).toBe(false);
    expect(robots.nocache).toBe(true);
  });
});

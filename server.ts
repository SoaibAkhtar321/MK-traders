import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// Ephemeral fallback signing secret if SESSION_SECRET is not provided in environment
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

type PaymentMethodKey = 'upi' | 'card' | 'netbanking' | 'international_card' | 'bank_transfer';
type FulfillmentStatusValue = 'pending' | 'confirmed' | 'packed' | 'shipped' | 'delivered' | 'cancelled';
type PaymentStatusValue = 'paid' | 'sandbox_paid' | 'pending' | 'failed' | 'refunded';
type EnquiryStatusValue = 'new' | 'contacted' | 'quoted' | 'closed';

interface PersistedAdminAuth {
  salt: string;
  hash: string;
  createdAt: string;
}

interface PersistedGatewayPrefs {
  preferredProvider: 'auto' | 'razorpay' | 'stripe' | 'cashfree';
  enabledMethods: Record<PaymentMethodKey, boolean>;
}

interface PersistedState {
  adminAuth: PersistedAdminAuth | null;
  gatewayPrefs: PersistedGatewayPrefs;
  orders: Record<string, unknown>[];
  enquiries: Record<string, unknown>[];
}

const DATA_DIR = path.join(__dirname, '.data');
const STATE_FILE = path.join(DATA_DIR, 'store-state.json');

const DEFAULT_GATEWAY_PREFS: PersistedGatewayPrefs = {
  preferredProvider: 'auto',
  enabledMethods: {
    upi: true,
    card: true,
    netbanking: true,
    international_card: true,
    bank_transfer: true,
  },
};

function loadState(): PersistedState {
  try {
    if (!fs.existsSync(STATE_FILE)) {
      return {
        adminAuth: null,
        gatewayPrefs: { ...DEFAULT_GATEWAY_PREFS, enabledMethods: { ...DEFAULT_GATEWAY_PREFS.enabledMethods } },
        orders: [],
        enquiries: [],
      };
    }
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    return {
      adminAuth: parsed.adminAuth || null,
      gatewayPrefs: {
        preferredProvider: parsed.gatewayPrefs?.preferredProvider || 'auto',
        enabledMethods: {
          ...DEFAULT_GATEWAY_PREFS.enabledMethods,
          ...(parsed.gatewayPrefs?.enabledMethods || {}),
        },
      },
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
      enquiries: Array.isArray(parsed.enquiries) ? parsed.enquiries : [],
    };
  } catch {
    return {
      adminAuth: null,
      gatewayPrefs: { ...DEFAULT_GATEWAY_PREFS, enabledMethods: { ...DEFAULT_GATEWAY_PREFS.enabledMethods } },
      orders: [],
      enquiries: [],
    };
  }
}

let storeState: PersistedState = loadState();

function persistState(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(storeState, null, 2), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  } catch {
    // Non-fatal if filesystem is read-only; state remains available in memory
  }
}

// Track pending sandbox/live payment sessions in memory for replay-safe verification
interface PendingPaymentSession {
  orderNumber: string;
  provider: 'razorpay' | 'stripe' | 'cashfree' | 'sandbox';
  gatewayOrderId: string;
  amountSubunits: number;
  currency: string;
  method: PaymentMethodKey;
  createdAt: number;
  draftOrder: Record<string, unknown>;
}

const pendingPaymentSessions = new Map<string, PendingPaymentSession>();

function cleanupExpiredSessions(): void {
  const cutoff = Date.now() - 1000 * 60 * 60; // 1 hour
  for (const [key, sess] of pendingPaymentSessions.entries()) {
    if (sess.createdAt < cutoff) {
      pendingPaymentSessions.delete(key);
    }
  }
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashPasscode(passcode: string, salt: string): string {
  return crypto.scryptSync(passcode, salt, 64).toString('hex');
}

function createAdminToken(): string {
  const payload = JSON.stringify({
    role: 'admin',
    iat: Date.now(),
    exp: Date.now() + 1000 * 60 * 60 * 12, // 12 hours
    jti: crypto.randomBytes(8).toString('hex'),
  });
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyAdminToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [encoded, providedSig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  if (!timingSafeStringEqual(providedSig, expectedSig)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return parsed.role === 'admin' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function getEnvAdminPasscode(): string | null {
  const val = process.env.ADMIN_PASSCODE?.trim();
  return val && val.length >= 4 ? val : null;
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Admin authentication required.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token || !verifyAdminToken(token)) {
    res.status(401).json({ error: 'Admin session expired or invalid. Please sign in again.' });
    return;
  }
  next();
}

function detectGatewayConfig() {
  const razorpayKeyId = process.env.RAZORPAY_KEY_ID?.trim() || null;
  const razorpaySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || null;
  const razorpayReady = Boolean(razorpayKeyId && razorpaySecret);

  const stripePublishable = process.env.STRIPE_PUBLISHABLE_KEY?.trim() || null;
  const stripeSecret = process.env.STRIPE_SECRET_KEY?.trim() || null;
  const stripeReady = Boolean(stripePublishable && stripeSecret);

  const cashfreeId = process.env.CASHFREE_CLIENT_ID?.trim() || null;
  const cashfreeSecret = process.env.CASHFREE_CLIENT_SECRET?.trim() || null;
  const cashfreeReady = Boolean(cashfreeId && cashfreeSecret);
  const cashfreeEnv = process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';

  const envPreferred = (process.env.PAYMENT_PROVIDER || '').trim().toLowerCase();
  const preferred =
    storeState.gatewayPrefs.preferredProvider !== 'auto'
      ? storeState.gatewayPrefs.preferredProvider
      : envPreferred === 'razorpay' || envPreferred === 'stripe' || envPreferred === 'cashfree'
      ? envPreferred
      : 'auto';

  let activeProvider: 'razorpay' | 'stripe' | 'cashfree' | 'sandbox' = 'sandbox';
  if (preferred === 'razorpay' && razorpayReady) activeProvider = 'razorpay';
  else if (preferred === 'stripe' && stripeReady) activeProvider = 'stripe';
  else if (preferred === 'cashfree' && cashfreeReady) activeProvider = 'cashfree';
  else if (razorpayReady) activeProvider = 'razorpay';
  else if (stripeReady) activeProvider = 'stripe';
  else if (cashfreeReady) activeProvider = 'cashfree';

  return {
    mode: activeProvider === 'sandbox' ? ('sandbox' as const) : ('live' as const),
    activeProvider,
    preferredProvider: storeState.gatewayPrefs.preferredProvider,
    providers: {
      razorpay: {
        configured: razorpayReady,
        keyId: razorpayReady ? razorpayKeyId : null,
        webhookConfigured: Boolean(process.env.RAZORPAY_WEBHOOK_SECRET?.trim()),
      },
      stripe: {
        configured: stripeReady,
        publishableKey: stripeReady ? stripePublishable : null,
        webhookConfigured: Boolean(process.env.STRIPE_WEBHOOK_SECRET?.trim()),
      },
      cashfree: {
        configured: cashfreeReady,
        env: cashfreeEnv as 'sandbox' | 'production',
        webhookConfigured: Boolean(process.env.CASHFREE_WEBHOOK_SECRET?.trim()),
      },
    },
    enabledMethods: storeState.gatewayPrefs.enabledMethods,
    webhookPaths: {
      razorpay: '/api/payments/webhook/razorpay',
      stripe: '/api/payments/webhook/stripe',
      cashfree: '/api/payments/webhook/cashfree',
    },
  };
}

function generateOrderNumber(): string {
  const year = new Date().getFullYear();
  const rand = crypto.randomInt(1000, 9999);
  return `MKT-${year}-${rand}`;
}

function upsertOrder(order: Record<string, unknown>): void {
  const orderNum = String(order.orderNumber || '');
  if (!orderNum) return;
  const idx = storeState.orders.findIndex((o) => String(o.orderNumber) === orderNum);
  if (idx >= 0) {
    storeState.orders[idx] = { ...storeState.orders[idx], ...order, updatedAt: new Date().toISOString() };
  } else {
    storeState.orders.unshift(order);
    if (storeState.orders.length > 250) {
      storeState.orders = storeState.orders.slice(0, 250);
    }
  }
  persistState();
}

const VALID_FULFILLMENT_STATUSES: FulfillmentStatusValue[] = [
  'pending',
  'confirmed',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
];

const VALID_PAYMENT_STATUSES: PaymentStatusValue[] = [
  'paid',
  'sandbox_paid',
  'pending',
  'failed',
  'refunded',
];

const VALID_ENQUIRY_STATUSES: EnquiryStatusValue[] = ['new', 'contacted', 'quoted', 'closed'];

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');

  // Capture raw body for payment webhook HMAC signature verification
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf;
      },
    }),
  );

  // Basic security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // =========================================================================
  // 1. ADMIN AUTHENTICATION ROUTES
  // =========================================================================
  app.get('/api/admin/auth/status', (_req, res) => {
    const envPass = getEnvAdminPasscode();
    res.json({
      configured: Boolean(envPass || storeState.adminAuth),
      envManaged: Boolean(envPass),
    });
  });

  app.post('/api/admin/auth/setup', (req, res) => {
    const envPass = getEnvAdminPasscode();
    if (envPass) {
      res.status(409).json({
        error: 'Admin password is managed by server environment (ADMIN_PASSCODE). Please sign in.',
      });
      return;
    }
    if (storeState.adminAuth) {
      res.status(409).json({
        error: 'Admin password has already been configured. Please sign in.',
      });
      return;
    }

    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 6 || passcode.length > 128) {
      res.status(400).json({ error: 'Choose an admin password between 6 and 128 characters.' });
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPasscode(passcode, salt);
    storeState.adminAuth = { salt, hash, createdAt: new Date().toISOString() };
    persistState();

    const token = createAdminToken();
    res.status(201).json({ token, configured: true });
  });

  app.post('/api/admin/auth/login', (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (!passcode) {
      res.status(400).json({ error: 'Please enter the admin password.' });
      return;
    }

    const envPass = getEnvAdminPasscode();
    let valid = false;

    if (envPass) {
      valid = timingSafeStringEqual(passcode, envPass);
    } else if (storeState.adminAuth) {
      const candidateHash = hashPasscode(passcode, storeState.adminAuth.salt);
      valid = timingSafeStringEqual(candidateHash, storeState.adminAuth.hash);
    } else {
      res.status(409).json({ error: 'Admin password not set up yet. Complete first-time setup.' });
      return;
    }

    if (!valid) {
      res.status(401).json({ error: 'Incorrect admin password.' });
      return;
    }

    res.json({ token: createAdminToken() });
  });

  app.get('/api/admin/auth/verify', requireAdmin, (_req, res) => {
    res.json({ authenticated: true });
  });

  // =========================================================================
  // 2. PAYMENT GATEWAY ROUTES (RAZORPAY / STRIPE / CASHFREE + SANDBOX)
  // =========================================================================
  app.get('/api/payments/config', (_req, res) => {
    res.json(detectGatewayConfig());
  });

  app.post('/api/payments/create-order', async (req, res) => {
    cleanupExpiredSessions();
    const config = detectGatewayConfig();

    const body = req.body || {};
    const items = Array.isArray(body.items) ? body.items : [];
    const customer = body.customer && typeof body.customer === 'object' ? body.customer : null;
    const method = String(body.paymentMethod || 'upi') as PaymentMethodKey;
    const currency = typeof body.currency === 'string' ? body.currency.toUpperCase() : 'INR';

    if (items.length === 0 || !customer || !customer.fullName || !customer.email) {
      res.status(400).json({ error: 'Valid order items and customer contact details are required.' });
      return;
    }

    const allowedMethods: PaymentMethodKey[] = [
      'upi',
      'card',
      'netbanking',
      'international_card',
      'bank_transfer',
    ];
    if (!allowedMethods.includes(method)) {
      res.status(400).json({ error: 'Unsupported payment method selected.' });
      return;
    }

    if (!config.enabledMethods[method]) {
      res.status(400).json({ error: 'This payment method is currently disabled by store administration.' });
      return;
    }

    // Recompute authoritative subtotal from submitted line items (validated positive numbers)
    let computedSubtotalINR = 0;
    for (const item of items) {
      const unitPrice = Number(item?.unitPriceINR);
      const qty = Number(item?.quantity);
      if (!Number.isFinite(unitPrice) || unitPrice <= 0 || !Number.isInteger(qty) || qty < 1 || qty > 1000) {
        res.status(400).json({ error: 'Invalid item quantity or unit price.' });
        return;
      }
      computedSubtotalINR += Math.round(unitPrice * qty);
    }

    const discountINR = Math.max(0, Math.min(computedSubtotalINR, Math.round(Number(body.discountINR) || 0)));
    const shippingINR =
      body.shippingINR === null || body.shippingINR === undefined
        ? null
        : Math.max(0, Math.round(Number(body.shippingINR) || 0));
    const taxINR = Math.max(0, Math.round(Number(body.taxINR) || 0));
    const totalINR = Math.max(1, computedSubtotalINR - discountINR + (shippingINR ?? 0) + taxINR);
    const amountSubunits = totalINR * 100; // paise for INR
    const orderNumber = generateOrderNumber();

    const draftOrder: Record<string, unknown> = {
      orderNumber,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: config.mode === 'live' ? 'confirmed_live' : 'confirmed_demo',
      fulfillmentStatus: 'pending',
      paymentStatus: 'pending',
      paymentProvider: method === 'bank_transfer' ? 'bank_transfer' : config.activeProvider,
      currency,
      items,
      customer,
      shippingMethod: String(body.shippingMethod || 'domestic_standard'),
      shippingLabel: String(body.shippingLabel || 'Standard Domestic Courier'),
      paymentMethod: method,
      paymentLabel: String(body.paymentLabel || method),
      orderNotes: typeof body.orderNotes === 'string' ? body.orderNotes.slice(0, 600) : '',
      subtotalINR: computedSubtotalINR,
      discountINR,
      promoCode: typeof body.promoCode === 'string' ? body.promoCode : null,
      shippingINR,
      taxINR,
      totalINR,
    };

    try {
      // Live Razorpay Order Creation
      if (config.activeProvider === 'razorpay' && method !== 'bank_transfer') {
        const keyId = process.env.RAZORPAY_KEY_ID!.trim();
        const keySecret = process.env.RAZORPAY_KEY_SECRET!.trim();
        const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');

        const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            amount: amountSubunits,
            currency: 'INR',
            receipt: orderNumber,
            notes: {
              customer_name: String(customer.fullName).slice(0, 120),
              customer_email: String(customer.email).slice(0, 120),
              payment_method_hint: method,
            },
          }),
        });

        const rzpData = (await rzpRes.json()) as { id?: string; error?: { description?: string } };
        if (!rzpRes.ok || !rzpData.id) {
          res.status(502).json({
            error: rzpData?.error?.description || 'Razorpay order creation failed. Check API keys.',
          });
          return;
        }

        pendingPaymentSessions.set(rzpData.id, {
          orderNumber,
          provider: 'razorpay',
          gatewayOrderId: rzpData.id,
          amountSubunits,
          currency: 'INR',
          method,
          createdAt: Date.now(),
          draftOrder: { ...draftOrder, gatewayOrderId: rzpData.id },
        });

        res.json({
          mode: 'live',
          provider: 'razorpay',
          orderNumber,
          gatewayOrderId: rzpData.id,
          razorpayKeyId: keyId,
          amountSubunits,
          currency: 'INR',
        });
        return;
      }

      // Live Stripe PaymentIntent Creation
      if (config.activeProvider === 'stripe' && method !== 'bank_transfer') {
        const stripeSecret = process.env.STRIPE_SECRET_KEY!.trim();
        const params = new URLSearchParams({
          amount: String(amountSubunits),
          currency: 'inr',
          'automatic_payment_methods[enabled]': 'true',
          'metadata[order_number]': orderNumber,
          receipt_email: String(customer.email),
        });

        const stripeRes = await fetch('https://api.stripe.com/v1/payment_intents', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${stripeSecret}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: params.toString(),
        });

        const stripeData = (await stripeRes.json()) as {
          id?: string;
          client_secret?: string;
          error?: { message?: string };
        };
        if (!stripeRes.ok || !stripeData.id || !stripeData.client_secret) {
          res.status(502).json({
            error: stripeData?.error?.message || 'Stripe PaymentIntent creation failed.',
          });
          return;
        }

        pendingPaymentSessions.set(stripeData.id, {
          orderNumber,
          provider: 'stripe',
          gatewayOrderId: stripeData.id,
          amountSubunits,
          currency: 'INR',
          method,
          createdAt: Date.now(),
          draftOrder: { ...draftOrder, gatewayOrderId: stripeData.id },
        });

        res.json({
          mode: 'live',
          provider: 'stripe',
          orderNumber,
          gatewayOrderId: stripeData.id,
          clientSecret: stripeData.client_secret,
          stripePublishableKey: process.env.STRIPE_PUBLISHABLE_KEY?.trim() || null,
          amountSubunits,
          currency: 'INR',
        });
        return;
      }

      // Live Cashfree Order Creation
      if (config.activeProvider === 'cashfree' && method !== 'bank_transfer') {
        const cfId = process.env.CASHFREE_CLIENT_ID!.trim();
        const cfSecret = process.env.CASHFREE_CLIENT_SECRET!.trim();
        const cfBase =
          process.env.CASHFREE_ENV === 'production'
            ? 'https://api.cashfree.com/pg/orders'
            : 'https://sandbox.cashfree.com/pg/orders';

        const cfRes = await fetch(cfBase, {
          method: 'POST',
          headers: {
            'x-client-id': cfId,
            'x-client-secret': cfSecret,
            'x-api-version': '2023-08-01',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            order_id: orderNumber,
            order_amount: totalINR,
            order_currency: 'INR',
            customer_details: {
              customer_id: `cust_${crypto.randomBytes(4).toString('hex')}`,
              customer_name: String(customer.fullName).slice(0, 100),
              customer_email: String(customer.email).slice(0, 120),
              customer_phone: String(customer.phone || '9999999999').replace(/\D/g, '').slice(-10) || '9999999999',
            },
          }),
        });

        const cfData = (await cfRes.json()) as {
          cf_order_id?: string;
          payment_session_id?: string;
          message?: string;
        };
        if (!cfRes.ok || !cfData.payment_session_id) {
          res.status(502).json({
            error: cfData?.message || 'Cashfree order creation failed.',
          });
          return;
        }

        pendingPaymentSessions.set(orderNumber, {
          orderNumber,
          provider: 'cashfree',
          gatewayOrderId: orderNumber,
          amountSubunits,
          currency: 'INR',
          method,
          createdAt: Date.now(),
          draftOrder: { ...draftOrder, gatewayOrderId: orderNumber },
        });

        res.json({
          mode: 'live',
          provider: 'cashfree',
          orderNumber,
          gatewayOrderId: orderNumber,
          paymentSessionId: cfData.payment_session_id,
          amountSubunits,
          currency: 'INR',
        });
        return;
      }

      // Built-in Sandbox Payment Session (exercising full create -> verify pipeline)
      const sandboxOrderId = `sbx_ord_${crypto.randomBytes(6).toString('hex')}`;
      pendingPaymentSessions.set(sandboxOrderId, {
        orderNumber,
        provider: 'sandbox',
        gatewayOrderId: sandboxOrderId,
        amountSubunits,
        currency: 'INR',
        method,
        createdAt: Date.now(),
        draftOrder: { ...draftOrder, gatewayOrderId: sandboxOrderId },
      });

      res.json({
        mode: 'sandbox',
        provider: 'sandbox',
        orderNumber,
        gatewayOrderId: sandboxOrderId,
        amountSubunits,
        currency: 'INR',
      });
    } catch {
      res.status(502).json({ error: 'Unable to reach payment gateway right now. Please try again.' });
    }
  });

  app.post('/api/payments/verify', async (req, res) => {
    const body = req.body || {};
    const gatewayOrderId = typeof body.gatewayOrderId === 'string' ? body.gatewayOrderId.trim() : '';
    const session = pendingPaymentSessions.get(gatewayOrderId);

    if (!session) {
      res.status(400).json({ error: 'Payment session not found or expired. Please retry checkout.' });
      return;
    }

    // 1. Live Razorpay HMAC-SHA256 verification
    if (session.provider === 'razorpay') {
      const paymentId = typeof body.razorpay_payment_id === 'string' ? body.razorpay_payment_id.trim() : '';
      const orderId = typeof body.razorpay_order_id === 'string' ? body.razorpay_order_id.trim() : '';
      const signature = typeof body.razorpay_signature === 'string' ? body.razorpay_signature.trim() : '';
      const secret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';

      if (!paymentId || !orderId || !signature || orderId !== session.gatewayOrderId) {
        res.status(400).json({ error: 'Missing or mismatched Razorpay payment verification parameters.' });
        return;
      }

      const expectedSig = crypto
        .createHmac('sha256', secret)
        .update(`${orderId}|${paymentId}`)
        .digest('hex');

      if (!timingSafeStringEqual(expectedSig, signature)) {
        res.status(400).json({ error: 'Razorpay payment signature verification failed.' });
        return;
      }

      const finalizedOrder = {
        ...session.draftOrder,
        status: 'confirmed_live',
        paymentStatus: 'paid',
        fulfillmentStatus: 'confirmed',
        gatewayOrderId: orderId,
        gatewayPaymentId: paymentId,
        transactionRef: paymentId,
        paymentLabel: `${String(session.draftOrder.paymentLabel)} · Razorpay (${paymentId})`,
      };
      upsertOrder(finalizedOrder);
      pendingPaymentSessions.delete(gatewayOrderId);
      res.json({ verified: true, transactionRef: paymentId, order: finalizedOrder });
      return;
    }

    // 2. Live Stripe server-side PaymentIntent verification
    if (session.provider === 'stripe') {
      const stripeSecret = process.env.STRIPE_SECRET_KEY?.trim() || '';
      try {
        const stripeRes = await fetch(
          `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(session.gatewayOrderId)}`,
          { headers: { Authorization: `Bearer ${stripeSecret}` } },
        );
        const intent = (await stripeRes.json()) as { status?: string; id?: string };
        if (!stripeRes.ok || intent.status !== 'succeeded') {
          res.status(400).json({ error: `Stripe payment status is "${intent.status || 'unverified'}".` });
          return;
        }
        const finalizedOrder = {
          ...session.draftOrder,
          status: 'confirmed_live',
          paymentStatus: 'paid',
          fulfillmentStatus: 'confirmed',
          gatewayPaymentId: intent.id,
          transactionRef: intent.id,
          paymentLabel: `${String(session.draftOrder.paymentLabel)} · Stripe (${intent.id})`,
        };
        upsertOrder(finalizedOrder);
        pendingPaymentSessions.delete(gatewayOrderId);
        res.json({ verified: true, transactionRef: intent.id, order: finalizedOrder });
        return;
      } catch {
        res.status(502).json({ error: 'Could not verify Stripe payment status.' });
        return;
      }
    }

    // 3. Live Cashfree server-side order verification
    if (session.provider === 'cashfree') {
      const cfId = process.env.CASHFREE_CLIENT_ID?.trim() || '';
      const cfSecret = process.env.CASHFREE_CLIENT_SECRET?.trim() || '';
      const cfBase =
        process.env.CASHFREE_ENV === 'production'
          ? 'https://api.cashfree.com/pg/orders'
          : 'https://sandbox.cashfree.com/pg/orders';
      try {
        const cfRes = await fetch(`${cfBase}/${encodeURIComponent(session.gatewayOrderId)}`, {
          headers: {
            'x-client-id': cfId,
            'x-client-secret': cfSecret,
            'x-api-version': '2023-08-01',
          },
        });
        const cfData = (await cfRes.json()) as { order_status?: string; cf_order_id?: string };
        if (!cfRes.ok || cfData.order_status !== 'PAID') {
          res.status(400).json({ error: `Cashfree order status is "${cfData.order_status || 'PENDING'}".` });
          return;
        }
        const txRef = cfData.cf_order_id || session.gatewayOrderId;
        const finalizedOrder = {
          ...session.draftOrder,
          status: 'confirmed_live',
          paymentStatus: 'paid',
          fulfillmentStatus: 'confirmed',
          gatewayPaymentId: txRef,
          transactionRef: txRef,
          paymentLabel: `${String(session.draftOrder.paymentLabel)} · Cashfree (${txRef})`,
        };
        upsertOrder(finalizedOrder);
        pendingPaymentSessions.delete(gatewayOrderId);
        res.json({ verified: true, transactionRef: txRef, order: finalizedOrder });
        return;
      } catch {
        res.status(502).json({ error: 'Could not verify Cashfree order status.' });
        return;
      }
    }

    // 4. Sandbox mode verification (supports simulated failure testing)
    if (body.simulateOutcome === 'failure') {
      const failureReasons: Record<PaymentMethodKey, string> = {
        upi: 'Sandbox UPI collect request timed out or was declined.',
        card: 'Sandbox card authorization declined by issuing bank.',
        netbanking: 'Sandbox net banking session cancelled before confirmation.',
        international_card: 'Sandbox 3D-Secure verification failed on test card.',
        bank_transfer: 'Sandbox bank transfer reference could not be verified.',
      };
      res.status(402).json({
        verified: false,
        error: failureReasons[session.method] || 'Sandbox payment failed.',
      });
      return;
    }

    const wireRef =
      typeof body.wireReference === 'string' && body.wireReference.trim()
        ? body.wireReference.trim().slice(0, 64)
        : null;
    const txRef = wireRef || `SBX-TXN-${crypto.randomInt(100000, 999999)}`;
    const isBankTransfer = session.method === 'bank_transfer';

    const finalizedOrder = {
      ...session.draftOrder,
      status: 'confirmed_demo',
      paymentStatus: isBankTransfer ? 'pending' : 'sandbox_paid',
      fulfillmentStatus: isBankTransfer ? 'pending' : 'confirmed',
      gatewayPaymentId: txRef,
      transactionRef: txRef,
      paymentLabel: isBankTransfer
        ? `Bank Transfer Ref: ${txRef} (Verification Pending)`
        : `${String(session.draftOrder.paymentLabel)} (Sandbox Ref: ${txRef})`,
    };
    upsertOrder(finalizedOrder);
    pendingPaymentSessions.delete(gatewayOrderId);
    res.json({ verified: true, transactionRef: txRef, order: finalizedOrder });
  });

  // Production-ready Payment Gateway Webhooks (HMAC raw-body verified)
  app.post('/api/payments/webhook/:provider', (req, res) => {
    const provider = String(req.params.provider || '').toLowerCase();
    const rawBody = (req as RawBodyRequest).rawBody;
    if (!rawBody) {
      res.status(400).json({ error: 'Missing raw webhook payload.' });
      return;
    }

    if (provider === 'razorpay') {
      const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
      const signature = String(req.headers['x-razorpay-signature'] || '');
      if (!secret || !signature) {
        res.status(401).json({ error: 'Razorpay webhook secret or signature missing.' });
        return;
      }
      const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
      if (!timingSafeStringEqual(expected, signature)) {
        res.status(401).json({ error: 'Invalid Razorpay webhook signature.' });
        return;
      }
      const event = req.body?.event;
      const entity = req.body?.payload?.payment?.entity;
      if (event === 'payment.captured' && entity?.order_id) {
        const match = storeState.orders.find((o) => String(o.gatewayOrderId) === String(entity.order_id));
        if (match) {
          upsertOrder({
            ...match,
            paymentStatus: 'paid',
            gatewayPaymentId: entity.id,
            transactionRef: entity.id,
            fulfillmentStatus: match.fulfillmentStatus === 'pending' ? 'confirmed' : match.fulfillmentStatus,
          });
        }
      }
      res.json({ received: true });
      return;
    }

    if (provider === 'stripe') {
      const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
      const sigHeader = String(req.headers['stripe-signature'] || '');
      if (!secret || !sigHeader) {
        res.status(401).json({ error: 'Stripe webhook secret or signature missing.' });
        return;
      }
      const parts = Object.fromEntries(
        sigHeader.split(',').map((kv) => {
          const [k, v] = kv.split('=');
          return [k?.trim(), v?.trim()];
        }),
      );
      if (!parts.t || !parts.v1) {
        res.status(401).json({ error: 'Malformed Stripe signature header.' });
        return;
      }
      const expected = crypto
        .createHmac('sha256', secret)
        .update(`${parts.t}.${rawBody.toString('utf8')}`)
        .digest('hex');
      if (!timingSafeStringEqual(expected, parts.v1)) {
        res.status(401).json({ error: 'Invalid Stripe webhook signature.' });
        return;
      }
      if (req.body?.type === 'payment_intent.succeeded') {
        const piId = req.body?.data?.object?.id;
        const match = storeState.orders.find((o) => String(o.gatewayOrderId) === String(piId));
        if (match) {
          upsertOrder({
            ...match,
            paymentStatus: 'paid',
            gatewayPaymentId: piId,
            transactionRef: piId,
            fulfillmentStatus: match.fulfillmentStatus === 'pending' ? 'confirmed' : match.fulfillmentStatus,
          });
        }
      }
      res.json({ received: true });
      return;
    }

    if (provider === 'cashfree') {
      const secret = process.env.CASHFREE_WEBHOOK_SECRET?.trim();
      const sig = String(req.headers['x-webhook-signature'] || '');
      const ts = String(req.headers['x-webhook-timestamp'] || '');
      if (!secret || !sig || !ts) {
        res.status(401).json({ error: 'Cashfree webhook secret or signature headers missing.' });
        return;
      }
      const expected = crypto
        .createHmac('sha256', secret)
        .update(`${ts}${rawBody.toString('utf8')}`)
        .digest('base64');
      if (!timingSafeStringEqual(expected, sig)) {
        res.status(401).json({ error: 'Invalid Cashfree webhook signature.' });
        return;
      }
      const orderId = req.body?.data?.order?.order_id;
      if (req.body?.type === 'PAYMENT_SUCCESS_WEBHOOK' && orderId) {
        const match = storeState.orders.find(
          (o) => String(o.orderNumber) === String(orderId) || String(o.gatewayOrderId) === String(orderId),
        );
        if (match) {
          upsertOrder({
            ...match,
            paymentStatus: 'paid',
            fulfillmentStatus: match.fulfillmentStatus === 'pending' ? 'confirmed' : match.fulfillmentStatus,
          });
        }
      }
      res.json({ received: true });
      return;
    }

    res.status(404).json({ error: 'Unknown payment webhook provider.' });
  });

  // =========================================================================
  // 3. PUBLIC ORDER LOGGING (EXPORT QUOTES) & ORDER TRACKING + ENQUIRIES
  // =========================================================================
  app.post('/api/orders', (req, res) => {
    const order = req.body;
    if (!order || typeof order !== 'object' || !Array.isArray(order.items) || order.items.length === 0) {
      res.status(400).json({ error: 'Invalid order payload.' });
      return;
    }
    const safeOrder: Record<string, unknown> = {
      ...order,
      orderNumber: typeof order.orderNumber === 'string' && order.orderNumber.trim() ? order.orderNumber.trim() : generateOrderNumber(),
      createdAt: order.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      fulfillmentStatus: order.fulfillmentStatus || 'pending',
      paymentStatus: order.paymentStatus || (order.status === 'export_enquiry_logged' ? 'pending' : 'sandbox_paid'),
    };
    upsertOrder(safeOrder);
    res.status(201).json({ order: safeOrder });
  });

  app.get('/api/orders/:orderNumber', (req, res) => {
    const num = String(req.params.orderNumber || '').trim().toUpperCase();
    const found = storeState.orders.find((o) => String(o.orderNumber).toUpperCase() === num);
    if (!found) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    // Return tracking summary without exposing unnecessary internal admin notes
    res.json({
      orderNumber: found.orderNumber,
      status: found.status,
      fulfillmentStatus: found.fulfillmentStatus || 'pending',
      paymentStatus: found.paymentStatus || 'pending',
      courierName: found.courierName || null,
      trackingNumber: found.trackingNumber || null,
      updatedAt: found.updatedAt || found.createdAt,
    });
  });

  app.post('/api/enquiries', (req, res) => {
    const body = req.body || {};
    const payload = body.payload || body;
    if (!payload || !payload.name || !payload.email || !payload.message) {
      res.status(400).json({ error: 'Name, email, and enquiry message are required.' });
      return;
    }
    const type =
      payload.type === 'international' || payload.type === 'wholesale' ? payload.type : 'general';
    const prefix = type === 'international' ? 'MKT-EXP' : type === 'wholesale' ? 'MKT-WHL' : 'MKT-INQ';
    const referenceId =
      typeof body.referenceId === 'string' && body.referenceId.trim()
        ? body.referenceId.trim()
        : `${prefix}-${new Date().getFullYear()}-${crypto.randomInt(1000, 9999)}`;

    const record = {
      referenceId,
      submittedAt: body.submittedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      type,
      status: 'new' as EnquiryStatusValue,
      adminNotes: '',
      payload,
    };
    storeState.enquiries.unshift(record);
    if (storeState.enquiries.length > 200) {
      storeState.enquiries = storeState.enquiries.slice(0, 200);
    }
    persistState();
    res.status(201).json({ enquiry: record });
  });

  // =========================================================================
  // 4. PROTECTED ADMIN MANAGEMENT ROUTES
  // =========================================================================
  app.get('/api/admin/orders', requireAdmin, (_req, res) => {
    res.json({ orders: storeState.orders });
  });

  app.patch('/api/admin/orders/:orderNumber/fulfillment', requireAdmin, (req, res) => {
    const orderNumber = String(req.params.orderNumber || '').trim();
    const idx = storeState.orders.findIndex((o) => String(o.orderNumber) === orderNumber);
    if (idx < 0) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    const patch: Record<string, unknown> = { updatedAt: new Date().toISOString() };
    if (typeof req.body?.fulfillmentStatus === 'string') {
      const nextStatus = req.body.fulfillmentStatus as FulfillmentStatusValue;
      if (!VALID_FULFILLMENT_STATUSES.includes(nextStatus)) {
        res.status(400).json({ error: 'Invalid fulfillment status.' });
        return;
      }
      patch.fulfillmentStatus = nextStatus;
    }
    if (typeof req.body?.paymentStatus === 'string') {
      const nextPay = req.body.paymentStatus as PaymentStatusValue;
      if (!VALID_PAYMENT_STATUSES.includes(nextPay)) {
        res.status(400).json({ error: 'Invalid payment status.' });
        return;
      }
      patch.paymentStatus = nextPay;
    }
    if (typeof req.body?.courierName === 'string') {
      patch.courierName = req.body.courierName.trim().slice(0, 100);
    }
    if (typeof req.body?.trackingNumber === 'string') {
      patch.trackingNumber = req.body.trackingNumber.trim().slice(0, 120);
    }
    if (typeof req.body?.fulfillmentNotes === 'string') {
      patch.fulfillmentNotes = req.body.fulfillmentNotes.trim().slice(0, 600);
    }

    storeState.orders[idx] = { ...storeState.orders[idx], ...patch };
    persistState();
    res.json({ order: storeState.orders[idx] });
  });

  app.get('/api/admin/enquiries', requireAdmin, (_req, res) => {
    res.json({ enquiries: storeState.enquiries });
  });

  app.patch('/api/admin/enquiries/:referenceId', requireAdmin, (req, res) => {
    const refId = String(req.params.referenceId || '').trim();
    const idx = storeState.enquiries.findIndex((e) => String(e.referenceId) === refId);
    if (idx < 0) {
      res.status(404).json({ error: 'Enquiry not found.' });
      return;
    }
    const patch: Record<string, unknown> = { updatedAt: new Date().toISOString() };
    if (typeof req.body?.status === 'string') {
      const nextStatus = req.body.status as EnquiryStatusValue;
      if (!VALID_ENQUIRY_STATUSES.includes(nextStatus)) {
        res.status(400).json({ error: 'Invalid enquiry status.' });
        return;
      }
      patch.status = nextStatus;
    }
    if (typeof req.body?.adminNotes === 'string') {
      patch.adminNotes = req.body.adminNotes.trim().slice(0, 600);
    }
    storeState.enquiries[idx] = { ...storeState.enquiries[idx], ...patch };
    persistState();
    res.json({ enquiry: storeState.enquiries[idx] });
  });

  app.patch('/api/admin/gateway-settings', requireAdmin, (req, res) => {
    const preferred = req.body?.preferredProvider;
    if (preferred && ['auto', 'razorpay', 'stripe', 'cashfree'].includes(preferred)) {
      storeState.gatewayPrefs.preferredProvider = preferred;
    }
    if (req.body?.enabledMethods && typeof req.body.enabledMethods === 'object') {
      const keys: PaymentMethodKey[] = [
        'upi',
        'card',
        'netbanking',
        'international_card',
        'bank_transfer',
      ];
      for (const k of keys) {
        if (typeof req.body.enabledMethods[k] === 'boolean') {
          storeState.gatewayPrefs.enabledMethods[k] = req.body.enabledMethods[k];
        }
      }
    }
    persistState();
    res.json(detectGatewayConfig());
  });

  // =========================================================================
  // 5. VITE DEV MIDDLEWARE OR PRODUCTION STATIC SERVING
  // =========================================================================
  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MK Traders server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start MK Traders server:', err);
  process.exit(1);
});

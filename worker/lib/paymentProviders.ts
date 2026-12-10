import {
  CURRENCY_SPECS,
  PROVIDER_CURRENCY_CAPABILITY,
  convertInrMajorToCurrencyMinor,
  formatMinorUnitsDecimal,
  isCurrencySupportedByProvider,
  isDomesticIndiaCountry,
  isSupportedCurrency,
  majorToMinorUnits,
  type PaymentProviderKey,
  type SupportedCurrencyCode,
} from '../../src/config/currency';
import {
  detectCashfreeCredentials,
  detectPayPalCredentials,
  detectRazorpayCredentials,
  detectStripeCredentials,
  evaluateProviderForPaymentMode,
  isFlagEnabled,
  resolvePaymentModePolicy,
  type EvaluatedProviderAccess,
  type PaymentModePolicy,
} from './env';
import { resolveFxRateForCurrency, type ResolvedFxRate } from './fxRates';
import type {
  Env,
  PaymentMethodKey,
  ProviderCredentialEnvironment,
} from '../types';

export {
  detectCashfreeCredentials,
  detectPayPalCredentials,
  detectRazorpayCredentials,
  detectStripeCredentials,
  evaluateProviderForPaymentMode,
  resolvePaymentModePolicy,
};

export interface ResolvedProviderCapabilities {
  policy: PaymentModePolicy;
  razorpayConfigured: boolean;
  razorpayAvailable: boolean;
  razorpayEnvironment: ProviderCredentialEnvironment;
  razorpayAccess: EvaluatedProviderAccess;
  razorpayKeyId: string | null;
  razorpayInternationalEnabled: boolean;
  razorpayCurrencies: SupportedCurrencyCode[];
  razorpayEnabledNetworks: string[];
  paypalConfigured: boolean;
  paypalAvailable: boolean;
  paypalEnvironment: ProviderCredentialEnvironment;
  paypalAccess: EvaluatedProviderAccess;
  paypalClientId: string | null;
  paypalEnv: 'sandbox' | 'live';
  paypalCurrencies: SupportedCurrencyCode[];
  stripeConfigured: boolean;
  stripeAvailable: boolean;
  stripeEnvironment: ProviderCredentialEnvironment;
  stripeAccess: EvaluatedProviderAccess;
  stripePublishableKey: string | null;
  stripeIndiaEligible: boolean;
  stripeActive: boolean;
  cashfreeConfigured: boolean;
  cashfreeAvailable: boolean;
  cashfreeEnvironment: ProviderCredentialEnvironment;
  cashfreeAccess: EvaluatedProviderAccess;
  cashfreeEnv: 'sandbox' | 'production';
  applePayEnabled: boolean;
  googlePayEnabled: boolean;
}

function parseCurrencyAllowlist(
  raw: string | undefined,
  provider: PaymentProviderKey,
  defaultList: SupportedCurrencyCode[],
): SupportedCurrencyCode[] {
  if (!raw || !raw.trim()) return defaultList;
  const parsed = raw
    .split(',')
    .map((part) => part.trim().toUpperCase())
    .filter((code): code is SupportedCurrencyCode =>
      isSupportedCurrency(code) && isCurrencySupportedByProvider(provider, code),
    );
  return parsed.length > 0 ? Array.from(new Set(parsed)) : defaultList;
}

/**
 * Computes genuine server-side payment capabilities strictly from validated credentials,
 * environment prefixes, PAYMENT_MODE policy, and explicit merchant activation flags.
 * Never falsely advertises unconfigured, invalid, or mode-mismatched methods.
 */
export function resolveProviderCapabilities(env: Env): ResolvedProviderCapabilities {
  const policy = resolvePaymentModePolicy(env);

  const rzpCred = detectRazorpayCredentials(env);
  const razorpayAccess = evaluateProviderForPaymentMode('Razorpay', rzpCred, policy);
  const razorpayAvailable = razorpayAccess.available;
  const razorpayInternationalEnabled =
    razorpayAvailable && isFlagEnabled(env.RAZORPAY_INTERNATIONAL_ENABLED);

  const defaultRazorpayIntl: SupportedCurrencyCode[] = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'];
  const razorpayCurrencies: SupportedCurrencyCode[] = razorpayInternationalEnabled
    ? parseCurrencyAllowlist(env.RAZORPAY_SUPPORTED_CURRENCIES, 'razorpay', defaultRazorpayIntl)
    : ['INR'];

  const razorpayEnabledNetworks = (env.RAZORPAY_ENABLED_NETWORKS || 'Visa,Mastercard,RuPay')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const paypalCred = detectPayPalCredentials(env);
  const paypalAccess = evaluateProviderForPaymentMode('PayPal', paypalCred, policy);
  const paypalAvailable = paypalAccess.available;
  const defaultPaypalCurrencies: SupportedCurrencyCode[] = ['USD', 'EUR', 'GBP', 'SGD', 'AUD', 'CAD'];
  const paypalCurrencies = paypalAvailable
    ? parseCurrencyAllowlist(env.PAYPAL_SUPPORTED_CURRENCIES, 'paypal', defaultPaypalCurrencies)
    : [];

  const stripeCred = detectStripeCredentials(env);
  const stripeAccess = evaluateProviderForPaymentMode('Stripe', stripeCred, policy);
  const stripeIndiaEligible = isFlagEnabled(env.STRIPE_INDIA_ELIGIBLE);
  const stripeActive = stripeAccess.available && stripeIndiaEligible;

  const cashfreeCred = detectCashfreeCredentials(env);
  const cashfreeAccess = evaluateProviderForPaymentMode('Cashfree', cashfreeCred, policy);
  const cashfreeAvailable = cashfreeAccess.available;

  // Apple Pay & Google Pay require verified merchant + domain + active provider capability
  const applePayEnabled =
    isFlagEnabled(env.APPLE_PAY_ENABLED) && (razorpayInternationalEnabled || stripeActive);
  const googlePayEnabled =
    isFlagEnabled(env.GOOGLE_PAY_ENABLED) && (razorpayInternationalEnabled || stripeActive);

  return {
    policy,
    razorpayConfigured: razorpayAvailable,
    razorpayAvailable,
    razorpayEnvironment: rzpCred.environment,
    razorpayAccess,
    razorpayKeyId: razorpayAvailable ? rzpCred.keyId : null,
    razorpayInternationalEnabled,
    razorpayCurrencies,
    razorpayEnabledNetworks,
    paypalConfigured: paypalAvailable,
    paypalAvailable,
    paypalEnvironment: paypalCred.environment,
    paypalAccess,
    paypalClientId: paypalAvailable ? paypalCred.clientId : null,
    paypalEnv: paypalCred.paypalEnv,
    paypalCurrencies,
    stripeConfigured: stripeAccess.available,
    stripeAvailable: stripeAccess.available,
    stripeEnvironment: stripeCred.environment,
    stripeAccess,
    stripePublishableKey: stripeActive ? stripeCred.publishableKey : null,
    stripeIndiaEligible,
    stripeActive,
    cashfreeConfigured: cashfreeAvailable,
    cashfreeAvailable,
    cashfreeEnvironment: cashfreeCred.environment,
    cashfreeAccess,
    cashfreeEnv: cashfreeCred.cashfreeEnv,
    applePayEnabled,
    googlePayEnabled,
  };
}

export interface ServerCurrencyResolution {
  ok: true;
  catalogCurrency: 'INR';
  paymentCurrency: SupportedCurrencyCode;
  providerCurrency: SupportedCurrencyCode;
  providerAmountSubunits: number;
  settlementCurrency: 'INR';
  settlementAmountSubunits: number;
  fxQuote: ResolvedFxRate;
}

export interface ServerCurrencyResolutionError {
  ok: false;
  status: number;
  code: string;
  error: string;
}

/**
 * Authoritatively resolves the exact payment currency, provider currency, integer minor-unit
 * amount, and FX metadata for an order. Rejects unsupported currencies, provider/currency
 * mismatches, and missing merchant activations — NEVER silently charges INR when foreign
 * currency was promised (or vice versa).
 */
export async function resolveServerPaymentCurrency(params: {
  env: Env;
  provider: PaymentProviderKey | 'sandbox';
  method: PaymentMethodKey;
  customerCountry: string;
  requestedCurrencyRaw: unknown;
  totalInrMajor: number;
}): Promise<ServerCurrencyResolution | ServerCurrencyResolutionError> {
  const { env, provider, method, customerCountry, requestedCurrencyRaw, totalInrMajor } = params;
  const isDomestic = isDomesticIndiaCountry(customerCountry);

  // 1. Validate requested currency strictly (reject unknown/tampered codes)
  let requestedCurrency: SupportedCurrencyCode = 'INR';
  if (requestedCurrencyRaw !== undefined && requestedCurrencyRaw !== null && requestedCurrencyRaw !== '') {
    if (typeof requestedCurrencyRaw !== 'string' || !isSupportedCurrency(requestedCurrencyRaw)) {
      return {
        ok: false,
        status: 400,
        code: 'UNSUPPORTED_CURRENCY',
        error: `Unsupported currency "${String(requestedCurrencyRaw)}". Please choose a supported checkout currency.`,
      };
    }
    requestedCurrency = requestedCurrencyRaw.trim().toUpperCase() as SupportedCurrencyCode;
  }

  // 2. Domestic India UPI / Netbanking / COD MUST transact in INR
  if (method === 'cod' || method === 'upi' || method === 'netbanking') {
    if (!isDomestic) {
      return {
        ok: false,
        status: 400,
        code: 'DOMESTIC_ONLY_PAYMENT_METHOD',
        error: `${method.toUpperCase()} is available for domestic Indian orders only.`,
      };
    }
    if (requestedCurrency !== 'INR') {
      return {
        ok: false,
        status: 400,
        code: 'CURRENCY_METHOD_MISMATCH',
        error: `${method.toUpperCase()} payments must be processed in INR.`,
      };
    }
  }

  const caps = resolveProviderCapabilities(env);

  // 3. Provider-currency compatibility checks
  if (provider === 'paypal') {
    if (!caps.paypalConfigured) {
      return {
        ok: false,
        status: 503,
        code: 'PAYPAL_NOT_CONFIGURED',
        error: 'PayPal checkout is not configured yet. Please select another payment method.',
      };
    }
    if (requestedCurrency === 'INR') {
      return {
        ok: false,
        status: 400,
        code: 'PROVIDER_CURRENCY_MISMATCH',
        error:
          'PayPal for Indian export merchants supports foreign currencies (such as USD, EUR, GBP) and does not process domestic INR transactions.',
      };
    }
    if (
      !isCurrencySupportedByProvider('paypal', requestedCurrency) ||
      !caps.paypalCurrencies.includes(requestedCurrency)
    ) {
      return {
        ok: false,
        status: 400,
        code: 'PROVIDER_CURRENCY_MISMATCH',
        error: `PayPal is not enabled for ${requestedCurrency}. Supported PayPal currencies: ${caps.paypalCurrencies.join(', ')}.`,
      };
    }
  } else if (provider === 'razorpay') {
    if (!isCurrencySupportedByProvider('razorpay', requestedCurrency)) {
      return {
        ok: false,
        status: 400,
        code: 'PROVIDER_CURRENCY_MISMATCH',
        error: `Razorpay does not support currency ${requestedCurrency}.`,
      };
    }
    if (requestedCurrency !== 'INR') {
      if (!caps.razorpayInternationalEnabled) {
        return {
          ok: false,
          status: 400,
          code: 'INTERNATIONAL_CURRENCY_NOT_ACTIVATED',
          error:
            `Foreign-currency card settlement in ${requestedCurrency} requires Razorpay International activation. Switch to INR or request an International SWIFT / Proforma Invoice.`,
        };
      }
      if (!caps.razorpayCurrencies.includes(requestedCurrency)) {
        return {
          ok: false,
          status: 400,
          code: 'PROVIDER_CURRENCY_MISMATCH',
          error: `Currency ${requestedCurrency} is not in the active Razorpay international currency allowlist (${caps.razorpayCurrencies.join(', ')}).`,
        };
      }
    }
  } else if (provider === 'stripe') {
    if (!caps.stripeActive) {
      return {
        ok: false,
        status: 503,
        code: 'STRIPE_NOT_ELIGIBLE',
        error: 'Stripe is currently disabled pending Indian merchant eligibility confirmation.',
      };
    }
    if (!isCurrencySupportedByProvider('stripe', requestedCurrency)) {
      return {
        ok: false,
        status: 400,
        code: 'PROVIDER_CURRENCY_MISMATCH',
        error: `Stripe does not support currency ${requestedCurrency}.`,
      };
    }
  } else if (provider === 'cashfree') {
    if (requestedCurrency !== 'INR') {
      return {
        ok: false,
        status: 400,
        code: 'PROVIDER_CURRENCY_MISMATCH',
        error: 'Cashfree checkout supports INR only.',
      };
    }
  } else if (provider === 'bank_transfer') {
    if (!isCurrencySupportedByProvider('bank_transfer', requestedCurrency)) {
      return {
        ok: false,
        status: 400,
        code: 'PROVIDER_CURRENCY_MISMATCH',
        error: `Bank transfer / SWIFT invoice is not enabled for ${requestedCurrency}.`,
      };
    }
  } else if (provider === 'cod') {
    if (requestedCurrency !== 'INR') {
      return {
        ok: false,
        status: 400,
        code: 'PROVIDER_CURRENCY_MISMATCH',
        error: 'Cash on Delivery is available in INR only.',
      };
    }
  }

  // 4. Resolve authoritative server-side FX rate & convert using integer minor-unit math
  const fxResult = await resolveFxRateForCurrency(env, requestedCurrency, { isIndicative: false });
  if (!fxResult.ok) {
    return {
      ok: false,
      status: 503,
      code: fxResult.code,
      error: fxResult.error,
    };
  }

  const settlementAmountSubunits = majorToMinorUnits(totalInrMajor, 'INR');
  const providerAmountSubunits =
    requestedCurrency === 'INR'
      ? settlementAmountSubunits
      : convertInrMajorToCurrencyMinor(totalInrMajor, requestedCurrency, fxResult.quote.rate);

  const spec = CURRENCY_SPECS[requestedCurrency];
  if (providerAmountSubunits < spec.minOrderMinorUnits) {
    return {
      ok: false,
      status: 400,
      code: 'AMOUNT_BELOW_CURRENCY_MINIMUM',
      error: `Order total is below the minimum payable threshold for ${requestedCurrency}.`,
    };
  }

  return {
    ok: true,
    catalogCurrency: 'INR',
    paymentCurrency: requestedCurrency,
    providerCurrency: requestedCurrency,
    providerAmountSubunits,
    settlementCurrency: 'INR',
    settlementAmountSubunits,
    fxQuote: fxResult.quote,
  };
}

// =============================================================================
// PAYPAL ORDERS V2 / CAPTURES / WEBHOOKS / REFUNDS SERVER CLIENT
// =============================================================================

export function getPayPalApiBase(env: Env): string {
  return (env.PAYPAL_ENV || '').trim().toLowerCase() === 'live'
    ? 'https://api-m.paypal.com'
    : 'https://api-m.sandbox.paypal.com';
}

export async function getPayPalAccessToken(env: Env): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
  const clientId = env.PAYPAL_CLIENT_ID?.trim();
  const clientSecret = env.PAYPAL_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return { ok: false, error: 'PayPal credentials are not configured.' };
  }

  const basic = btoa(`${clientId}:${clientSecret}`);
  const res = await fetch(`${getPayPalApiBase(env)}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });

  if (!res.ok) {
    return { ok: false, error: `PayPal OAuth token request failed (${res.status}).` };
  }

  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) {
    return { ok: false, error: 'PayPal OAuth response omitted access_token.' };
  }
  return { ok: true, token: data.access_token };
}

export async function createPayPalOrder(params: {
  env: Env;
  orderNumber: string;
  currency: SupportedCurrencyCode;
  amountSubunits: number;
  returnUrl: string;
  cancelUrl: string;
  idempotencyKey?: string;
}): Promise<
  | { ok: true; gatewayOrderId: string; approveUrl: string | null; status: string }
  | { ok: false; error: string }
> {
  const auth = await getPayPalAccessToken(params.env);
  if (!auth.ok) return auth;

  const formattedValue = formatMinorUnitsDecimal(params.amountSubunits, params.currency);

  const res = await fetch(`${getPayPalApiBase(params.env)}/v2/checkout/orders`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${auth.token}`,
      'Content-Type': 'application/json',
      ...(params.idempotencyKey ? { 'PayPal-Request-Id': params.idempotencyKey.slice(0, 108) } : {}),
    },
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: params.orderNumber,
          custom_id: params.orderNumber,
          description: `MK Traders Order ${params.orderNumber}`,
          amount: {
            currency_code: params.currency,
            value: formattedValue,
          },
        },
      ],
      application_context: {
        brand_name: 'MK Traders',
        shipping_preference: 'NO_SHIPPING',
        user_action: 'PAY_NOW',
        return_url: params.returnUrl,
        cancel_url: params.cancelUrl,
      },
    }),
  });

  if (!res.ok) {
    return { ok: false, error: `PayPal order creation failed (${res.status}).` };
  }

  const payload = (await res.json()) as {
    id?: string;
    status?: string;
    links?: Array<{ rel?: string; href?: string }>;
  };
  if (!payload.id) {
    return { ok: false, error: 'PayPal order response missing order ID.' };
  }

  const approveLink = payload.links?.find((l) => l.rel === 'approve' || l.rel === 'payer-action')?.href || null;

  return {
    ok: true,
    gatewayOrderId: payload.id,
    approveUrl: approveLink,
    status: payload.status || 'CREATED',
  };
}

export async function capturePayPalOrder(params: {
  env: Env;
  paypalOrderId: string;
  idempotencyKey?: string;
}): Promise<
  | {
      ok: true;
      captureId: string;
      status: string;
      currency: string;
      amountValue: string;
      customId: string | null;
    }
  | { ok: false; error: string }
> {
  const auth = await getPayPalAccessToken(params.env);
  if (!auth.ok) return auth;

  const res = await fetch(
    `${getPayPalApiBase(params.env)}/v2/checkout/orders/${encodeURIComponent(params.paypalOrderId)}/capture`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json',
        ...(params.idempotencyKey ? { 'PayPal-Request-Id': params.idempotencyKey.slice(0, 108) } : {}),
      },
    },
  );

  if (!res.ok) {
    return { ok: false, error: `PayPal capture request failed (${res.status}).` };
  }

  const data = (await res.json()) as {
    status?: string;
    purchase_units?: Array<{
      custom_id?: string;
      payments?: {
        captures?: Array<{
          id?: string;
          status?: string;
          amount?: { currency_code?: string; value?: string };
        }>;
      };
    }>;
  };

  const unit = data.purchase_units?.[0];
  const capture = unit?.payments?.captures?.[0];
  if (!capture?.id || !capture.amount?.currency_code || !capture.amount?.value) {
    return { ok: false, error: 'PayPal capture payload missing capture details.' };
  }

  return {
    ok: true,
    captureId: capture.id,
    status: capture.status || data.status || 'UNKNOWN',
    currency: capture.amount.currency_code.toUpperCase(),
    amountValue: capture.amount.value,
    customId: unit?.custom_id || null,
  };
}

export async function verifyPayPalWebhookSignature(params: {
  env: Env;
  request: Request;
  rawBody: string;
}): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const webhookId = params.env.PAYPAL_WEBHOOK_ID?.trim();
  if (!webhookId) {
    return {
      ok: false,
      status: 503,
      error: 'PAYPAL_WEBHOOK_ID is not configured on this environment.',
    };
  }

  const transmissionId = params.request.headers.get('paypal-transmission-id') || '';
  const transmissionTime = params.request.headers.get('paypal-transmission-time') || '';
  const certUrl = params.request.headers.get('paypal-cert-url') || '';
  const authAlgo = params.request.headers.get('paypal-auth-algo') || '';
  const transmissionSig = params.request.headers.get('paypal-transmission-sig') || '';

  if (!transmissionId || !transmissionTime || !certUrl || !authAlgo || !transmissionSig) {
    return {
      ok: false,
      status: 400,
      error: 'Missing required PayPal webhook signature headers.',
    };
  }

  // Phase 9: Enforce strict HTTPS PayPal cert URL host allowlist to prevent spoofed cert URLs / SSRF
  let parsedCertUrl: URL;
  try {
    parsedCertUrl = new URL(certUrl);
  } catch {
    return {
      ok: false,
      status: 401,
      error: 'Invalid PayPal webhook certificate URL.',
    };
  }
  const certHost = parsedCertUrl.hostname.toLowerCase();
  if (
    parsedCertUrl.protocol !== 'https:' ||
    parsedCertUrl.username ||
    parsedCertUrl.password ||
    (certHost !== 'paypal.com' && !certHost.endsWith('.paypal.com'))
  ) {
    return {
      ok: false,
      status: 401,
      error: 'Untrusted PayPal webhook certificate URL host.',
    };
  }

  // Phase 9: Enforce ISO-8601 transmission timestamp within 5-minute replay tolerance window
  const transmissionMs = Date.parse(transmissionTime);
  if (!Number.isFinite(transmissionMs) || Math.abs(Date.now() - transmissionMs) > 300_000) {
    return {
      ok: false,
      status: 401,
      error: 'PayPal webhook timestamp is invalid or outside the allowed 5-minute replay window.',
    };
  }

  let webhookEvent: unknown;
  try {
    webhookEvent = JSON.parse(params.rawBody);
  } catch {
    return { ok: false, status: 400, error: 'Invalid PayPal webhook JSON body.' };
  }

  const auth = await getPayPalAccessToken(params.env);
  if (!auth.ok) {
    return { ok: false, status: 502, error: auth.error };
  }

  let verifyRes: Response;
  try {
    verifyRes = await fetch(
      `${getPayPalApiBase(params.env)}/v1/notifications/verify-webhook-signature`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          auth_algo: authAlgo,
          cert_url: certUrl,
          transmission_id: transmissionId,
          transmission_sig: transmissionSig,
          transmission_time: transmissionTime,
          webhook_id: webhookId,
          webhook_event: webhookEvent,
        }),
      },
    );
  } catch {
    return {
      ok: false,
      status: 502,
      error: 'PayPal webhook signature verification service unavailable.',
    };
  }

  if (!verifyRes.ok) {
    return {
      ok: false,
      status: 401,
      error: 'PayPal webhook signature verification request failed.',
    };
  }

  let verifyData: { verification_status?: string };
  try {
    verifyData = (await verifyRes.json()) as { verification_status?: string };
  } catch {
    return {
      ok: false,
      status: 502,
      error: 'Invalid response from PayPal webhook verification service.',
    };
  }
  if (verifyData.verification_status !== 'SUCCESS') {
    return {
      ok: false,
      status: 401,
      error: 'Invalid PayPal webhook signature.',
    };
  }

  return { ok: true };
}

export async function refundPayPalCapture(params: {
  env: Env;
  captureId: string;
  currency: SupportedCurrencyCode;
  amountSubunits: number;
  noteToPayer?: string;
  idempotencyKey?: string;
}): Promise<{ ok: true; refundId: string; status: string } | { ok: false; error: string }> {
  const auth = await getPayPalAccessToken(params.env);
  if (!auth.ok) return auth;

  const formattedValue = formatMinorUnitsDecimal(params.amountSubunits, params.currency);
  const res = await fetch(
    `${getPayPalApiBase(params.env)}/v2/payments/captures/${encodeURIComponent(params.captureId)}/refund`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json',
        ...(params.idempotencyKey ? { 'PayPal-Request-Id': params.idempotencyKey.slice(0, 108) } : {}),
      },
      body: JSON.stringify({
        amount: {
          currency_code: params.currency,
          value: formattedValue,
        },
        ...(params.noteToPayer ? { note_to_payer: params.noteToPayer.slice(0, 255) } : {}),
      }),
    },
  );

  if (!res.ok) {
    return { ok: false, error: `PayPal refund request failed (${res.status}).` };
  }

  const data = (await res.json()) as { id?: string; status?: string };
  if (!data.id) {
    return { ok: false, error: 'PayPal refund response missing refund ID.' };
  }

  return {
    ok: true,
    refundId: data.id,
    status: data.status || 'COMPLETED',
  };
}

export function getEnabledProviderCurrenciesSummary(env: Env): {
  allSupported: SupportedCurrencyCode[];
  internationalCurrencies: SupportedCurrencyCode[];
} {
  const caps = resolveProviderCapabilities(env);
  const set = new Set<SupportedCurrencyCode>(['INR']);
  const intlSet = new Set<SupportedCurrencyCode>();

  for (const c of caps.razorpayCurrencies) {
    set.add(c);
    if (c !== 'INR') intlSet.add(c);
  }
  for (const c of caps.paypalCurrencies) {
    set.add(c);
    if (c !== 'INR') intlSet.add(c);
  }
  for (const c of PROVIDER_CURRENCY_CAPABILITY.bank_transfer) {
    set.add(c);
    if (c !== 'INR') intlSet.add(c);
  }

  return {
    allSupported: Array.from(set),
    internationalCurrencies: Array.from(intlSet),
  };
}

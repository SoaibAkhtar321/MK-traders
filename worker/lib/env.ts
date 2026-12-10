import { resolveAppEnvValue } from './appEnv';
import { jsonError } from './http';
import type {
  Env,
  PaymentEnvironmentStatus,
  PaymentModeSetting,
  ProviderCredentialEnvironment,
} from '../types';

export interface ProviderCredentialDetection {
  configured: boolean;
  environment: ProviderCredentialEnvironment;
  error: string | null;
}

export interface RazorpayCredentialDetection extends ProviderCredentialDetection {
  keyId: string | null;
}

export interface StripeCredentialDetection extends ProviderCredentialDetection {
  publishableKey: string | null;
}

export interface PayPalCredentialDetection extends ProviderCredentialDetection {
  clientId: string | null;
  paypalEnv: 'sandbox' | 'live';
}

export interface CashfreeCredentialDetection extends ProviderCredentialDetection {
  cashfreeEnv: 'sandbox' | 'production';
}

export interface PaymentModePolicy {
  appEnv: 'production' | 'staging' | 'development';
  isProduction: boolean;
  rawValue: string | null;
  explicit: boolean;
  paymentMode: PaymentModeSetting;
  valid: boolean;
  blocksOnlinePayments: boolean;
  error: string | null;
  code: string | null;
}

export interface EvaluatedProviderAccess {
  configured: boolean;
  available: boolean;
  environment: ProviderCredentialEnvironment;
  liveEnabled: boolean;
  testEnabled: boolean;
  error: string | null;
  code: string | null;
}

export interface EnvValidationReport {
  environment: 'production' | 'staging' | 'development';
  isProduction: boolean;
  ready: boolean;
  paymentMode: PaymentModeSetting;
  paymentEnvironment: PaymentEnvironmentStatus;
  livePaymentsEnabled: boolean;
  testCheckoutAllowed: boolean;
  paymentConfigError: string | null;
  providerEnvironments: {
    razorpay: ProviderCredentialEnvironment;
    paypal: ProviderCredentialEnvironment;
    stripe: ProviderCredentialEnvironment;
    cashfree: ProviderCredentialEnvironment;
  };
  missingRequired: string[];
  warnings: string[];
  configured: {
    supabase: boolean;
    sessionSecret: boolean;
    turnstile: boolean;
    appUrl: boolean;
    r2Binding: boolean;
    r2PublicBaseUrl: boolean;
    r2Activated: boolean;
    email: boolean;
    razorpay: boolean;
    razorpayInternational: boolean;
    paypal: boolean;
    stripe: boolean;
    stripeIndiaEligible: boolean;
    cashfree: boolean;
    applePay: boolean;
    googlePay: boolean;
    shiprocket: boolean;
    adminMfaEnforced: boolean;
    webPush: boolean;
  };
}

export function isFlagEnabled(value: string | undefined): boolean {
  const normalized = (value || '').trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

export function resolveAppEnv(env: Env): 'production' | 'staging' | 'development' {
  // Fail closed: missing/unrecognised APP_ENV resolves to production, never development.
  return resolveAppEnvValue(env.APP_ENV).env;
}

/** Non-null when APP_ENV is missing or unrecognised (the Worker then runs with production rules). */
export function getAppEnvConfigError(env: Env): string | null {
  return resolveAppEnvValue(env.APP_ENV).valid
    ? null
    : 'APP_ENV is missing or not one of development, staging, preview, production.';
}

export function isProductionEnv(env: Env): boolean {
  return resolveAppEnv(env) === 'production';
}

export function isStrictRuntimeEnv(env: Env): boolean {
  const appEnv = resolveAppEnv(env);
  return appEnv === 'production' || appEnv === 'staging';
}

export function isAdminMfaEnforced(env: Env): boolean {
  // Production always requires AAL2 TOTP MFA for administrator access; env flags cannot disable it.
  if (isProductionEnv(env)) return true;
  const explicit = (env.REQUIRE_ADMIN_MFA || '').trim().toLowerCase();
  if (explicit === 'true' || explicit === '1') return true;
  if (explicit === 'false' || explicit === '0') return false;
  // Staging enforces MFA unless explicitly (and visibly) opted out; development stays relaxed.
  return resolveAppEnv(env) === 'staging';
}

/**
 * Inspects Razorpay credentials strictly by key prefix (`rzp_test_` vs `rzp_live_`)
 * and verifies both key ID and secret are configured. Never returns or logs secrets.
 */
export function detectRazorpayCredentials(env: Env): RazorpayCredentialDetection {
  const keyId = env.RAZORPAY_KEY_ID?.trim() || '';
  const secret = env.RAZORPAY_KEY_SECRET?.trim() || '';

  if (!keyId && !secret) {
    return { configured: false, environment: 'unconfigured', keyId: null, error: null };
  }
  if (!keyId || !secret) {
    return {
      configured: false,
      environment: 'invalid',
      keyId: null,
      error: 'Razorpay requires both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.',
    };
  }
  if (keyId.startsWith('rzp_live_') && keyId.length > 'rzp_live_'.length) {
    return { configured: true, environment: 'live', keyId, error: null };
  }
  if (keyId.startsWith('rzp_test_') && keyId.length > 'rzp_test_'.length) {
    return { configured: true, environment: 'test', keyId, error: null };
  }
  return {
    configured: false,
    environment: 'invalid',
    keyId: null,
    error: 'RAZORPAY_KEY_ID must begin with "rzp_test_" or "rzp_live_".',
  };
}

/**
 * Inspects Stripe credentials by matching `pk_test_`/`sk_test_` or `pk_live_`/`sk_live_`
 * prefixes. Rejects missing pairs, unknown prefixes, or mixed test/live pairs.
 */
export function detectStripeCredentials(env: Env): StripeCredentialDetection {
  const pub = env.STRIPE_PUBLISHABLE_KEY?.trim() || '';
  const sec = env.STRIPE_SECRET_KEY?.trim() || '';

  if (!pub && !sec) {
    return { configured: false, environment: 'unconfigured', publishableKey: null, error: null };
  }
  if (!pub || !sec) {
    return {
      configured: false,
      environment: 'invalid',
      publishableKey: null,
      error: 'Stripe requires both STRIPE_PUBLISHABLE_KEY and STRIPE_SECRET_KEY.',
    };
  }

  const pubLive = pub.startsWith('pk_live_') && pub.length > 'pk_live_'.length;
  const pubTest = pub.startsWith('pk_test_') && pub.length > 'pk_test_'.length;
  const secLive = sec.startsWith('sk_live_') && sec.length > 'sk_live_'.length;
  const secTest = sec.startsWith('sk_test_') && sec.length > 'sk_test_'.length;

  if (pubLive && secLive) {
    return { configured: true, environment: 'live', publishableKey: pub, error: null };
  }
  if (pubTest && secTest) {
    return { configured: true, environment: 'test', publishableKey: pub, error: null };
  }
  if ((pubLive && secTest) || (pubTest && secLive)) {
    return {
      configured: false,
      environment: 'invalid',
      publishableKey: null,
      error: 'Stripe publishable and secret keys must both be test keys or both be live keys.',
    };
  }
  return {
    configured: false,
    environment: 'invalid',
    publishableKey: null,
    error: 'Stripe keys must use pk_test_/sk_test_ or pk_live_/sk_live_ prefixes.',
  };
}

/**
 * Inspects PayPal credentials and explicit PAYPAL_ENV (`sandbox` vs `live`).
 */
export function detectPayPalCredentials(env: Env): PayPalCredentialDetection {
  const clientId = env.PAYPAL_CLIENT_ID?.trim() || '';
  const secret = env.PAYPAL_CLIENT_SECRET?.trim() || '';
  const rawEnv = (env.PAYPAL_ENV || 'sandbox').trim().toLowerCase();
  const normalizedEnv: 'sandbox' | 'live' = rawEnv === 'live' ? 'live' : 'sandbox';

  if (!clientId && !secret) {
    return {
      configured: false,
      environment: 'unconfigured',
      clientId: null,
      paypalEnv: normalizedEnv,
      error: null,
    };
  }
  if (!clientId || !secret) {
    return {
      configured: false,
      environment: 'invalid',
      clientId: null,
      paypalEnv: normalizedEnv,
      error: 'PayPal requires both PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET.',
    };
  }
  if (rawEnv !== 'live' && rawEnv !== 'sandbox') {
    return {
      configured: false,
      environment: 'invalid',
      clientId: null,
      paypalEnv: 'sandbox',
      error: 'PAYPAL_ENV must be set to "sandbox" or "live".',
    };
  }
  return {
    configured: true,
    environment: normalizedEnv === 'live' ? 'live' : 'test',
    clientId,
    paypalEnv: normalizedEnv,
    error: null,
  };
}

/**
 * Inspects Cashfree credentials and explicit CASHFREE_ENV (`sandbox` vs `production`).
 */
export function detectCashfreeCredentials(env: Env): CashfreeCredentialDetection {
  const clientId = env.CASHFREE_CLIENT_ID?.trim() || '';
  const secret = env.CASHFREE_CLIENT_SECRET?.trim() || '';
  const rawEnv = (env.CASHFREE_ENV || 'sandbox').trim().toLowerCase();
  const normalizedEnv: 'sandbox' | 'production' = rawEnv === 'production' ? 'production' : 'sandbox';

  if (!clientId && !secret) {
    return {
      configured: false,
      environment: 'unconfigured',
      cashfreeEnv: normalizedEnv,
      error: null,
    };
  }
  if (!clientId || !secret) {
    return {
      configured: false,
      environment: 'invalid',
      cashfreeEnv: normalizedEnv,
      error: 'Cashfree requires both CASHFREE_CLIENT_ID and CASHFREE_CLIENT_SECRET.',
    };
  }
  if (rawEnv !== 'production' && rawEnv !== 'sandbox') {
    return {
      configured: false,
      environment: 'invalid',
      cashfreeEnv: 'sandbox',
      error: 'CASHFREE_ENV must be set to "sandbox" or "production".',
    };
  }
  return {
    configured: true,
    environment: normalizedEnv === 'production' ? 'live' : 'test',
    cashfreeEnv: normalizedEnv,
    error: null,
  };
}

/**
 * Resolves the server-side PAYMENT_MODE safety guard.
 * - Defaults safely to 'disabled' in production when omitted, and 'test' in dev/staging.
 * - Rejects invalid values and forbids PAYMENT_MODE=test in production.
 * - Never influenced by client/frontend input.
 */
export function resolvePaymentModePolicy(env: Env): PaymentModePolicy {
  const appEnv = resolveAppEnv(env);
  const isProduction = appEnv === 'production';
  const rawTrimmed = env.PAYMENT_MODE?.trim() || '';
  const rawLower = rawTrimmed.toLowerCase();

  if (!rawLower) {
    return {
      appEnv,
      isProduction,
      rawValue: null,
      explicit: false,
      paymentMode: isProduction ? 'disabled' : 'test',
      valid: true,
      blocksOnlinePayments: isProduction,
      error: null,
      code: isProduction ? 'PAYMENT_MODE_DISABLED' : null,
    };
  }

  if (rawLower !== 'test' && rawLower !== 'live' && rawLower !== 'disabled') {
    return {
      appEnv,
      isProduction,
      rawValue: rawTrimmed,
      explicit: true,
      paymentMode: 'disabled',
      valid: false,
      blocksOnlinePayments: true,
      error: 'Invalid PAYMENT_MODE configuration. Allowed values are "test", "live", or "disabled".',
      code: 'INVALID_PAYMENT_MODE',
    };
  }

  if (isProduction && rawLower === 'test') {
    return {
      appEnv,
      isProduction,
      rawValue: rawTrimmed,
      explicit: true,
      paymentMode: 'test',
      valid: false,
      blocksOnlinePayments: true,
      error:
        'PAYMENT_MODE=test is forbidden in production. Configure PAYMENT_MODE=live with live credentials or set PAYMENT_MODE=disabled.',
      code: 'TEST_MODE_FORBIDDEN_IN_PRODUCTION',
    };
  }

  return {
    appEnv,
    isProduction,
    rawValue: rawTrimmed,
    explicit: true,
    paymentMode: rawLower,
    valid: true,
    blocksOnlinePayments: rawLower === 'disabled',
    error: null,
    code: rawLower === 'disabled' ? 'PAYMENT_MODE_DISABLED' : null,
  };
}

/**
 * Evaluates whether a payment provider's credentials are permitted under the active PAYMENT_MODE policy.
 */
export function evaluateProviderForPaymentMode(
  providerLabel: string,
  cred: ProviderCredentialDetection,
  policy: PaymentModePolicy,
): EvaluatedProviderAccess {
  if (!policy.valid || policy.blocksOnlinePayments || policy.paymentMode === 'disabled') {
    return {
      configured: cred.configured,
      available: false,
      environment: cred.environment,
      liveEnabled: false,
      testEnabled: false,
      error: policy.error || cred.error,
      code: policy.code || (cred.environment === 'invalid' ? 'INVALID_PAYMENT_CREDENTIALS' : 'PAYMENT_MODE_DISABLED'),
    };
  }

  if (cred.environment === 'unconfigured') {
    return {
      configured: false,
      available: false,
      environment: 'unconfigured',
      liveEnabled: false,
      testEnabled: false,
      error: null,
      code: null,
    };
  }

  if (cred.environment === 'invalid') {
    return {
      configured: false,
      available: false,
      environment: 'invalid',
      liveEnabled: false,
      testEnabled: false,
      error: cred.error || `${providerLabel} credentials are incomplete or invalid.`,
      code: 'INVALID_PAYMENT_CREDENTIALS',
    };
  }

  if (policy.paymentMode === 'live') {
    if (cred.environment !== 'live') {
      return {
        configured: true,
        available: false,
        environment: 'test',
        liveEnabled: false,
        testEnabled: false,
        error: policy.isProduction
          ? `${providerLabel} test credentials cannot be used in production with PAYMENT_MODE=live.`
          : `${providerLabel} test credentials cannot be used when PAYMENT_MODE=live. Switch to live credentials or set PAYMENT_MODE=test.`,
        code: policy.isProduction ? 'TEST_KEYS_FORBIDDEN_IN_PRODUCTION' : 'PAYMENT_ENV_MISMATCH',
      };
    }
    return {
      configured: true,
      available: true,
      environment: 'live',
      liveEnabled: true,
      testEnabled: false,
      error: null,
      code: null,
    };
  }

  // policy.paymentMode === 'test' (already guaranteed non-production above)
  if (cred.environment !== 'test') {
    return {
      configured: true,
      available: false,
      environment: 'live',
      liveEnabled: false,
      testEnabled: false,
      error: `${providerLabel} live credentials cannot be used when PAYMENT_MODE=test. Use test credentials or explicitly set PAYMENT_MODE=live.`,
      code: 'LIVE_KEYS_FORBIDDEN_IN_TEST_MODE',
    };
  }

  return {
    configured: true,
    available: true,
    environment: 'test',
    liveEnabled: false,
    testEnabled: true,
    error: null,
    code: null,
  };
}

/**
 * Validates required Worker environment variables without ever exposing secret values.
 */
export function validateWorkerEnv(env: Env): EnvValidationReport {
  const environment = resolveAppEnv(env);
  const isProd = environment === 'production';

  const hasSupabaseUrl = Boolean(env.SUPABASE_URL?.trim());
  const hasSupabaseAnon = Boolean(env.SUPABASE_ANON_KEY?.trim());
  const hasSupabaseService = Boolean(env.SUPABASE_SERVICE_ROLE_KEY?.trim());
  const hasSessionSecret = Boolean(env.SESSION_SECRET && env.SESSION_SECRET.trim().length >= 32);
  const hasTurnstile = Boolean(env.TURNSTILE_SECRET_KEY?.trim());
  const hasAppUrl = Boolean(env.APP_URL?.trim());

  const policy = resolvePaymentModePolicy(env);
  const rzpCred = detectRazorpayCredentials(env);
  const paypalCred = detectPayPalCredentials(env);
  const stripeCred = detectStripeCredentials(env);
  const cashfreeCred = detectCashfreeCredentials(env);

  const rzpEval = evaluateProviderForPaymentMode('Razorpay', rzpCred, policy);
  const paypalEval = evaluateProviderForPaymentMode('PayPal', paypalCred, policy);
  const stripeEval = evaluateProviderForPaymentMode('Stripe', stripeCred, policy);
  const cashfreeEval = evaluateProviderForPaymentMode('Cashfree', cashfreeCred, policy);

  const hasStripeEligible = stripeEval.available && isFlagEnabled(env.STRIPE_INDIA_ELIGIBLE);
  const hasRazorpayInternational =
    rzpEval.available && isFlagEnabled(env.RAZORPAY_INTERNATIONAL_ENABLED);

  const anyOnlineAvailable =
    rzpEval.available || paypalEval.available || hasStripeEligible || cashfreeEval.available;
  const livePaymentsEnabled =
    policy.paymentMode === 'live' &&
    policy.valid &&
    !policy.blocksOnlinePayments &&
    (rzpEval.liveEnabled ||
      paypalEval.liveEnabled ||
      (stripeEval.liveEnabled && isFlagEnabled(env.STRIPE_INDIA_ELIGIBLE)) ||
      cashfreeEval.liveEnabled);
  const testCheckoutAllowed =
    !isProd &&
    policy.paymentMode === 'test' &&
    policy.valid &&
    !policy.blocksOnlinePayments &&
    (rzpEval.testEnabled ||
      paypalEval.testEnabled ||
      (stripeEval.testEnabled && isFlagEnabled(env.STRIPE_INDIA_ELIGIBLE)) ||
      cashfreeEval.testEnabled);

  const firstProviderError =
    policy.error ||
    rzpEval.error ||
    paypalEval.error ||
    (isFlagEnabled(env.STRIPE_INDIA_ELIGIBLE) ? stripeEval.error : null) ||
    cashfreeEval.error ||
    null;

  const paymentEnvironment: PaymentEnvironmentStatus = !policy.valid
    ? 'misconfigured'
    : livePaymentsEnabled
    ? 'live'
    : testCheckoutAllowed
    ? 'test'
    : firstProviderError
    ? 'misconfigured'
    : 'disabled';

  const missingRequired: string[] = [];
  const warnings: string[] = [];

  if (isProd) {
    if (!hasSupabaseUrl) missingRequired.push('SUPABASE_URL');
    if (!hasSupabaseAnon) missingRequired.push('SUPABASE_ANON_KEY');
    if (!hasSupabaseService) missingRequired.push('SUPABASE_SERVICE_ROLE_KEY');
    if (!hasSessionSecret) missingRequired.push('SESSION_SECRET (min 32 chars)');
    if (!hasAppUrl) missingRequired.push('APP_URL');
    if (!hasTurnstile) missingRequired.push('TURNSTILE_SECRET_KEY');
  } else {
    if (!hasSupabaseUrl || !hasSupabaseService) {
      warnings.push(
        environment === 'staging'
          ? 'Supabase server credentials not set in staging environment.'
          : 'Supabase server credentials not set — running in local development mode.',
      );
    }
    if (!hasSessionSecret) {
      warnings.push('SESSION_SECRET unset or < 32 chars — using dev-only fallback secret.');
    }
    if (!hasTurnstile) {
      warnings.push('TURNSTILE_SECRET_KEY unset — Turnstile verification bypassed outside production.');
    }
  }

  if (policy.error) {
    warnings.push(policy.error);
  }
  for (const evalRes of [rzpEval, paypalEval, cashfreeEval]) {
    if (evalRes.error && evalRes.error !== policy.error) {
      warnings.push(evalRes.error);
    }
  }
  if (stripeCred.error) {
    warnings.push(stripeCred.error);
  } else if (stripeCred.configured && !isFlagEnabled(env.STRIPE_INDIA_ELIGIBLE)) {
    warnings.push('Stripe keys present but STRIPE_INDIA_ELIGIBLE is not enabled — Stripe remains gated.');
  } else if (stripeEval.error && stripeEval.error !== policy.error && isFlagEnabled(env.STRIPE_INDIA_ELIGIBLE)) {
    warnings.push(stripeEval.error);
  }

  if (paypalCred.configured && !env.PAYPAL_WEBHOOK_ID?.trim()) {
    warnings.push('PAYPAL_WEBHOOK_ID unset — PayPal webhook verification will fail closed until configured.');
  }

  const r2Binding = Boolean(env.MEDIA_BUCKET);
  const r2PublicBaseUrl = Boolean(env.R2_PUBLIC_BASE_URL?.trim());
  const r2Activated = r2Binding && r2PublicBaseUrl;
  if (r2Binding && !r2PublicBaseUrl) {
    warnings.push(
      'MEDIA_BUCKET binding detected without R2_PUBLIC_BASE_URL — R2 public asset delivery is not yet activated.',
    );
  }

  if (
    (env.VAPID_PUBLIC_KEY?.trim() || env.VAPID_PRIVATE_KEY?.trim()) &&
    !(env.VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim() && env.VAPID_SUBJECT?.trim())
  ) {
    warnings.push(
      'Partial VAPID Web Push configuration detected — set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT together.',
    );
  }

  return {
    environment,
    isProduction: isProd,
    ready: missingRequired.length === 0,
    paymentMode: policy.paymentMode,
    paymentEnvironment,
    livePaymentsEnabled,
    testCheckoutAllowed,
    paymentConfigError: anyOnlineAvailable ? null : firstProviderError,
    providerEnvironments: {
      razorpay: rzpCred.environment,
      paypal: paypalCred.environment,
      stripe: stripeCred.environment,
      cashfree: cashfreeCred.environment,
    },
    missingRequired,
    warnings,
    configured: {
      supabase: hasSupabaseUrl && hasSupabaseService,
      sessionSecret: hasSessionSecret,
      turnstile: hasTurnstile,
      appUrl: hasAppUrl,
      r2Binding,
      r2PublicBaseUrl,
      r2Activated,
      email: Boolean(env.EMAIL_API_KEY?.trim() && env.EMAIL_FROM?.trim()),
      razorpay: rzpEval.available,
      razorpayInternational: hasRazorpayInternational,
      paypal: paypalEval.available,
      stripe: stripeEval.available,
      stripeIndiaEligible: hasStripeEligible,
      cashfree: cashfreeEval.available,
      applePay: isFlagEnabled(env.APPLE_PAY_ENABLED) && (hasRazorpayInternational || hasStripeEligible),
      googlePay: isFlagEnabled(env.GOOGLE_PAY_ENABLED) && (hasRazorpayInternational || hasStripeEligible),
      shiprocket: Boolean(env.SHIPROCKET_EMAIL?.trim() && env.SHIPROCKET_PASSWORD?.trim()),
      adminMfaEnforced: isAdminMfaEnforced(env),
      webPush: Boolean(
        env.VAPID_PUBLIC_KEY?.trim() &&
          env.VAPID_PRIVATE_KEY?.trim() &&
          env.VAPID_SUBJECT?.trim(),
      ),
    },
  };
}

/**
 * In production, refuses to fall back to in-memory isolate state for mutations or security checks.
 */
export function assertProductionPersistence(env: Env): Response | null {
  if (getAppEnvConfigError(env)) {
    return jsonError(
      'Service temporarily unavailable: environment configuration is invalid.',
      503,
      'APP_ENV_INVALID',
    );
  }
  if (!isProductionEnv(env)) return null;
  const report = validateWorkerEnv(env);
  if (!report.configured.supabase) {
    return jsonError(
      'Service temporarily unavailable: persistent database configuration is required in production.',
      503,
      'PRODUCTION_DB_UNAVAILABLE',
    );
  }
  if (!report.configured.sessionSecret) {
    return jsonError(
      'Service temporarily unavailable: required signing configuration is missing in production.',
      503,
      'PRODUCTION_SECRET_UNAVAILABLE',
    );
  }
  return null;
}

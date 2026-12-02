import { jsonError } from './http';
import type { Env } from '../types';

export interface EnvValidationReport {
  environment: 'production' | 'staging' | 'development';
  isProduction: boolean;
  ready: boolean;
  missingRequired: string[];
  warnings: string[];
  configured: {
    supabase: boolean;
    sessionSecret: boolean;
    turnstile: boolean;
    appUrl: boolean;
    r2Binding: boolean;
    email: boolean;
    razorpay: boolean;
    stripe: boolean;
    cashfree: boolean;
    shiprocket: boolean;
    adminMfaEnforced: boolean;
  };
}

export function resolveAppEnv(env: Env): 'production' | 'staging' | 'development' {
  const raw = (env.APP_ENV || '').trim().toLowerCase();
  if (raw === 'production' || raw === 'prod') return 'production';
  if (raw === 'staging' || raw === 'preview') return 'staging';
  return 'development';
}

export function isProductionEnv(env: Env): boolean {
  return resolveAppEnv(env) === 'production';
}

export function isAdminMfaEnforced(env: Env): boolean {
  const explicit = (env.REQUIRE_ADMIN_MFA || '').trim().toLowerCase();
  if (explicit === 'true' || explicit === '1') return true;
  if (explicit === 'false' || explicit === '0') return false;
  return isProductionEnv(env);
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
      warnings.push('Supabase server credentials not set — running in local development mode.');
    }
    if (!hasSessionSecret) {
      warnings.push('SESSION_SECRET unset or < 32 chars — using dev-only fallback secret.');
    }
    if (!hasTurnstile) {
      warnings.push('TURNSTILE_SECRET_KEY unset — Turnstile verification bypassed in development.');
    }
  }

  return {
    environment,
    isProduction: isProd,
    ready: missingRequired.length === 0,
    missingRequired,
    warnings,
    configured: {
      supabase: hasSupabaseUrl && hasSupabaseService,
      sessionSecret: hasSessionSecret,
      turnstile: hasTurnstile,
      appUrl: hasAppUrl,
      r2Binding: Boolean(env.MEDIA_BUCKET),
      email: Boolean(env.EMAIL_API_KEY?.trim() && env.EMAIL_FROM?.trim()),
      razorpay: Boolean(env.RAZORPAY_KEY_ID?.trim() && env.RAZORPAY_KEY_SECRET?.trim()),
      stripe: Boolean(env.STRIPE_PUBLISHABLE_KEY?.trim() && env.STRIPE_SECRET_KEY?.trim()),
      cashfree: Boolean(env.CASHFREE_CLIENT_ID?.trim() && env.CASHFREE_CLIENT_SECRET?.trim()),
      shiprocket: Boolean(env.SHIPROCKET_EMAIL?.trim() && env.SHIPROCKET_PASSWORD?.trim()),
      adminMfaEnforced: isAdminMfaEnforced(env),
    },
  };
}

/**
 * In production, refuses to fall back to in-memory isolate state for mutations or security checks.
 */
export function assertProductionPersistence(env: Env): Response | null {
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

import {
  ALL_SUPPORTED_CURRENCIES,
  CURRENCY_SPECS,
  type SupportedCurrencyCode,
} from '../../src/config/currency';
import { isStrictRuntimeEnv } from './env';
import type { Env } from '../types';

export type FxRateSource =
  | 'catalog-base'
  | 'configured-env'
  | 'live-fx-feed'
  | 'reference-dev-fallback';

export interface ResolvedFxRate {
  baseCurrency: 'INR';
  targetCurrency: SupportedCurrencyCode;
  /** Exchange rate: 1 INR -> targetCurrency major units */
  rate: number;
  source: FxRateSource;
  timestamp: string;
  /** True when the rate is an indicative browsing estimate rather than a server-locked checkout quote */
  isIndicative: boolean;
  /** Max age in seconds before cached rate is refreshed */
  ttlSeconds: number;
}

export interface FxRateTableResult {
  ok: boolean;
  rates: Partial<Record<SupportedCurrencyCode, number>>;
  source: FxRateSource;
  timestamp: string;
  error?: string;
}

interface CachedFxFeed {
  rates: Partial<Record<SupportedCurrencyCode, number>>;
  fetchedAtMs: number;
  timestamp: string;
  source: FxRateSource;
}

let cachedFxFeed: CachedFxFeed | null = null;

export function clearFxRateCache(): void {
  cachedFxFeed = null;
}

function parseConfiguredFxRates(raw: string | undefined): Partial<Record<SupportedCurrencyCode, number>> | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const valid: Partial<Record<SupportedCurrencyCode, number>> = { INR: 1 };
    let count = 0;
    for (const code of ALL_SUPPORTED_CURRENCIES) {
      if (code === 'INR') continue;
      const val = parsed[code];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0 && val < 10_000) {
        valid[code] = val;
        count += 1;
      }
    }
    return count > 0 ? valid : null;
  } catch {
    return null;
  }
}

function getMaxAgeSeconds(env: Env): number {
  const parsed = Number(env.FX_RATE_MAX_AGE_SECONDS || '');
  if (Number.isFinite(parsed) && parsed >= 60 && parsed <= 86400) {
    return Math.round(parsed);
  }
  return 3600; // 1 hour default cache TTL
}

async function fetchLiveFxRatesFromUrl(
  url: string,
  ttlSeconds: number,
): Promise<CachedFxFeed | null> {
  const now = Date.now();
  if (cachedFxFeed && cachedFxFeed.source === 'live-fx-feed' && now - cachedFxFeed.fetchedAtMs < ttlSeconds * 1000) {
    return cachedFxFeed;
  }

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;

    const payload = (await res.json()) as {
      rates?: Record<string, unknown>;
      conversion_rates?: Record<string, unknown>;
      date?: string;
      time_last_update_utc?: string;
    };
    const rateMap = payload.rates || payload.conversion_rates;
    if (!rateMap || typeof rateMap !== 'object') return null;

    const extracted: Partial<Record<SupportedCurrencyCode, number>> = { INR: 1 };
    let count = 0;
    for (const code of ALL_SUPPORTED_CURRENCIES) {
      if (code === 'INR') continue;
      const val = rateMap[code];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0 && val < 10_000) {
        extracted[code] = val;
        count += 1;
      }
    }

    if (count === 0) return null;

    const entry: CachedFxFeed = {
      rates: extracted,
      fetchedAtMs: now,
      timestamp: new Date(now).toISOString(),
      source: 'live-fx-feed',
    };
    cachedFxFeed = entry;
    return entry;
  } catch {
    return null;
  }
}

/**
 * Resolves the server-authoritative FX rate table from INR.
 *
 * Resolution order:
 * 1. Live FX feed URL (`FX_RATE_API_URL`) with TTL caching
 * 2. Explicitly configured merchant FX table (`FX_RATES_JSON`)
 * 3. In development ONLY: clearly labeled `reference-dev-fallback` table
 *    In staging/production: FAILS CLOSED for foreign currencies if neither (1) nor (2) is configured.
 */
export async function resolveServerFxRateTable(env: Env): Promise<FxRateTableResult> {
  const ttlSeconds = getMaxAgeSeconds(env);

  if (env.FX_RATE_API_URL && env.FX_RATE_API_URL.trim().startsWith('https://')) {
    const live = await fetchLiveFxRatesFromUrl(env.FX_RATE_API_URL.trim(), ttlSeconds);
    if (live) {
      return {
        ok: true,
        rates: live.rates,
        source: live.source,
        timestamp: live.timestamp,
      };
    }
  }

  const configured = parseConfiguredFxRates(env.FX_RATES_JSON);
  if (configured) {
    return {
      ok: true,
      rates: configured,
      source: 'configured-env',
      timestamp: new Date().toISOString(),
    };
  }

  if (isStrictRuntimeEnv(env)) {
    return {
      ok: false,
      rates: { INR: 1 },
      source: 'catalog-base',
      timestamp: new Date().toISOString(),
      error:
        'Foreign-currency exchange rates are not configured on this environment. Configure FX_RATE_API_URL or FX_RATES_JSON, or transact in INR.',
    };
  }

  const devRates: Partial<Record<SupportedCurrencyCode, number>> = { INR: 1 };
  for (const code of ALL_SUPPORTED_CURRENCIES) {
    devRates[code] = CURRENCY_SPECS[code].devReferenceRateFromInr;
  }

  return {
    ok: true,
    rates: devRates,
    source: 'reference-dev-fallback',
    timestamp: new Date().toISOString(),
  };
}

/**
 * Resolves the server-authoritative exchange rate from INR to a single target currency.
 * Returns `null` if the target currency is not available from a valid FX source (fail-closed).
 */
export async function resolveFxRateForCurrency(
  env: Env,
  targetCurrency: SupportedCurrencyCode,
  options?: { isIndicative?: boolean },
): Promise<{ ok: true; quote: ResolvedFxRate } | { ok: false; error: string; code: string }> {
  const ttlSeconds = getMaxAgeSeconds(env);
  if (targetCurrency === 'INR') {
    return {
      ok: true,
      quote: {
        baseCurrency: 'INR',
        targetCurrency: 'INR',
        rate: 1,
        source: 'catalog-base',
        timestamp: new Date().toISOString(),
        isIndicative: false,
        ttlSeconds,
      },
    };
  }

  const table = await resolveServerFxRateTable(env);
  const rate = table.rates[targetCurrency];

  if (!table.ok || typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    return {
      ok: false,
      code: 'FX_RATES_UNAVAILABLE',
      error:
        table.error ||
        `Exchange rate for ${targetCurrency} is currently unavailable. Please pay in INR or contact MK Traders export desk.`,
    };
  }

  return {
    ok: true,
    quote: {
      baseCurrency: 'INR',
      targetCurrency,
      rate,
      source: table.source,
      timestamp: table.timestamp,
      isIndicative: Boolean(options?.isIndicative),
      ttlSeconds,
    },
  };
}

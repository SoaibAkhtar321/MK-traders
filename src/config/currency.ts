/**
 * MK Traders — Server & Client Shared Multi-Currency Financial Engine
 *
 * Design principles:
 * 1. Base catalog pricing is stored in INR.
 * 2. All financial arithmetic uses integer minor units (e.g. paise/cents/fils/yen)
 *    with explicit per-currency minor-unit exponents (0, 2, or 3 decimals).
 * 3. Every formatted non-INR price includes its unambiguous ISO 4217 code
 *    (e.g. `USD 120.00`, `EUR 95.50`, `AUD 180.00`) — never bare `$`.
 * 4. Provider-currency compatibility is enforced server-side.
 */

export type SupportedCurrencyCode =
  | 'INR'
  | 'USD'
  | 'EUR'
  | 'GBP'
  | 'AED'
  | 'SGD'
  | 'AUD'
  | 'CAD'
  | 'JPY'
  | 'KWD';

export type PaymentProviderKey =
  | 'razorpay'
  | 'paypal'
  | 'stripe'
  | 'cashfree'
  | 'bank_transfer'
  | 'cod';

export interface CurrencySpec {
  code: SupportedCurrencyCode;
  name: string;
  symbol: string;
  /** Number of decimal digits (ISO 4217 minor-unit exponent: 0 for JPY, 2 for INR/USD, 3 for KWD) */
  exponent: 0 | 2 | 3;
  /** Number of minor units in 1 major unit (1, 100, or 1000) */
  minorUnitFactor: 1 | 100 | 1000;
  /** Locale used only for digit grouping */
  groupingLocale: string;
  /** Default storefront display enabled */
  storefrontDefault: boolean;
  /** Minimum payable amount in minor units to avoid dust/zero gateway rejections */
  minOrderMinorUnits: number;
  /**
   * Development-only static reference rate (1 INR -> currency major units).
   * Never treated as a live market feed; production requires FX_RATES_JSON or FX_RATE_API_URL.
   */
  devReferenceRateFromInr: number;
}

export const CURRENCY_SPECS: Record<SupportedCurrencyCode, CurrencySpec> = {
  INR: {
    code: 'INR',
    name: 'Indian Rupee',
    symbol: '₹',
    exponent: 2,
    minorUnitFactor: 100,
    groupingLocale: 'en-IN',
    storefrontDefault: true,
    minOrderMinorUnits: 100, // INR 1.00
    devReferenceRateFromInr: 1,
  },
  USD: {
    code: 'USD',
    name: 'US Dollar',
    symbol: 'US$',
    exponent: 2,
    minorUnitFactor: 100,
    groupingLocale: 'en-US',
    storefrontDefault: true,
    minOrderMinorUnits: 100, // USD 1.00
    devReferenceRateFromInr: 0.012,
  },
  EUR: {
    code: 'EUR',
    name: 'Euro',
    symbol: '€',
    exponent: 2,
    minorUnitFactor: 100,
    groupingLocale: 'en-IE',
    storefrontDefault: true,
    minOrderMinorUnits: 100, // EUR 1.00
    devReferenceRateFromInr: 0.011,
  },
  GBP: {
    code: 'GBP',
    name: 'British Pound',
    symbol: '£',
    exponent: 2,
    minorUnitFactor: 100,
    groupingLocale: 'en-GB',
    storefrontDefault: true,
    minOrderMinorUnits: 100, // GBP 1.00
    devReferenceRateFromInr: 0.0095,
  },
  AED: {
    code: 'AED',
    name: 'UAE Dirham',
    symbol: 'AED',
    exponent: 2,
    minorUnitFactor: 100,
    groupingLocale: 'en-AE',
    storefrontDefault: true,
    minOrderMinorUnits: 400, // AED 4.00
    devReferenceRateFromInr: 0.044,
  },
  SGD: {
    code: 'SGD',
    name: 'Singapore Dollar',
    symbol: 'S$',
    exponent: 2,
    minorUnitFactor: 100,
    groupingLocale: 'en-SG',
    storefrontDefault: true,
    minOrderMinorUnits: 100, // SGD 1.00
    devReferenceRateFromInr: 0.016,
  },
  AUD: {
    code: 'AUD',
    name: 'Australian Dollar',
    symbol: 'A$',
    exponent: 2,
    minorUnitFactor: 100,
    groupingLocale: 'en-AU',
    storefrontDefault: false,
    minOrderMinorUnits: 100, // AUD 1.00
    devReferenceRateFromInr: 0.0185,
  },
  CAD: {
    code: 'CAD',
    name: 'Canadian Dollar',
    symbol: 'CA$',
    exponent: 2,
    minorUnitFactor: 100,
    groupingLocale: 'en-CA',
    storefrontDefault: false,
    minOrderMinorUnits: 100, // CAD 1.00
    devReferenceRateFromInr: 0.0165,
  },
  JPY: {
    code: 'JPY',
    name: 'Japanese Yen',
    symbol: '¥',
    exponent: 0,
    minorUnitFactor: 1,
    groupingLocale: 'ja-JP',
    storefrontDefault: false,
    minOrderMinorUnits: 100, // JPY 100
    devReferenceRateFromInr: 1.82,
  },
  KWD: {
    code: 'KWD',
    name: 'Kuwaiti Dinar',
    symbol: 'KWD',
    exponent: 3,
    minorUnitFactor: 1000,
    groupingLocale: 'en-KW',
    storefrontDefault: false,
    minOrderMinorUnits: 300, // KWD 0.300
    devReferenceRateFromInr: 0.0037,
  },
};

export const ALL_SUPPORTED_CURRENCIES = Object.keys(CURRENCY_SPECS) as SupportedCurrencyCode[];

export const STOREFRONT_DISPLAY_CURRENCIES: SupportedCurrencyCode[] = ALL_SUPPORTED_CURRENCIES.filter(
  (code) => CURRENCY_SPECS[code].storefrontDefault,
);

/**
 * Technical currency capability matrix per provider (independent of merchant activation).
 * Note: For Indian merchants, PayPal supports foreign export currencies ONLY (not INR).
 * Razorpay supports INR domestically and multi-currency international cards when activated.
 */
export const PROVIDER_CURRENCY_CAPABILITY: Record<PaymentProviderKey, readonly SupportedCurrencyCode[]> = {
  razorpay: ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD', 'JPY', 'KWD'],
  paypal: ['USD', 'EUR', 'GBP', 'SGD', 'AUD', 'CAD', 'JPY'],
  stripe: ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD', 'JPY'],
  cashfree: ['INR'],
  bank_transfer: ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD'],
  cod: ['INR'],
};

export function isSupportedCurrency(code: unknown): code is SupportedCurrencyCode {
  if (typeof code !== 'string') return false;
  return Object.prototype.hasOwnProperty.call(CURRENCY_SPECS, code.trim().toUpperCase());
}

export function normalizeCurrencyCode(
  code: unknown,
  fallback: SupportedCurrencyCode = 'INR',
): SupportedCurrencyCode {
  if (typeof code !== 'string') return fallback;
  const upper = code.trim().toUpperCase();
  return isSupportedCurrency(upper) ? upper : fallback;
}

export function getCurrencySpec(code: SupportedCurrencyCode): CurrencySpec {
  return CURRENCY_SPECS[code];
}

export function isCurrencySupportedByProvider(
  provider: PaymentProviderKey,
  currency: SupportedCurrencyCode,
): boolean {
  return PROVIDER_CURRENCY_CAPABILITY[provider].includes(currency);
}

/**
 * Converts a major-unit numeric amount (e.g. 125.50 USD or 1500 JPY or 12.345 KWD)
 * into exact integer minor units using deterministic half-up rounding.
 */
export function majorToMinorUnits(amountMajor: number, currency: SupportedCurrencyCode): number {
  if (!Number.isFinite(amountMajor) || amountMajor < 0) {
    throw new Error(`Invalid major amount for ${currency}`);
  }
  const spec = CURRENCY_SPECS[currency];
  // Use string scaling when possible to avoid binary float multiplication drift (e.g. 19.99 * 100)
  const scaled = Number(`${amountMajor.toFixed(spec.exponent + 4)}e+${spec.exponent}`);
  return Math.round(scaled);
}

/**
 * Converts exact integer minor units back to major units for display or JSON reporting.
 */
export function minorToMajorUnits(amountMinor: number, currency: SupportedCurrencyCode): number {
  const safeMinor = Math.trunc(amountMinor);
  const spec = CURRENCY_SPECS[currency];
  if (spec.exponent === 0) return safeMinor;
  return Number((safeMinor / spec.minorUnitFactor).toFixed(spec.exponent));
}

/**
 * Formats integer minor units as an exact decimal string required by gateway APIs
 * such as PayPal Orders v2 (e.g. `12500` USD -> `"125.00"`, `1500` JPY -> `"1500"`, `12345` KWD -> `"12.345"`).
 */
export function formatMinorUnitsDecimal(amountMinor: number, currency: SupportedCurrencyCode): string {
  const spec = CURRENCY_SPECS[currency];
  const safeMinor = Math.trunc(amountMinor);
  const sign = safeMinor < 0 ? '-' : '';
  const abs = Math.abs(safeMinor);

  if (spec.exponent === 0) {
    return `${sign}${abs}`;
  }

  const factor = spec.minorUnitFactor;
  const whole = Math.floor(abs / factor);
  const fraction = String(abs % factor).padStart(spec.exponent, '0');
  return `${sign}${whole}.${fraction}`;
}

/**
 * Converts an INR amount in minor units (paise) into the target currency's integer minor units
 * using BigInt scaled micro-rates (1e6 precision) with deterministic half-up rounding.
 * Zero floating-point error across 0-decimal (JPY), 2-decimal (USD/EUR/GBP/AED/SGD), and 3-decimal (KWD).
 *
 * Formula:
 *   inrMajor = inrMinor / 100
 *   targetMajor = inrMajor * fxRate
 *   targetMinor = (inrMinor * rateMicros * targetFactor) / (100 * 1_000_000)
 */
export function convertInrMinorToCurrencyMinor(
  inrMinorUnits: number,
  targetCurrency: SupportedCurrencyCode,
  fxRate: number,
): number {
  if (!Number.isFinite(inrMinorUnits) || inrMinorUnits < 0) {
    throw new Error('Invalid INR minor-unit amount');
  }
  const safeInrMinor = Math.round(inrMinorUnits);
  if (targetCurrency === 'INR') {
    return safeInrMinor;
  }
  if (!Number.isFinite(fxRate) || fxRate <= 0) {
    throw new Error(`Invalid FX rate for ${targetCurrency}`);
  }

  const spec = CURRENCY_SPECS[targetCurrency];
  const rateMicros = BigInt(Math.round(fxRate * 1_000_000));
  const numerator = BigInt(safeInrMinor) * rateMicros * BigInt(spec.minorUnitFactor);
  const denominator = BigInt(100) * BigInt(1_000_000);
  // Half-up rounding for non-negative integers: (num + den/2) / den
  const rounded = (numerator + denominator / BigInt(2)) / denominator;
  return Number(rounded);
}

/**
 * Convenience helper converting an integer or decimal INR major amount (e.g. `1250`)
 * to exact target-currency integer minor units.
 */
export function convertInrMajorToCurrencyMinor(
  amountInrMajor: number,
  targetCurrency: SupportedCurrencyCode,
  fxRate: number,
): number {
  const inrMinor = majorToMinorUnits(amountInrMajor, 'INR');
  return convertInrMinorToCurrencyMinor(inrMinor, targetCurrency, fxRate);
}

/**
 * Formats integer minor units for unambiguous customer display.
 * Always includes the ISO 4217 currency code for foreign currencies (e.g. `USD 120.00`,
 * `EUR 95.50`, `AUD 180.00`, `JPY 15,000`, `KWD 35.500`), never bare `$`.
 * For INR, formats with `₹` (or `INR` when `alwaysIncludeCode` is true).
 */
export function formatCurrencyMinorUnits(
  amountMinor: number,
  currency: SupportedCurrencyCode,
  options?: { alwaysIncludeCode?: boolean; showInrDecimals?: boolean },
): string {
  const spec = CURRENCY_SPECS[currency];
  const safeMinor = Math.trunc(amountMinor);
  const abs = Math.abs(safeMinor);
  const sign = safeMinor < 0 ? '-' : '';

  if (currency === 'INR') {
    const major = abs / 100;
    const hasFraction = abs % 100 !== 0;
    const showDecimals = options?.showInrDecimals ?? hasFraction;
    const formatted = major.toLocaleString(spec.groupingLocale, {
      minimumFractionDigits: showDecimals ? 2 : 0,
      maximumFractionDigits: showDecimals ? 2 : 0,
    });
    if (options?.alwaysIncludeCode) {
      return `${sign}INR ${formatted}`;
    }
    return `${sign}₹${formatted}`;
  }

  const major = spec.exponent === 0 ? abs : abs / spec.minorUnitFactor;
  const formatted = major.toLocaleString(spec.groupingLocale, {
    minimumFractionDigits: spec.exponent,
    maximumFractionDigits: spec.exponent,
  });
  return `${sign}${currency} ${formatted}`;
}

/**
 * Formats a major-unit amount in a specific currency with unambiguous currency code.
 */
export function formatCurrencyMajor(
  amountMajor: number,
  currency: SupportedCurrencyCode,
  options?: { alwaysIncludeCode?: boolean; showInrDecimals?: boolean },
): string {
  if (!Number.isFinite(amountMajor)) {
    return formatCurrencyMinorUnits(0, currency, options);
  }
  const minor = majorToMinorUnits(Math.abs(amountMajor), currency) * (amountMajor < 0 ? -1 : 1);
  return formatCurrencyMinorUnits(minor, currency, options);
}

/**
 * Formats an order's authoritative locked currency and minor units when stored on the order,
 * avoiding live FX re-conversion of historical orders. Falls back to base INR total otherwise.
 */
export function formatLockedOrderTotal(order: {
  totalINR: number;
  currency?: string | null;
  providerCurrency?: string | null;
  providerAmountSubunits?: number | null;
}): string {
  const lockedCurr = normalizeCurrencyCode(
    order.providerCurrency || order.currency || 'INR',
    'INR',
  );
  if (
    lockedCurr !== 'INR' &&
    typeof order.providerAmountSubunits === 'number' &&
    Number.isFinite(order.providerAmountSubunits) &&
    order.providerAmountSubunits > 0
  ) {
    return formatCurrencyMinorUnits(Math.round(order.providerAmountSubunits), lockedCurr);
  }
  return formatCurrencyMajor(Number(order.totalINR) || 0, 'INR');
}

/**
 * Suggests a display currency for a selected shipping country.
 * Strictly a non-binding suggestion — the customer always controls the final currency.
 */
export const COUNTRY_SUGGESTED_CURRENCY: Record<string, SupportedCurrencyCode> = {
  India: 'INR',
  IN: 'INR',
  'United States': 'USD',
  US: 'USD',
  'United Kingdom': 'GBP',
  GB: 'GBP',
  UK: 'GBP',
  'United Arab Emirates': 'AED',
  AE: 'AED',
  UAE: 'AED',
  Singapore: 'SGD',
  SG: 'SGD',
  Germany: 'EUR',
  DE: 'EUR',
  France: 'EUR',
  FR: 'EUR',
  Netherlands: 'EUR',
  NL: 'EUR',
  Italy: 'EUR',
  IT: 'EUR',
  Spain: 'EUR',
  ES: 'EUR',
  Ireland: 'EUR',
  IE: 'EUR',
  Australia: 'AUD',
  AU: 'AUD',
  Canada: 'CAD',
  CA: 'CAD',
  Japan: 'JPY',
  JP: 'JPY',
  Kuwait: 'KWD',
  KW: 'KWD',
  'Saudi Arabia': 'USD',
  SA: 'USD',
  Qatar: 'USD',
  QA: 'USD',
  Oman: 'USD',
  OM: 'USD',
};

export function suggestCurrencyForCountry(country: string): SupportedCurrencyCode {
  const trimmed = country.trim();
  if (!trimmed) return 'INR';
  return (
    COUNTRY_SUGGESTED_CURRENCY[trimmed] ||
    COUNTRY_SUGGESTED_CURRENCY[trimmed.toUpperCase()] ||
    'USD'
  );
}

export function isDomesticIndiaCountry(country: string | undefined | null): boolean {
  const normalized = String(country || 'India').trim().toLowerCase();
  return (
    normalized === '' ||
    normalized === 'india' ||
    normalized === 'in' ||
    normalized === 'republic of india'
  );
}

export interface CountryAddressRule {
  countryName: string;
  iso2: string;
  dialCode: string;
  postalLabel: string;
  postalPlaceholder: string;
  postalRequired: boolean;
  postalPattern: RegExp;
  postalErrorMessage: string;
  stateLabel: string;
}

export const COUNTRY_ADDRESS_RULES: Record<string, CountryAddressRule> = {
  India: {
    countryName: 'India',
    iso2: 'IN',
    dialCode: '+91',
    postalLabel: 'PIN Code',
    postalPlaceholder: 'e.g. 500001',
    postalRequired: true,
    postalPattern: /^[1-9][0-9]{5}$/,
    postalErrorMessage: 'Please enter a valid 6-digit Indian PIN code.',
    stateLabel: 'State',
  },
  'United States': {
    countryName: 'United States',
    iso2: 'US',
    dialCode: '+1',
    postalLabel: 'ZIP Code',
    postalPlaceholder: 'e.g. 10001 or 10001-1234',
    postalRequired: true,
    postalPattern: /^\d{5}(?:-\d{4})?$/,
    postalErrorMessage: 'Please enter a valid US ZIP code (e.g. 10001).',
    stateLabel: 'State',
  },
  'United Kingdom': {
    countryName: 'United Kingdom',
    iso2: 'GB',
    dialCode: '+44',
    postalLabel: 'Postcode',
    postalPlaceholder: 'e.g. SW1A 1AA',
    postalRequired: true,
    postalPattern: /^[A-Za-z]{1,2}\d[A-Za-z\d]?\s*\d[A-Za-z]{2}$/,
    postalErrorMessage: 'Please enter a valid UK postcode (e.g. SW1A 1AA).',
    stateLabel: 'County / Region',
  },
  'United Arab Emirates': {
    countryName: 'United Arab Emirates',
    iso2: 'AE',
    dialCode: '+971',
    postalLabel: 'P.O. Box / Postal Code (Optional)',
    postalPlaceholder: 'Optional in UAE',
    postalRequired: false,
    postalPattern: /^[A-Za-z0-9\s-]{0,12}$/,
    postalErrorMessage: 'Please enter a valid postal code or leave blank.',
    stateLabel: 'Emirate',
  },
  Singapore: {
    countryName: 'Singapore',
    iso2: 'SG',
    dialCode: '+65',
    postalLabel: 'Postal Code',
    postalPlaceholder: 'e.g. 018956',
    postalRequired: true,
    postalPattern: /^\d{6}$/,
    postalErrorMessage: 'Please enter a valid 6-digit Singapore postal code.',
    stateLabel: 'District / Region',
  },
  Germany: {
    countryName: 'Germany',
    iso2: 'DE',
    dialCode: '+49',
    postalLabel: 'Postal Code (PLZ)',
    postalPlaceholder: 'e.g. 10115',
    postalRequired: true,
    postalPattern: /^\d{5}$/,
    postalErrorMessage: 'Please enter a valid 5-digit German postal code.',
    stateLabel: 'State / Bundesland',
  },
  France: {
    countryName: 'France',
    iso2: 'FR',
    dialCode: '+33',
    postalLabel: 'Code Postal',
    postalPlaceholder: 'e.g. 75001',
    postalRequired: true,
    postalPattern: /^\d{5}$/,
    postalErrorMessage: 'Please enter a valid 5-digit French postal code.',
    stateLabel: 'Region',
  },
  Netherlands: {
    countryName: 'Netherlands',
    iso2: 'NL',
    dialCode: '+31',
    postalLabel: 'Postcode',
    postalPlaceholder: 'e.g. 1012 AB',
    postalRequired: true,
    postalPattern: /^\d{4}\s?[A-Za-z]{2}$/,
    postalErrorMessage: 'Please enter a valid Dutch postcode (e.g. 1012 AB).',
    stateLabel: 'Province',
  },
  Canada: {
    countryName: 'Canada',
    iso2: 'CA',
    dialCode: '+1',
    postalLabel: 'Postal Code',
    postalPlaceholder: 'e.g. M5V 2T6',
    postalRequired: true,
    postalPattern: /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/,
    postalErrorMessage: 'Please enter a valid Canadian postal code (e.g. M5V 2T6).',
    stateLabel: 'Province',
  },
  Australia: {
    countryName: 'Australia',
    iso2: 'AU',
    dialCode: '+61',
    postalLabel: 'Postcode',
    postalPlaceholder: 'e.g. 2000',
    postalRequired: true,
    postalPattern: /^\d{4}$/,
    postalErrorMessage: 'Please enter a valid 4-digit Australian postcode.',
    stateLabel: 'State / Territory',
  },
  Japan: {
    countryName: 'Japan',
    iso2: 'JP',
    dialCode: '+81',
    postalLabel: 'Postal Code',
    postalPlaceholder: 'e.g. 100-0001',
    postalRequired: true,
    postalPattern: /^\d{3}-?\d{4}$/,
    postalErrorMessage: 'Please enter a valid Japanese postal code (e.g. 100-0001).',
    stateLabel: 'Prefecture',
  },
};

export const DEFAULT_INTERNATIONAL_ADDRESS_RULE: CountryAddressRule = {
  countryName: 'International',
  iso2: 'INTL',
  dialCode: '+',
  postalLabel: 'Postal / ZIP Code',
  postalPlaceholder: 'Enter postal code',
  postalRequired: false,
  postalPattern: /^[A-Za-z0-9\s-]{2,16}$/,
  postalErrorMessage: 'Please enter a valid postal or ZIP code (2–16 alphanumeric characters).',
  stateLabel: 'State / Province / Region',
};

export function getCountryAddressRule(country: string | undefined | null): CountryAddressRule {
  const key = String(country || 'India').trim();
  if (COUNTRY_ADDRESS_RULES[key]) return COUNTRY_ADDRESS_RULES[key];
  const upper = key.toUpperCase();
  const byIso = Object.values(COUNTRY_ADDRESS_RULES).find(
    (rule) => rule.iso2 === upper || rule.countryName.toUpperCase() === upper,
  );
  return byIso || DEFAULT_INTERNATIONAL_ADDRESS_RULE;
}

export function validatePostalCodeForCountry(
  postalCode: string,
  country: string,
): { valid: boolean; error?: string } {
  const rule = getCountryAddressRule(country);
  const trimmed = postalCode.trim();
  if (!trimmed) {
    if (!rule.postalRequired) return { valid: true };
    return { valid: false, error: rule.postalErrorMessage };
  }
  if (!rule.postalPattern.test(trimmed)) {
    return { valid: false, error: rule.postalErrorMessage };
  }
  return { valid: true };
}

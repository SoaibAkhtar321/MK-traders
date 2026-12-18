import { BusinessSettings, CurrencyCode, RegionOption } from '../types/store';

/**
 * Editable Business Configuration for MK Traders
 * Official contact details can also be updated live from the Admin Panel (/admin).
 */
export const BUSINESS_CONFIG = {
  brandName: 'MK Traders',
  legalNamePlaceholder: 'M.K. Traders (Proprietor: Khalid Hasan)',
  tagline: 'Indian Multi-Category Retail & Bulk Marketplace',
  websiteUrlPlaceholder: 'https://mktraders.cc',
  emailPlaceholder: 'mktrader8057@gmail.com',
  exportEmailPlaceholder: 'mktrader8057@gmail.com',
  phonePlaceholder: '+91 80573 84418',
  whatsappPlaceholder: '+91 80573 84418',
  addressPlaceholder:
    'House No. 286, Village Lalpur Kalan, Tehsil Tanda, District Rampur, Uttar Pradesh – 244927, India',
  businessHoursPlaceholder: 'Monday – Saturday, 09:30 AM – 06:30 PM IST',
  showroom: {
    label: 'MK Traders Showroom',
    latitude: 28.905575,
    longitude: 79.0057781,
  },
  credentialsPlaceholders: {
    gstin: '09AEOPH3299C2Z8',
    iec: 'AEOPH3299C',
    fssai: '[Insert FSSAI License Number]',
    msme: 'UDYAM-UP-63-0020123',
  },
  bankTransferPlaceholders: {
    accountName: 'M.K. Traders',
    bankName: '[Insert Partner Bank Name]',
    accountNumber: '[Insert Account Number]',
    ifscCode: '[Insert IFSC Code]',
    swiftCode: '[Insert SWIFT / BIC Code for International Wire]',
  },
  domesticShipping: {
    freeThresholdINR: 2500,
    standardRateINR: 150,
    expressRateINR: 320,
    estimatedGstPercent: 5, // Configured store GST rate (adjustable in Admin Settings)
  },
  paymentSettings: {
    codEnabled: true,
    codMaxOrderINR: 50000,
    codFeeINR: 0,
  },
  demoPromoCodes: {} as Record<string, { percentOff: number; label: string }>,
};

export const DEFAULT_BUSINESS_SETTINGS: BusinessSettings = {
  brandName: BUSINESS_CONFIG.brandName,
  phoneNumber: BUSINESS_CONFIG.phonePlaceholder,
  whatsappNumber: BUSINESS_CONFIG.whatsappPlaceholder,
  salesEmail: BUSINESS_CONFIG.emailPlaceholder,
  exportEmail: BUSINESS_CONFIG.exportEmailPlaceholder,
  address: BUSINESS_CONFIG.addressPlaceholder,
  businessHours: BUSINESS_CONFIG.businessHoursPlaceholder,
  showroomLabel: BUSINESS_CONFIG.showroom.label,
  showroomLatitude: BUSINESS_CONFIG.showroom.latitude,
  showroomLongitude: BUSINESS_CONFIG.showroom.longitude,
  bulkEnquiryHeading: 'Interested in Bulk Buying?',
  bulkEnquiryDescription:
    'Looking to purchase in larger quantities? Contact our team to discuss bulk pricing, product availability, packaging and customised order requirements.',
  announcementMessages: [
    'MK Traders Multi-Category Marketplace',
    'Rice & Grains · Honey · Spices & Masala · Clothing · Copper & Brass · Gate Hardware',
    'Retail Packs & Wholesale Bulk Pricing',
    'Pan-India Dispatch & Export Quotations',
  ],
  freeShippingThresholdINR: BUSINESS_CONFIG.domesticShipping.freeThresholdINR,
  standardShippingINR: BUSINESS_CONFIG.domesticShipping.standardRateINR,
  expressShippingINR: BUSINESS_CONFIG.domesticShipping.expressRateINR,
  gstPercent: BUSINESS_CONFIG.domesticShipping.estimatedGstPercent,
  enabledPaymentMethods: {
    cod: true,
    upi: true,
    card: true,
    netbanking: true,
    international_card: true,
    paypal: false,
    bank_transfer: true,
  },
};

export const CANONICAL_PRODUCTION_ORIGIN = 'https://mktraders.cc';

const MK_TRADERS_KNOWN_HOSTS = new Set([
  'mktraders.cc',
  'www.mktraders.cc',
  'mktraders.in',
  'www.mktraders.in',
]);

export function isNonCanonicalDevHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '[::1]' ||
    host.endsWith('.workers.dev') ||
    host.endsWith('.run.app')
  );
}

/**
 * Normalizes a candidate origin/URL into a clean HTTPS origin for metadata, sitemaps, and links.
 * Rewrites www.mktraders.cc, http://mktraders.cc, and legacy mktraders.in domains to https://mktraders.cc
 * and rejects workers.dev / run.app / localhost / placeholder hostnames.
 */
export function normalizeSiteOrigin(raw?: string | null): string | null {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower.includes('example.com') ||
    lower.includes('mktraders-example') ||
    lower.includes('placeholder') ||
    lower.includes('your-domain') ||
    lower.includes('your-project')
  ) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (isNonCanonicalDevHostname(host)) {
      return null;
    }
    if (MK_TRADERS_KNOWN_HOSTS.has(host)) {
      return CANONICAL_PRODUCTION_ORIGIN;
    }
    return `https://${parsed.host}`;
  } catch {
    return null;
  }
}

export function getCanonicalSiteOrigin(): string {
  return normalizeSiteOrigin(process.env.NEXT_PUBLIC_SITE_URL) || CANONICAL_PRODUCTION_ORIGIN;
}

export function isPlaceholderCredentialValue(value?: string | null): boolean {
  const trimmed = (value || '').trim();
  if (!trimmed) return true;
  return /\[insert|placeholder|example\.com/i.test(trimmed);
}

export function areBankTransferDetailsConfigured(): boolean {
  const b = BUSINESS_CONFIG.bankTransferPlaceholders;
  return (
    !isPlaceholderCredentialValue(b.accountName) &&
    !isPlaceholderCredentialValue(b.bankName) &&
    !isPlaceholderCredentialValue(b.accountNumber) &&
    !isPlaceholderCredentialValue(b.ifscCode)
  );
}

/**
 * Promotional code entry is currently disabled across the storefront and API.
 */
export function isDemoPromosEnabled(
  _enableFlag?: string | null,
  _isProduction = false,
): boolean {
  return false;
}

export function isClientDemoPromosEnabled(): boolean {
  return false;
}

/**
 * Normalizes a WhatsApp phone number to digits only with India country code (91) applied when 10 digits.
 */
export function normalizeWhatsAppDigits(rawWhatsapp?: string | null): string {
  const cleaned = (rawWhatsapp || '').replace(/\D/g, '');
  if (cleaned && !/^(91)?0+$/.test(cleaned)) {
    return cleaned.length === 10 ? `91${cleaned}` : cleaned;
  }
  return BUSINESS_CONFIG.whatsappPlaceholder.replace(/\D/g, '');
}

/**
 * Strips non-numeric characters (preserving leading +) to build a valid clickable tel: link.
 * Falls back to the primary configured business telephone when empty or placeholder zeroes.
 */
export function buildTelHref(rawPhone?: string | null): string {
  const trimmed = (rawPhone || '').trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (!digits || /^(91)?0+$/.test(digits)) {
    return `tel:+${BUSINESS_CONFIG.phonePlaceholder.replace(/\D/g, '')}`;
  }
  return `tel:${hasPlus ? '+' : digits.length === 10 ? '+91' : ''}${digits}`;
}

/**
 * Builds a clean WhatsApp chat link (`https://wa.me/<digits>`) for direct messaging.
 */
export function buildWhatsAppChatUrl(rawWhatsapp?: string | null, text?: string): string {
  const digits = normalizeWhatsAppDigits(rawWhatsapp);
  if (text && text.trim()) {
    return `https://wa.me/${digits}?text=${encodeURIComponent(text.trim())}`;
  }
  return `https://wa.me/${digits}`;
}

/**
 * Builds a WhatsApp link with a prefilled product bulk enquiry message.
 */
export function buildWhatsAppEnquiryUrl(
  rawWhatsapp: string,
  productName: string,
  options?: { variantLabel?: string; productUrl?: string },
): string {
  const variantSegment = options?.variantLabel ? ` (${options.variantLabel})` : '';
  const urlSegment = options?.productUrl ? `\nProduct link: ${options.productUrl}` : '';
  const message = `Hello MK Traders, I am interested in bulk purchasing ${productName}${variantSegment}. Please share the available quantities, wholesale pricing and other details.${urlSegment}`;
  return buildWhatsAppChatUrl(rawWhatsapp, message);
}

export function formatCoordinate(coord: number): string {
  return Number(coord).toFixed(7);
}

export function resolveShowroomLocation(settings?: Partial<BusinessSettings>): {
  label: string;
  latitude: number;
  longitude: number;
  latText: string;
  lngText: string;
} {
  const rawLat = settings?.showroomLatitude;
  const rawLng = settings?.showroomLongitude;
  const latitude =
    typeof rawLat === 'number' && Number.isFinite(rawLat) && rawLat >= -90 && rawLat <= 90
      ? rawLat
      : BUSINESS_CONFIG.showroom.latitude;
  const longitude =
    typeof rawLng === 'number' && Number.isFinite(rawLng) && rawLng >= -180 && rawLng <= 180
      ? rawLng
      : BUSINESS_CONFIG.showroom.longitude;
  const label =
    typeof settings?.showroomLabel === 'string' && settings.showroomLabel.trim()
      ? settings.showroomLabel.trim()
      : BUSINESS_CONFIG.showroom.label;

  return {
    label,
    latitude,
    longitude,
    latText: formatCoordinate(latitude),
    lngText: formatCoordinate(longitude),
  };
}

export function buildGoogleMapsEmbedUrl(latitude: number, longitude: number, zoom = 17): string {
  return `https://www.google.com/maps?q=${formatCoordinate(latitude)},${formatCoordinate(longitude)}&z=${zoom}&output=embed`;
}

export function buildGoogleMapsPlaceUrl(latitude: number, longitude: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${formatCoordinate(latitude)},${formatCoordinate(longitude)}`;
}

export function buildGoogleMapsDirectionsUrl(latitude: number, longitude: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${formatCoordinate(latitude)},${formatCoordinate(longitude)}`;
}

export const REGIONS: RegionOption[] = [
  {
    countryCode: 'IN',
    countryName: 'India',
    currency: 'INR',
    symbol: '₹',
    rateFromINR: 1,
    isDomestic: true,
  },
  {
    countryCode: 'US',
    countryName: 'United States',
    currency: 'USD',
    symbol: '$',
    rateFromINR: 0.012,
    isDomestic: false,
  },
  {
    countryCode: 'GB',
    countryName: 'United Kingdom',
    currency: 'GBP',
    symbol: '£',
    rateFromINR: 0.0095,
    isDomestic: false,
  },
  {
    countryCode: 'EU',
    countryName: 'European Union',
    currency: 'EUR',
    symbol: '€',
    rateFromINR: 0.011,
    isDomestic: false,
  },
  {
    countryCode: 'AE',
    countryName: 'United Arab Emirates',
    currency: 'AED',
    symbol: 'AED ',
    rateFromINR: 0.044,
    isDomestic: false,
  },
  {
    countryCode: 'SG',
    countryName: 'Singapore',
    currency: 'SGD',
    symbol: 'S$',
    rateFromINR: 0.016,
    isDomestic: false,
  },
  {
    countryCode: 'AU',
    countryName: 'Australia',
    currency: 'AUD',
    symbol: 'A$',
    rateFromINR: 0.0185,
    isDomestic: false,
  },
  {
    countryCode: 'CA',
    countryName: 'Canada',
    currency: 'CAD',
    symbol: 'CA$',
    rateFromINR: 0.0165,
    isDomestic: false,
  },
  {
    countryCode: 'JP',
    countryName: 'Japan',
    currency: 'JPY',
    symbol: '¥',
    rateFromINR: 1.82,
    isDomestic: false,
  },
  {
    countryCode: 'KW',
    countryName: 'Kuwait',
    currency: 'KWD',
    symbol: 'KWD ',
    rateFromINR: 0.0037,
    isDomestic: false,
  },
];

export const INDIAN_STATES = [
  'Andhra Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Delhi NCR',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Tamil Nadu',
  'Telangana',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
];

export const INTERNATIONAL_COUNTRIES = [
  { code: 'US', name: 'United States' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'AE', name: 'United Arab Emirates' },
  { code: 'SG', name: 'Singapore' },
  { code: 'DE', name: 'Germany' },
  { code: 'FR', name: 'France' },
  { code: 'NL', name: 'Netherlands' },
  { code: 'CA', name: 'Canada' },
  { code: 'AU', name: 'Australia' },
  { code: 'SA', name: 'Saudi Arabia' },
  { code: 'JP', name: 'Japan' },
  { code: 'OTHER', name: 'Other Destination Country' },
];

export function formatMoney(amountINR: number, region: RegionOption): string {
  const converted = amountINR * region.rateFromINR;
  if (region.currency === 'INR') {
    return `${region.symbol}${Math.round(converted).toLocaleString('en-IN')}`;
  }
  const decimals = region.currency === 'JPY' ? 0 : region.currency === 'KWD' ? 3 : 2;
  return `${region.currency} ${converted.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function getRegionByCurrency(code: CurrencyCode): RegionOption {
  return REGIONS.find((r) => r.currency === code) || REGIONS[0];
}

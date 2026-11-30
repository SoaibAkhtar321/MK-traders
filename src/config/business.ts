import { BusinessSettings, CurrencyCode, RegionOption } from '../types/store';

/**
 * Editable Business Configuration for MK Traders
 * Official contact details can also be updated live from the Admin Panel (/admin).
 */
export const BUSINESS_CONFIG = {
  brandName: 'MK Traders',
  legalNamePlaceholder: 'MK Traders [Insert Registered Legal Entity Name]',
  tagline: 'Indian Multi-Category Retail & Bulk Marketplace',
  websiteUrlPlaceholder: 'https://www.mktraders-example.com',
  emailPlaceholder: 'sales@mktraders-example.com',
  exportEmailPlaceholder: 'exports@mktraders-example.com',
  phonePlaceholder: '+91 00000 00000',
  whatsappPlaceholder: '+91 00000 00000',
  addressPlaceholder: '[Street Address, Commercial Area, City, State – PIN Code, India]',
  businessHoursPlaceholder: 'Monday – Saturday, 09:30 AM – 06:30 PM IST',
  credentialsPlaceholders: {
    gstin: '[Insert GSTIN Number]',
    iec: '[Insert Import Export Code (IEC)]',
    fssai: '[Insert FSSAI License Number]',
    msme: '[Insert Udyam / Business Registration]',
  },
  bankTransferPlaceholders: {
    accountName: 'MK Traders [Beneficiary Placeholder]',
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
  demoPromoCodes: {
    DEMO10: { percentOff: 10, label: '10% Trade Discount' },
    WELCOME5: { percentOff: 5, label: '5% Welcome Offer' },
  } as Record<string, { percentOff: number; label: string }>,
};

export const DEFAULT_BUSINESS_SETTINGS: BusinessSettings = {
  brandName: BUSINESS_CONFIG.brandName,
  phoneNumber: BUSINESS_CONFIG.phonePlaceholder,
  whatsappNumber: BUSINESS_CONFIG.whatsappPlaceholder,
  salesEmail: BUSINESS_CONFIG.emailPlaceholder,
  exportEmail: BUSINESS_CONFIG.exportEmailPlaceholder,
  address: BUSINESS_CONFIG.addressPlaceholder,
  businessHours: BUSINESS_CONFIG.businessHoursPlaceholder,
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
    bank_transfer: true,
  },
};

/**
 * Strips non-numeric characters (preserving leading +) to build a valid clickable tel: link.
 */
export function buildTelHref(rawPhone: string): string {
  const trimmed = (rawPhone || '').trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return 'tel:+910000000000';
  return `tel:${hasPlus ? '+' : ''}${digits}`;
}

/**
 * Builds a WhatsApp link with a prefilled product bulk enquiry message.
 * Uses wa.me/<digits> when a real WhatsApp number is configured, or api.whatsapp.com/send?text=... as fallback.
 */
export function buildWhatsAppEnquiryUrl(
  rawWhatsapp: string,
  productName: string,
  options?: { variantLabel?: string; productUrl?: string },
): string {
  const digits = (rawWhatsapp || '').replace(/\D/g, '');
  const variantSegment = options?.variantLabel ? ` (${options.variantLabel})` : '';
  const urlSegment = options?.productUrl ? `\nProduct link: ${options.productUrl}` : '';
  const message = `Hello MK Traders, I am interested in bulk purchasing ${productName}${variantSegment}. Please share the available quantities, wholesale pricing and other details.${urlSegment}`;
  const encoded = encodeURIComponent(message);

  // If digits exist and are not purely placeholder zeros, target that exact number directly
  if (digits.length >= 8 && !/^910+$|^0+$/.test(digits)) {
    return `https://wa.me/${digits}?text=${encoded}`;
  }
  return `https://wa.me/${digits || '910000000000'}?text=${encoded}`;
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
    rateFromINR: 0.0094,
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
  return `${region.symbol}${converted.toFixed(2)}`;
}

export function getRegionByCurrency(code: CurrencyCode): RegionOption {
  return REGIONS.find((r) => r.currency === code) || REGIONS[0];
}

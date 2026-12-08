/**
 * Canonical Legal Policy Versions & Customer Consent Metadata
 *
 * Shared across the Next.js storefront and Cloudflare Worker API so client
 * disclosures, server-side validation, and append-only database records stay
 * strictly synchronized.
 */

export const LEGAL_POLICY_VERSION = '2026-04-v1';
export const PRIVACY_POLICY_VERSION = '2026-04-v1';
export const TERMS_POLICY_VERSION = '2026-04-v1';
export const LEGAL_POLICY_LAST_UPDATED = 'April 2026';

export type ConsentCategory =
  | 'terms_and_privacy'
  | 'marketing_communications'
  | 'order_terms_acknowledgement'
  | 'enquiry_privacy_notice';

export type ConsentStatus = 'granted' | 'withdrawn';

export type ConsentSource =
  | 'signup'
  | 'oauth_acknowledgement'
  | 'account_settings'
  | 'checkout'
  | 'payment'
  | 'contact_form'
  | 'bulk_enquiry'
  | 'product_enquiry'
  | 'restock_alert';

export const VALID_CONSENT_CATEGORIES: ReadonlySet<ConsentCategory> = new Set([
  'terms_and_privacy',
  'marketing_communications',
  'order_terms_acknowledgement',
  'enquiry_privacy_notice',
]);

export const VALID_CONSENT_STATUSES: ReadonlySet<ConsentStatus> = new Set([
  'granted',
  'withdrawn',
]);

export const VALID_CONSENT_SOURCES: ReadonlySet<ConsentSource> = new Set([
  'signup',
  'oauth_acknowledgement',
  'account_settings',
  'checkout',
  'payment',
  'contact_form',
  'bulk_enquiry',
  'product_enquiry',
  'restock_alert',
]);

export const CONSENT_PURPOSES: Record<ConsentCategory, string> = {
  terms_and_privacy:
    'Account creation and service usage governed by MK Traders Terms and Conditions and Privacy Policy.',
  marketing_communications:
    'Optional promotional updates, seasonal offers, and new catalogue announcements from MK Traders.',
  order_terms_acknowledgement:
    'Order placement, payment processing, billing, and fulfilment under MK Traders Terms and Conditions and Privacy Policy.',
  enquiry_privacy_notice:
    'Processing contact, wholesale, export, product, or restock enquiry details to respond to the customer request.',
};

export interface CustomerConsentRecord {
  id: string;
  userId?: string | null;
  referenceId?: string | null;
  category: ConsentCategory;
  purpose: string;
  status: ConsentStatus;
  policyVersion: string;
  source: ConsentSource;
  createdAt: string;
}

export interface CustomerConsentSummary {
  currentPolicyVersion: string;
  hasAcceptedCurrentPolicy: boolean;
  acceptedPolicyVersion: string | null;
  acceptedAt: string | null;
  marketingOptIn: boolean;
  marketingUpdatedAt: string | null;
  history: CustomerConsentRecord[];
}

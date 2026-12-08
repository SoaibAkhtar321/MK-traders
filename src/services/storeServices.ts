import { BUSINESS_CONFIG } from '../config/business';
import { LEGAL_POLICY_VERSION, type ConsentSource } from '../config/legal';
import { CATEGORIES } from '../data/categories';
import {
  getBalancedFeaturedProducts,
  getNewArrivalProducts,
  getPopularProducts,
  PRODUCTS,
} from '../data/products';
import {
  CategoryInfo,
  CategorySlug,
  DemoOrderRecord,
  EnquiryStatus,
  PaymentMethodId,
  Product,
  TradeEnquiryRecord,
} from '../types/store';

/**
 * Service abstraction layer connecting storefront UI with the Express backend API
 * and browser fallback storage.
 */

export const DEMO_ORDERS_STORAGE_KEY = 'mk_traders_demo_orders_v1';
export const ENQUIRY_STORAGE_KEY = 'mk_traders_demo_enquiries_v1';

export const catalogService = {
  getAllProducts(): Product[] {
    return PRODUCTS;
  },

  getBestsellers(): Product[] {
    return PRODUCTS.filter((p) => p.bestseller);
  },

  getBalancedFeatured(perCategory = 2): Product[] {
    return getBalancedFeaturedProducts(perCategory);
  },

  getNewArrivals(limit = 10): Product[] {
    return getNewArrivalProducts(limit);
  },

  getPopularProducts(limit = 10): Product[] {
    return getPopularProducts(limit);
  },

  getProductBySlug(slug: string): Product | undefined {
    return PRODUCTS.find((p) => p.slug === slug);
  },

  getProductsByCategory(slug: CategorySlug): Product[] {
    return PRODUCTS.filter((p) => p.category === slug);
  },

  getAllCategories(): CategoryInfo[] {
    return CATEGORIES;
  },
};

export interface TradeEnquiryPayload {
  type: 'general' | 'wholesale' | 'international';
  name: string;
  email: string;
  phone: string;
  company?: string;
  country?: string;
  destinationPort?: string;
  incoterms?: string;
  categoryInterest?: string;
  productId?: string;
  productSlug?: string;
  productName?: string;
  variantLabel?: string;
  estimatedQuantity?: string;
  packagingPreference?: string;
  message: string;
  turnstileToken?: string | null;
  marketingConsent?: boolean;
  policyVersion?: string;
  consentSource?: ConsentSource;
}

export interface TradeEnquiryReceipt {
  referenceId: string;
  submittedAt: string;
  type: TradeEnquiryPayload['type'];
}

export type SubmitEnquiryResult =
  | { ok: true; receipt: TradeEnquiryReceipt }
  | { ok: false; error: string; fieldErrors?: Record<string, string> };

export const enquiryService = {
  async submitBulkEnquiry(
    payload: TradeEnquiryPayload,
    accessToken?: string | null,
  ): Promise<SubmitEnquiryResult> {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (accessToken) {
        headers.Authorization = `Bearer ${accessToken}`;
      }

      const res = await fetch('/api/enquiries', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          type: payload.type,
          customerName: payload.name,
          phone: payload.phone,
          email: payload.email,
          company: payload.company,
          country: payload.country || 'India',
          categorySlug: payload.categoryInterest,
          productId: payload.productId,
          productSlug: payload.productSlug,
          productName: payload.productName,
          variantLabel: payload.variantLabel,
          requestedQuantity: payload.estimatedQuantity,
          packagingRequirement: payload.packagingPreference,
          message: payload.message,
          turnstileToken: payload.turnstileToken || undefined,
          marketingConsent: payload.marketingConsent === true,
          policyVersion: payload.policyVersion || LEGAL_POLICY_VERSION,
          consentSource: payload.consentSource,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          error: data?.error || 'Could not submit your enquiry. Please check the form and retry.',
          fieldErrors:
            data?.fieldErrors && typeof data.fieldErrors === 'object'
              ? (data.fieldErrors as Record<string, string>)
              : undefined,
        };
      }

      const receipt: TradeEnquiryReceipt = {
        referenceId: String(data.referenceId || `MKT-BLK-${Date.now()}`),
        submittedAt: String(data.submittedAt || new Date().toISOString()),
        type: payload.type,
      };

      const record: TradeEnquiryRecord = {
        ...receipt,
        status: 'new',
        adminNotes: '',
        payload,
      };

      try {
        const existing = this.getEnquiries();
        localStorage.setItem(
          ENQUIRY_STORAGE_KEY,
          JSON.stringify(
            [record, ...existing.filter((e) => e.referenceId !== record.referenceId)].slice(0, 50),
          ),
        );
      } catch {
        // Ignore storage quota issues
      }

      return { ok: true, receipt };
    } catch {
      return {
        ok: false,
        error: 'Unable to reach the MK Traders enquiry service right now. Please try again or use WhatsApp.',
      };
    }
  },

  async submitEnquiry(
    payload: TradeEnquiryPayload,
    accessToken?: string | null,
  ): Promise<TradeEnquiryReceipt> {
    const result = await this.submitBulkEnquiry(payload, accessToken);
    if (result.ok) {
      return result.receipt;
    }
    throw new Error(result.error);
  },

  getEnquiries(): TradeEnquiryRecord[] {
    if (typeof window === 'undefined') return [];
    try {
      const parsed = JSON.parse(localStorage.getItem(ENQUIRY_STORAGE_KEY) || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed.map((item: TradeEnquiryRecord) => ({
        ...item,
        status: item.status || 'new',
      }));
    } catch {
      return [];
    }
  },

  persistEnquiries(records: TradeEnquiryRecord[]): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(ENQUIRY_STORAGE_KEY, JSON.stringify(records.slice(0, 50)));
    } catch {
      // Ignore storage errors
    }
  },

  updateEnquiryLocal(referenceId: string, patch: { status?: EnquiryStatus; adminNotes?: string }): TradeEnquiryRecord[] {
    const existing = this.getEnquiries();
    const updated = existing.map((e) =>
      e.referenceId === referenceId ? { ...e, ...patch, updatedAt: new Date().toISOString() } : e,
    );
    this.persistEnquiries(updated);
    return updated;
  },
};

export interface DemoPaymentResult {
  success: boolean;
  transactionRef?: string;
  errorMessage?: string;
}

export const paymentSandboxService = {
  async simulatePayment(
    method: PaymentMethodId,
    outcome: 'success' | 'failure',
  ): Promise<DemoPaymentResult> {
    await new Promise((resolve) => setTimeout(resolve, 450));

    if (outcome === 'failure') {
      const failureReasons: Record<PaymentMethodId, string> = {
        cod: 'Cash on Delivery is unavailable for this order.',
        upi: 'Online UPI payment gateway setup is pending.',
        card: 'Online card payment gateway setup is pending.',
        netbanking: 'Online net banking gateway setup is pending.',
        international_card: 'International card payment gateway setup is pending.',
        paypal: 'PayPal checkout gateway setup is pending.',
        bank_transfer: 'Bank transfer verification is pending.',
      };
      return {
        success: false,
        errorMessage: failureReasons[method],
      };
    }

    const ref = `SBX-TXN-${Math.floor(100000 + Math.random() * 900000)}`;
    return {
      success: true,
      transactionRef: ref,
    };
  },

  generateOrderNumber(): string {
    const year = new Date().getFullYear();
    const num = Math.floor(1000 + Math.random() * 9000);
    return `MKT-${year}-${num}`;
  },

  calculateDomesticShipping(
    subtotalINR: number,
    method: 'domestic_standard' | 'domestic_express',
    overrides?: { freeThresholdINR?: number; standardRateINR?: number; expressRateINR?: number },
  ): number {
    const freeThreshold = overrides?.freeThresholdINR ?? BUSINESS_CONFIG.domesticShipping.freeThresholdINR;
    const standardRate = overrides?.standardRateINR ?? BUSINESS_CONFIG.domesticShipping.standardRateINR;
    const expressRate = overrides?.expressRateINR ?? BUSINESS_CONFIG.domesticShipping.expressRateINR;

    if (method === 'domestic_express') {
      return expressRate;
    }
    if (subtotalINR >= freeThreshold) {
      return 0;
    }
    return standardRate;
  },

  persistDemoOrder(order: DemoOrderRecord): void {
    if (typeof window === 'undefined') return;
    try {
      const existing = this.getDemoOrders();
      const filtered = existing.filter((o) => o.orderNumber !== order.orderNumber);
      localStorage.setItem(DEMO_ORDERS_STORAGE_KEY, JSON.stringify([order, ...filtered].slice(0, 100)));
    } catch {
      // Ignore storage errors
    }
  },

  persistAllOrders(orders: DemoOrderRecord[]): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(DEMO_ORDERS_STORAGE_KEY, JSON.stringify(orders.slice(0, 100)));
    } catch {
      // Ignore storage errors
    }
  },

  getDemoOrders(): DemoOrderRecord[] {
    if (typeof window === 'undefined') return [];
    try {
      const parsed = JSON.parse(localStorage.getItem(DEMO_ORDERS_STORAGE_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },
};

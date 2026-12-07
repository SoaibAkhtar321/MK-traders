'use client';

import Link from 'next/link';
import { AlertCircle, Mail, MessageCircle, Phone } from 'lucide-react';
import { SeoHead } from '../components/SeoHead';
import {
  BUSINESS_CONFIG,
  buildTelHref,
  buildWhatsAppChatUrl,
} from '../config/business';
import { useStore } from '../context/StoreContext';
import type { BusinessSettings } from '../types/store';

export type PolicyType =
  | 'shipping'
  | 'returns'
  | 'cancellation'
  | 'privacy'
  | 'terms'
  | 'bulk-orders';

interface PolicySection {
  heading: string;
  paragraphs: string[];
}

function buildPolicies(
  settings: BusinessSettings,
): Record<
  PolicyType,
  {
    path: string;
    title: string;
    seoTitle: string;
    seoDescription: string;
    subtitle: string;
    requiresLegalReview: boolean;
    sections: PolicySection[];
  }
> {
  const brand = settings.brandName || BUSINESS_CONFIG.brandName;
  const salesEmail = settings.salesEmail || BUSINESS_CONFIG.emailPlaceholder;
  const exportEmail = settings.exportEmail || BUSINESS_CONFIG.exportEmailPlaceholder;
  const phone = settings.phoneNumber || BUSINESS_CONFIG.phonePlaceholder;
  const address = settings.address || BUSINESS_CONFIG.addressPlaceholder;

  return {
    shipping: {
      path: '/shipping-policy',
      title: 'Shipping & Delivery Policy',
      seoTitle: `Shipping & Delivery Policy | ${brand}`,
      seoDescription: `Domestic India dispatch guidelines and international export freight quotation workflow for ${brand}.`,
      subtitle:
        'Domestic retail & wholesale dispatch procedures alongside international export freight quotation terms.',
      requiresLegalReview: true,
      sections: [
        {
          heading: '1. Domestic Dispatch Within India',
          paragraphs: [
            `Orders placed with ${brand} across Rice & Grains, Natural Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware are packed in moisture-resistant, transit-safe cartons and dispatched via courier or surface freight partners. Dispatch timelines are shared with your order status updates or confirmed directly by our support desk.`,
            'Domestic shipping charges are calculated dynamically at checkout based on order value and chosen service level (Standard or Express). Free standard shipping applies automatically above the active store threshold.',
          ],
        },
        {
          heading: '2. International Orders & Export Freight',
          paragraphs: [
            'Cross-border shipments are never auto-quoted without confirmed carrier tariffs. Air cargo, sea LCL, and container shipments are quoted individually based on destination port, weight, packaging format, and agreed Incoterms (EXW, FOB India, or CIF).',
            'Overseas importers are responsible for verifying destination import permits, customs duties, and local clearances unless stated otherwise in a signed Sales Contract.',
          ],
        },
        {
          heading: '3. Inspection on Delivery',
          paragraphs: [
            'Please inspect outer cartons on delivery and report transit damage or seal tampering immediately with photographs so our support desk can initiate a carrier claim.',
          ],
        },
      ],
    },
    returns: {
      path: '/returns-policy',
      title: 'Return & Refund Policy',
      seoTitle: `Return & Refund Policy | ${brand}`,
      seoDescription: `Return, replacement, transit damage claim, and refund terms across food commodities, clothing, brassware, and hardware at ${brand}.`,
      subtitle:
        'Category-specific return eligibility distinguishing consumable food products from non-consumable merchandise.',
      requiresLegalReview: true,
      sections: [
        {
          heading: '1. Consumable Food Products (Rice, Honey, Spices & Masala)',
          paragraphs: [
            'For hygiene and food safety reasons, opened or unsealed packages of rice, honey, or spices cannot be returned.',
            'If an item arrives damaged, leaked, or materially different from your order, notify our support desk promptly upon delivery with unboxing photos and your order number.',
          ],
        },
        {
          heading: '2. Clothing, Copper & Brass Utensils, and Gate Hardware',
          paragraphs: [
            'Unused clothing with original tags, unused copper/brass utensils in original protective packaging, and uninstalled gate hardware fittings may qualify for return or exchange subject to quality inspection. Contact our support desk with your order reference to initiate verification.',
            'Subtle hammering variations in handcrafted copper/brass utensils and natural grain variations in agricultural goods are inherent qualities rather than defects.',
          ],
        },
        {
          heading: '3. Refund Processing',
          paragraphs: [
            `Approved refunds for prepaid online orders are credited back to the original payment instrument upon verification. Contact ${salesEmail} or ${phone} with your Order Number for refund status updates.`,
          ],
        },
      ],
    },
    cancellation: {
      path: '/cancellation-policy',
      title: 'Order Cancellation Policy',
      seoTitle: `Cancellation Policy | ${brand}`,
      seoDescription: `Rules and timelines for cancelling retail or wholesale orders with ${brand} before dispatch.`,
      subtitle: 'Clear pre-dispatch cancellation rules for retail orders and bulk trade bookings.',
      requiresLegalReview: true,
      sections: [
        {
          heading: '1. Pre-Dispatch Cancellations',
          paragraphs: [
            'Retail orders may be cancelled prior to packing and courier handover. Once a parcel has been marked Packed or Shipped in our fulfillment system, cancellation is no longer possible and standard return terms apply upon delivery.',
          ],
        },
        {
          heading: '2. How to Request Cancellation',
          paragraphs: [
            `Share your Order Number (e.g., MKT-2026-XXXX) and registered phone/email with our support desk at ${salesEmail} or call ${phone}.`,
          ],
        },
        {
          heading: '3. Bulk & Custom-Packed Orders',
          paragraphs: [
            'Custom-labelled, palletized, or bulk wholesale orders governed by a Proforma Invoice follow the cancellation milestones stated in that invoice.',
          ],
        },
      ],
    },
    privacy: {
      path: '/privacy-policy',
      title: 'Privacy Policy',
      seoTitle: `Privacy Policy | ${brand}`,
      seoDescription: `How ${brand} collects, uses, and protects customer order, address, and trade enquiry data.`,
      subtitle: 'How customer details, guest order tokens, and payment transactions are safeguarded.',
      requiresLegalReview: true,
      sections: [
        {
          heading: '1. Information We Collect',
          paragraphs: [
            `${brand} (${BUSINESS_CONFIG.legalNamePlaceholder}) collects only the information necessary to process orders, issue invoices, arrange deliveries, and respond to wholesale enquiries — including name, email address, phone number, delivery address, and optional GSTIN.`,
          ],
        },
        {
          heading: '2. Guest Checkout & Order Privacy',
          paragraphs: [
            'Guest checkout orders are protected by a randomly generated private access token stored in hashed form on our servers. Order details cannot be queried publicly using an order number alone.',
          ],
        },
        {
          heading: '3. Payment Security',
          paragraphs: [
            `${brand} never stores raw card numbers, CVVs, or UPI PINs. Online payments are processed through PCI-DSS compliant payment gateways (such as Razorpay, Stripe, or Cashfree) with cryptographic server-side signature verification.`,
          ],
        },
        {
          heading: '4. Data Access & Deletion Requests',
          paragraphs: [
            `To request updates or deletion of your account or contact records, email ${salesEmail} or write to ${address}.`,
          ],
        },
      ],
    },
    terms: {
      path: '/terms',
      title: 'Terms & Conditions',
      seoTitle: `Terms & Conditions | ${brand}`,
      seoDescription: `Commercial terms governing retail purchases, bulk enquiries, and website usage on ${brand}.`,
      subtitle: 'Terms governing website use, retail orders, pricing verification, and wholesale quotations.',
      requiresLegalReview: true,
      sections: [
        {
          heading: '1. Scope & Pricing Verification',
          paragraphs: [
            `These Terms & Conditions govern access to ${brand} operated by ${BUSINESS_CONFIG.legalNamePlaceholder}. Final payable totals for online orders are calculated and verified authoritatively on the server at checkout.`,
          ],
        },
        {
          heading: '2. Product Availability & Natural Variations',
          paragraphs: [
            'Agricultural harvests (rice, honey, spices) and handcrafted copper/brass utensils can exhibit minor seasonal or artisanal variations. Images are representative of the product grade and packaging.',
          ],
        },
        {
          heading: '3. Wholesale & Export Contracts',
          paragraphs: [
            'Container loads, trade pallets, and export consignments are governed by signed Proforma Invoices detailing specifications, Incoterms, and settlement terms.',
          ],
        },
        {
          heading: '4. Governing Law',
          paragraphs: [
            'These terms are governed by the laws of India, subject to the jurisdiction of competent courts in Rampur, Uttar Pradesh, India.',
          ],
        },
      ],
    },
    'bulk-orders': {
      path: '/bulk-orders',
      title: 'Bulk & Wholesale Ordering Guide',
      seoTitle: `Bulk & Wholesale Orders | ${brand}`,
      seoDescription: `How to place wholesale, dealer, contractor, and export bulk orders across all six ${brand} product categories.`,
      subtitle:
        'Direct multi-unit volume discounts online plus dedicated quotation support for traders, retailers, contractors, and exporters.',
      requiresLegalReview: false,
      sections: [
        {
          heading: '1. Automatic Volume Discounts Online',
          paragraphs: [
            'Selected bulk packaging options (such as 25 kg & 50 kg rice sacks, 5 kg & 25 kg honey containers, trade spice bags, wholesale apparel packs, copper/brass dozens, and contractor hardware boxes) automatically apply tiered volume discounts when you increase quantity on any product page or in your cart.',
          ],
        },
        {
          heading: '2. Custom Quotations & Proforma Invoices',
          paragraphs: [
            `For recurring commercial supply, mixed-category orders, private packaging, or full-load transport, click "Interested in Bulk Buying?" on any product page to connect directly via WhatsApp, phone (${phone}), or our bulk enquiry form.`,
          ],
        },
        {
          heading: '3. GST Billing & Export Documentation',
          paragraphs: [
            `Provide your company name and GSTIN during checkout or enquiry submission for B2B invoicing. International buyers can contact our export desk at ${exportEmail} for FOB / CIF quotations.`,
          ],
        },
      ],
    },
  };
}

export function PolicyPage({ type }: { type: PolicyType }) {
  const { businessSettings } = useStore();
  const policies = buildPolicies(businessSettings);
  const policy = policies[type];

  return (
    <>
      <SeoHead
        title={policy.seoTitle}
        description={policy.seoDescription}
        path={policy.path}
        breadcrumbs={[
          { name: 'Home', path: '/' },
          { name: policy.title, path: policy.path },
        ]}
      />

      <section className="bg-[#102B24] text-[#F6F1E7] border-b border-[#C4A46A]/25">
        <div className="mk-container-narrow py-14 lg:py-18">
          <nav aria-label="Breadcrumb" className="text-xs text-[#EAF1EC] mb-4 flex items-center gap-2">
            <Link href="/" className="hover:text-[#F0D89B]">Home</Link>
            <span aria-hidden="true">/</span>
            <span className="text-[#F6F1E7]">{policy.title}</span>
          </nav>
          <p className="eyebrow-label text-[#F0D89B] mb-2">
            {policy.requiresLegalReview ? 'Store Policy & Legal Information' : 'Trade & Wholesale Guide'}
          </p>
          <h1 className="font-serif text-4xl sm:text-5xl font-semibold text-white mb-3">
            {policy.title}
          </h1>
          <p className="text-sm text-[#F8F5EE]">{policy.subtitle}</p>
        </div>
      </section>

      <section className="py-12 lg:py-16 bg-[#F6F1E7]">
        <div className="mk-container-narrow">
          <div className="bg-white border border-[#DED6C6] p-6 sm:p-10 space-y-8">
            {policy.requiresLegalReview && (
              <div className="p-4 rounded-lg bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] flex items-start gap-2.5 leading-relaxed">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6A34]" />
                <div>
                  <strong className="font-semibold block">
                    Commercial &amp; Wholesale Contract Note
                  </strong>
                  Bulk wholesale consignments and export shipments are additionally governed by the terms confirmed on your signed Proforma Invoice.
                </div>
              </div>
            )}

            {policy.sections.map((section) => (
              <div key={section.heading} className="space-y-3">
                <h2 className="font-serif text-2xl font-semibold text-[#252821]">
                  {section.heading}
                </h2>
                {section.paragraphs.map((p, idx) => (
                  <p key={idx} className="text-sm sm:text-base text-[#262D25] leading-relaxed">
                    {p}
                  </p>
                ))}
              </div>
            ))}

            <div className="p-4 sm:p-5 rounded-xl bg-[#FAF8F3] border border-[#DED6C6] flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5 text-xs">
                <p className="font-bold text-[#141914]">
                  {businessSettings.brandName} Trade &amp; Order Support
                </p>
                <p className="text-[#2E352D]">{businessSettings.businessHours}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <a
                  href={buildTelHref(businessSettings.phoneNumber)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-[#173F32] text-[#173F32] font-semibold hover:bg-[#EDF3EF]"
                >
                  <Phone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{businessSettings.phoneNumber}</span>
                </a>
                <a
                  href={`mailto:${businessSettings.salesEmail}`}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-[#CFC6B4] text-[#141914] font-semibold hover:border-[#173F32] hover:text-[#173F32] break-all"
                >
                  <Mail className="w-3.5 h-3.5 shrink-0 text-[#173F32]" aria-hidden="true" />
                  <span>{businessSettings.salesEmail}</span>
                </a>
                <a
                  href={buildWhatsAppChatUrl(businessSettings.whatsappNumber)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#25D366] hover:bg-[#1FB858] text-[#0B2214] font-bold"
                >
                  <MessageCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Chat on WhatsApp</span>
                </a>
              </div>
            </div>

            <div className="pt-6 border-t border-[#DED6C6] flex flex-wrap gap-5 text-xs font-semibold text-[#173F32]">
              <Link href="/shipping-policy" className="hover:underline">Shipping Policy</Link>
              <Link href="/returns-policy" className="hover:underline">Return &amp; Refund</Link>
              <Link href="/cancellation-policy" className="hover:underline">Cancellation Policy</Link>
              <Link href="/privacy-policy" className="hover:underline">Privacy Policy</Link>
              <Link href="/terms" className="hover:underline">Terms &amp; Conditions</Link>
              <Link href="/bulk-orders" className="hover:underline">Bulk Orders</Link>
              <Link href="/contact" className="hover:underline">Contact Us</Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

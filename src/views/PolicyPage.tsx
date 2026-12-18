'use client';

import Link from 'next/link';
import { AlertCircle, Mail, MessageCircle, Phone } from 'lucide-react';
import { SeoHead } from '../components/SeoHead';
import {
  BUSINESS_CONFIG,
  buildTelHref,
  buildWhatsAppChatUrl,
} from '../config/business';
import {
  LEGAL_POLICY_LAST_UPDATED,
  PRIVACY_POLICY_VERSION,
  TERMS_POLICY_VERSION,
} from '../config/legal';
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
  bullets?: string[];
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
    versionLabel?: string;
    requiresLegalReview: boolean;
    sections: PolicySection[];
  }
> {
  const brand = settings.brandName || BUSINESS_CONFIG.brandName;
  const legalName = BUSINESS_CONFIG.legalNamePlaceholder;
  const websiteUrl = BUSINESS_CONFIG.websiteUrlPlaceholder;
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
      versionLabel: `Policy Version ${TERMS_POLICY_VERSION} · Last Updated ${LEGAL_POLICY_LAST_UPDATED}`,
      requiresLegalReview: true,
      sections: [
        {
          heading: '1. Domestic Dispatch Within India',
          paragraphs: [
            `Orders placed with ${brand} across Rice & Grains, Natural Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware are packed in moisture-resistant, transit-safe cartons and dispatched via courier or surface freight partners. Dispatch timelines are shared with your order status updates or confirmed directly by our support desk ([Exact standard dispatch SLA to be confirmed by MK Traders]).`,
            'Domestic shipping charges are calculated dynamically at checkout based on order value and chosen service level (Standard or Express). Free standard shipping applies automatically above the active store threshold shown at checkout.',
          ],
        },
        {
          heading: '2. International Orders & Export Freight',
          paragraphs: [
            'Cross-border shipments are never auto-quoted without confirmed carrier tariffs. Air cargo, sea LCL, and container shipments are quoted individually based on destination port, weight, packaging format, and agreed Incoterms (EXW, FOB India, or CIF).',
            'Overseas importers are responsible for verifying destination import permits, customs duties, and local clearances unless stated otherwise in a signed Sales Contract or Proforma Invoice.',
          ],
        },
        {
          heading: '3. Delivery Attempts & Inspection on Receipt',
          paragraphs: [
            'Customers are responsible for providing accurate delivery addresses, PIN codes, and reachable phone numbers. Please inspect outer cartons upon delivery and report transit damage or seal tampering promptly with unboxing photographs and your order number so our support desk can assist with verification or carrier claims.',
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
      versionLabel: `Policy Version ${TERMS_POLICY_VERSION} · Last Updated ${LEGAL_POLICY_LAST_UPDATED}`,
      requiresLegalReview: true,
      sections: [
        {
          heading: '1. Consumable Food Products (Rice, Honey, Spices & Masala)',
          paragraphs: [
            'For hygiene and food safety reasons, opened, unsealed, or partially used packages of rice, honey, or spices cannot be returned.',
            'If a consumable item arrives damaged, leaked, expired, or materially different from your order, notify our support desk promptly upon delivery ([Exact claim window in days to be confirmed by MK Traders]) with clear photographs and your order number.',
          ],
        },
        {
          heading: '2. Clothing, Copper & Brass Utensils, and Gate Hardware',
          paragraphs: [
            'Unused clothing with original tags, unused copper and brass utensils in original protective packaging, and uninstalled gate hardware fittings may qualify for return or exchange subject to physical quality inspection ([Exact return window in days to be confirmed by MK Traders]). Contact our support desk with your order reference before sending any item back.',
            'Subtle hammering variations in handcrafted copper/brass utensils and natural grain or colour variations in agricultural goods are inherent characteristics rather than manufacturing defects.',
          ],
        },
        {
          heading: '3. Refund Processing',
          paragraphs: [
            `Approved refunds for prepaid online orders are initiated back to the original payment instrument upon return verification or confirmed pre-dispatch cancellation ([Exact bank/gateway settlement timeline in business days to be confirmed by MK Traders]). For Cash on Delivery orders, approved refunds are coordinated through verified bank or UPI transfer details confirmed by the customer. Contact ${salesEmail} or ${phone} with your Order Number for status updates.`,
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
      versionLabel: `Policy Version ${TERMS_POLICY_VERSION} · Last Updated ${LEGAL_POLICY_LAST_UPDATED}`,
      requiresLegalReview: true,
      sections: [
        {
          heading: '1. Pre-Dispatch Cancellations',
          paragraphs: [
            'Retail orders may be cancelled prior to packing and courier handover. Once a parcel has been marked Packed or Shipped in our fulfillment system, cancellation is no longer possible and our Return & Refund Policy applies upon delivery.',
          ],
        },
        {
          heading: '2. How to Request Cancellation',
          paragraphs: [
            `Signed-in customers can view order status in their Account dashboard, or share your Order Number (e.g., MKT-2026-XXXX) and registered phone/email with our support desk at ${salesEmail} or call ${phone}.`,
          ],
        },
        {
          heading: '3. Bulk, Wholesale & Export Orders',
          paragraphs: [
            'Custom-labelled, palletized, or bulk wholesale and export orders governed by a Proforma Invoice follow the cancellation milestones stated in that invoice.',
          ],
        },
      ],
    },
    privacy: {
      path: '/privacy-policy',
      title: 'Privacy Policy',
      seoTitle: `Privacy Policy | ${brand}`,
      seoDescription: `DPDP Act 2023 aligned Privacy Policy explaining how ${brand} collects, uses, protects, and manages customer personal data, consent, and rights.`,
      subtitle:
        'Aligned with India’s Digital Personal Data Protection (DPDP) Act, 2023 — clear, honest disclosures on how MK Traders collects, uses, stores, and protects your personal data.',
      versionLabel: `Policy Version ${PRIVACY_POLICY_VERSION} · Last Updated ${LEGAL_POLICY_LAST_UPDATED}`,
      requiresLegalReview: true,
      sections: [
        {
          heading: '1. Who We Are & Scope of This Policy',
          paragraphs: [
            `This Privacy Policy explains how ${brand}, operated by ${legalName} (${address}), collects, processes, stores, and safeguards personal data when you browse ${websiteUrl}, create an account, place an order, submit an enquiry, subscribe to restock alerts, or communicate with our support and trade desk.`,
            'As a Data Fiduciary under India’s Digital Personal Data Protection (DPDP) Act, 2023, we process your personal data only for lawful, specified purposes with transparent notice and consent where required.',
          ],
        },
        {
          heading: '2. Personal Data We Collect',
          paragraphs: [
            'We collect only the personal data genuinely required for operating our storefront, fulfilling orders, securing accounts, and responding to customer requests:',
          ],
          bullets: [
            'Account & Identity Data: Full name, email address, phone number (optional), company name (optional), and authentication identifiers provided through email/password signup or Google Sign-In.',
            'Order, Billing & Delivery Data: Recipient name, delivery and billing addresses, PIN/postal code, city, state, country, contact phone, optional GSTIN/tax ID, order notes, and purchased items.',
            'Payment & Transaction References: Payment method selection, gateway order/payment/refund reference IDs, payment status, and manual bank transfer proof uploads when applicable. We do NOT collect or store raw debit/credit card numbers, CVV codes, or UPI PINs.',
            'Customer Enquiries & Restock Alerts: Name, phone/WhatsApp number, email address, company name, destination/country, product interest, quantity requirements, and messages submitted via Contact, Bulk Quote, Product Enquiry, or Back-in-Stock Alert forms.',
            'Verified Product Reviews & Push Notifications: Reviewer display name, rating, and review content (restricted to verified purchasers), plus browser Web Push subscription endpoints only when you explicitly grant browser notification permission.',
            'Consent & Security Records: Policy version accepted, timestamp, consent category (terms, order acknowledgement, enquiry notice, optional marketing), grant/withdrawal history, and server-side security logs (such as IP-based rate-limiting hashes and anti-bot verification results).',
          ],
        },
        {
          heading: '3. How We Collect Your Data',
          paragraphs: [
            'We collect personal data directly from you when you fill out signup, checkout, address book, contact, bulk quote, product enquiry, review, or restock alert forms; when you sign in using Google OAuth; when you communicate with us by phone, email, or WhatsApp; and automatically in limited technical form (such as browser storage for your shopping cart and security rate-limiting counters on our API).',
          ],
        },
        {
          heading: '4. Purpose & Lawful Basis for Processing',
          paragraphs: [
            'We use your personal data strictly for the following specified purposes:',
          ],
          bullets: [
            'Creating, authenticating, and securing your customer account and saved addresses.',
            'Verifying product pricing, stock availability, and processing retail, wholesale, or export orders.',
            'Coordinating packing, domestic courier or export freight delivery, GST invoicing, cancellations, returns, and refunds.',
            'Sending strictly transactional order, payment, verification, and account security notifications.',
            'Responding to your Contact, Wholesale, Export, Product Enquiry, or Back-in-Stock requests.',
            'Preventing fraud, duplicate payment/refund abuse, unauthorized account access, and automated spam.',
            'Complying with Indian statutory, tax (GST), accounting, and export (IEC) obligations.',
            'Sending optional promotional updates or seasonal offers ONLY if you have separately opted in — and stopping promptly if you withdraw consent.',
          ],
        },
        {
          heading: '5. Payment Processing & Financial Security',
          paragraphs: [
            `${brand} never sees, collects, or stores raw card numbers, CVV/CVC security codes, netbanking passwords, or UPI PINs. When online payment gateways are activated on this storefront (such as Razorpay, PayPal, Stripe, or Cashfree), sensitive payment credentials are entered directly into the gateway’s PCI-DSS compliant checkout interface and verified cryptographically via server-side signatures and webhooks.`,
            'Note on Pending Integrations: Certain online payment gateways or bank transfer details may be marked as pending configuration until live merchant credentials are attached by MK Traders. During such times, only active and enabled payment options shown at checkout (such as Cash on Delivery for eligible India orders or export quotation requests) are processed.',
          ],
        },
        {
          heading: '6. Cookies, Local Browser Storage & Tracking Disclosures',
          paragraphs: [
            `Honest Tracking Disclosure: As of ${LEGAL_POLICY_LAST_UPDATED}, ${brand} does NOT run optional advertising trackers, cross-site retargeting pixels, or third-party behavioral analytics tools (such as Google Analytics, Meta Pixel, or ad networks). Because no optional tracking cookies are active, we do not show a deceptive cookie toggle panel.`,
            'Strictly Essential Browser Storage Used by the Website:',
          ],
          bullets: [
            'Authentication Session Storage (Supabase Auth): Keeps signed-in customers authenticated securely using PKCE tokens.',
            'Shopping Cart, Wishlist & Storefront Preferences (localStorage): Remembers cart items, saved wishlist items, selected display currency/region, delivery PIN code, recently viewed products, and recent on-site search terms.',
            'Checkout & Order Confirmation Handoff (sessionStorage / localStorage): Preserves your checkout draft during payment and holds single-use private guest order tracking tokens so guest orders remain inaccessible to unauthorized third parties.',
            'Security & Optional Third-Party Embeds: Cloudflare Turnstile anti-bot challenges (when enabled) may place strictly necessary security tokens; an embedded Google Map on our Contact page loads map tiles from Google when you visit /contact; payment gateway scripts load only when you initiate live online payment.',
          ],
        },
        {
          heading: '7. Third-Party Service Providers & Data Sharing',
          paragraphs: [
            'We never sell your personal data to brokers or unrelated marketers. We share only the minimum data necessary with trusted infrastructure and fulfilment partners when required to deliver our services:',
          ],
          bullets: [
            'Supabase (Authentication & PostgreSQL Database): Stores customer accounts, orders, enquiries, and consent records with Row Level Security (RLS).',
            'Cloudflare (Workers API, Security/Turnstile & Optional R2 Media Storage): Runs API routing, rate-limiting protection, anti-bot verification, and secure media/payment-proof storage when configured.',
            'Payment Gateways (Razorpay, PayPal, Stripe, or Cashfree — when live credentials are configured): Processes online payments, refunds, and webhook verification.',
            'Transactional Notification & Delivery Partners (Resend/email providers when configured, Web Push browser endpoints if opted in, and domestic/international couriers or freight forwarders): Delivers order updates and physical shipments.',
          ],
        },
        {
          heading: '8. Data Retention',
          paragraphs: [
            'We retain personal data only as long as necessary to fulfil the purposes described above or as required by applicable Indian law:',
          ],
          bullets: [
            'Account & Profile Data: Retained while your account remains active or until you request account erasure, subject to statutory obligations.',
            'Order, Invoice, Payment & Refund Records: Retained for the duration required under Indian GST, income tax, accounting, and dispute-resolution laws.',
            'Enquiries & Restock Alerts: Retained while addressing your trade/product request and for reasonable business follow-up.',
            'Consent & Security Audit Records: Maintained as an append-only history to demonstrate compliance with DPDP Act 2023 notice, consent, and withdrawal obligations.',
          ],
        },
        {
          heading: '9. Data Security Safeguards',
          paragraphs: [
            'We apply practical technical and organizational safeguards including HTTPS/TLS encryption in transit, server-derived user authentication (never trusting client-supplied user IDs or admin roles), PostgreSQL Row Level Security (RLS), hashed guest order access tokens, cryptographic webhook signature verification, rate limiting, and restricted administrative access.',
            'While we take reasonable care to protect personal data, no internet transmission or storage system can be guaranteed 100% immune to all risks. Please protect your account password and notify us immediately if you suspect unauthorized access.',
          ],
        },
        {
          heading: '10. Your Rights Under India’s DPDP Act, 2023',
          paragraphs: [
            'Subject to applicable law and identity verification, you have the following rights regarding your personal data:',
          ],
          bullets: [
            'Right to Access Information: Request a summary of the personal data we hold about you and how it is processed.',
            'Right to Correction & Updating: Update your name, phone, company details, and saved addresses directly in your Account dashboard or by contacting us.',
            'Right to Erasure: Request deletion of personal data that is no longer required for the purpose collected or statutory compliance (such as GST/tax retention).',
            'Right to Withdraw Consent: Withdraw optional marketing communications consent at any time from Account → Profile & Security or by contacting us. Withdrawal does not affect the lawfulness of prior processing or essential transactional order communications.',
            'Right to Grievance Redressal & Nomination: Raise a privacy grievance with our designated contact below or nominate an individual in accordance with the DPDP Act, 2023.',
          ],
        },
        {
          heading: '11. Marketing Communications & Opt-Out',
          paragraphs: [
            'Promotional messages and seasonal offers are strictly optional and unchecked by default across all forms. Declining marketing consent will never prevent you from creating an account, placing an order, or submitting an enquiry. Signed-in customers can grant or withdraw marketing consent at any time inside Account → Profile & Security, and every change is logged with a timestamp in our append-only consent ledger. Transactional messages (order confirmations, shipping updates, verification emails, and security alerts) remain necessary to service your orders and account.',
          ],
        },
        {
          heading: '12. Children’s Privacy',
          paragraphs: [
            `${brand} is intended for retail and commercial buyers aged 18 years or older (or minors transacting strictly with verifiable parental or lawful guardian consent). We do not knowingly collect personal data from children under 18 without verifiable parental/guardian consent. If you believe a child has submitted personal data to us without consent, contact us promptly so we can review and delete it.`,
          ],
        },
        {
          heading: '13. Changes to This Privacy Policy',
          paragraphs: [
            `We may update this Privacy Policy periodically to reflect legal changes, new features, or activated service integrations. Every revision carries an updated Policy Version identifier (currently ${PRIVACY_POLICY_VERSION}) and Last Updated date. Material changes will be highlighted on this page and, where appropriate, signed-in customers may be asked to acknowledge the updated version.`,
          ],
        },
        {
          heading: '14. Privacy Contact & Grievance Officer (DPDP Act, 2023)',
          paragraphs: [
            `For privacy questions, data access/correction/erasure requests, consent withdrawals, or grievances, please contact ${legalName}:`,
            `Grievance Officer: [Name & Designation to be confirmed by MK Traders] · Dedicated Privacy Email: [To be confirmed by MK Traders — interim contact: ${salesEmail}] · Phone: ${phone} · Postal Address: ${address}.`,
            'We aim to acknowledge and respond to verified privacy requests and grievances within applicable timelines under Indian law ([Exact internal response SLA to be confirmed by MK Traders]).',
          ],
        },
      ],
    },
    terms: {
      path: '/terms',
      title: 'Terms & Conditions',
      seoTitle: `Terms & Conditions | ${brand}`,
      seoDescription: `Commercial Terms and Conditions governing website use, accounts, retail orders, payments, shipping, cancellations, returns, and wholesale trade on ${brand}.`,
      subtitle:
        'Clear, fair terms governing use of the MK Traders website, customer accounts, retail orders, payments, and wholesale/export enquiries.',
      versionLabel: `Policy Version ${TERMS_POLICY_VERSION} · Last Updated ${LEGAL_POLICY_LAST_UPDATED}`,
      requiresLegalReview: true,
      sections: [
        {
          heading: '1. Acceptance of Terms',
          paragraphs: [
            `These Terms & Conditions (“Terms”) govern your access to and use of ${websiteUrl} and all retail orders, customer accounts, and wholesale/export enquiries made with ${brand}, operated by ${legalName} (${address}). By creating an account, placing an order, or using our website, you agree to these Terms and acknowledge our Privacy Policy.`,
          ],
        },
        {
          heading: '2. Eligibility & Website Use',
          paragraphs: [
            'You confirm that you are legally competent to enter into binding contracts under the Indian Contract Act, 1872 (18 years of age or older, or transacting with lawful guardian supervision) and that all contact, billing, and delivery information you provide is accurate and truthful.',
          ],
        },
        {
          heading: '3. Customer Accounts & Security',
          paragraphs: [
            'You are responsible for maintaining the confidentiality of your account credentials and for activities carried out under your signed-in session. Notify us promptly if you suspect unauthorized account access. We reserve the right to suspend or restrict accounts involved in fraud, abuse, or repeated policy violations.',
          ],
        },
        {
          heading: '4. Product Descriptions, Grades & Natural Variations',
          paragraphs: [
            'We take care to present accurate product titles, pack weights, dimensions, and category specifications across Rice & Grains, Natural Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware. However, natural agricultural harvests (grain colour, aroma, honey crystallization, seasonal spice tones) and handcrafted copper/brass metalwork naturally exhibit minor variations between batches. Product photographs are representative of grade and packaging.',
          ],
        },
        {
          heading: '5. Pricing, Currency Display & Stock Availability',
          paragraphs: [
            'Catalog prices are anchored in Indian Rupees (INR). Foreign currency figures displayed for international visitors are indicative estimates; final payable totals, applicable discounts, shipping fees, and taxes are calculated and verified authoritatively on our server at checkout.',
            'All products and promotional offers remain subject to stock availability. In the event of an obvious technical pricing error or unexpected inventory shortage, we reserve the right to cancel the affected item/order before dispatch and refund any prepaid amount in full.',
          ],
        },
        {
          heading: '6. Order Placement & Acceptance',
          paragraphs: [
            'Submitting an order on the website constitutes an offer to purchase. An order is accepted once confirmed by our system (including payment verification for online orders or COD confirmation where applicable). Guest orders are issued a private tracking access token for secure status checks.',
          ],
        },
        {
          heading: '7. Payments & Gateway Status',
          paragraphs: [
            'Depending on active store configuration and delivery region, payment options may include Cash on Delivery (eligible India orders up to the active COD limit shown at checkout), domestic Indian online payments (UPI, Cards, Netbanking), international online payments (International Cards / PayPal when activated), or Bank Transfer / Proforma Invoice settlement.',
            'Where a payment method or gateway is still pending live configuration, it will not be charged online until officially activated. For bank transfer orders, dispatch proceeds only after payment receipt is verified by MK Traders.',
          ],
        },
        {
          heading: '8. Shipping & Delivery',
          paragraphs: [
            'Domestic shipping fees, free-shipping thresholds, courier dispatch, and international export freight quotation rules are governed by our Shipping & Delivery Policy (/shipping-policy), which forms an integral part of these Terms.',
          ],
        },
        {
          heading: '9. Cancellations',
          paragraphs: [
            'Pre-dispatch retail cancellations and Proforma Invoice cancellation terms for bulk/custom orders are governed by our Order Cancellation Policy (/cancellation-policy).',
          ],
        },
        {
          heading: '10. Returns & Refunds',
          paragraphs: [
            'Eligibility for returns, exchanges, transit-damage claims, and refund issuance across consumable food goods and non-consumable merchandise is governed by our Return & Refund Policy (/returns-policy).',
          ],
        },
        {
          heading: '11. Wholesale, Bulk & Export Enquiries',
          paragraphs: [
            'Commercial bulk purchases, dealer supplies, private-label packing, and international export shipments (EXW, FOB, or CIF) are additionally governed by the written quotation or signed Proforma Invoice issued by MK Traders. Where a signed Proforma Invoice specifies custom grading, payment milestones, or freight terms, those written commercial terms prevail for that consignment.',
          ],
        },
        {
          heading: '12. Prohibited Conduct & Website Misuse',
          paragraphs: [
            'You agree not to misuse the website by attempting unauthorized access to accounts or admin systems, bypassing server-side pricing/stock/rate-limit controls, submitting fraudulent payment proofs or abusive enquiries, scraping non-public data, or uploading malicious code.',
          ],
        },
        {
          heading: '13. Intellectual Property',
          paragraphs: [
            `The MK Traders name, official emblem/logo, storefront photographs, written product descriptions, and website layout belong to ${legalName} or its licensors. You may not copy, redistribute, or use our brand assets or genuine shop photographs for competing commercial purposes without prior written permission.`,
          ],
        },
        {
          heading: '14. Limitation of Liability & Force Majeure',
          paragraphs: [
            'To the fullest extent permitted by applicable Indian law, MK Traders shall not be liable for indirect, incidental, or consequential losses, or for delays caused by events beyond our reasonable control (including transport strikes, extreme weather, customs holds, or third-party payment/network outages). Nothing in these Terms limits statutory consumer rights that cannot lawfully be excluded under Indian law.',
          ],
        },
        {
          heading: '15. Privacy & Customer Consent',
          paragraphs: [
            'Your personal data and consent preferences are handled strictly in accordance with our Privacy Policy (/privacy-policy).',
          ],
        },
        {
          heading: '16. Changes to These Terms',
          paragraphs: [
            `We may update these Terms from time to time. Each revision displays its Policy Version (currently ${TERMS_POLICY_VERSION}) and Last Updated date. Continued use of the website or placement of new orders after updated Terms are published signifies acceptance of the revised Terms for subsequent transactions.`,
          ],
        },
        {
          heading: '17. Governing Law & Jurisdiction',
          paragraphs: [
            'These Terms and any dispute arising out of your use of the website or purchases from MK Traders are governed by the laws of India, subject to the jurisdiction of competent courts in Rampur, Uttar Pradesh, India.',
          ],
        },
        {
          heading: '18. Contact Information',
          paragraphs: [
            `Questions regarding these Terms or any order may be directed to ${legalName} at ${salesEmail}, ${phone}, or ${address}. Verified Registrations: GSTIN ${BUSINESS_CONFIG.credentialsPlaceholders.gstin} · IEC ${BUSINESS_CONFIG.credentialsPlaceholders.iec} · Udyam ${BUSINESS_CONFIG.credentialsPlaceholders.msme}.`,
          ],
        },
      ],
    },
    'bulk-orders': {
      path: '/bulk-orders',
      title: 'Bulk & Wholesale Ordering Guide',
      seoTitle: `Bulk & Wholesale Orders | ${brand}`,
      seoDescription: `Order 25 kg–50 kg bags, honey drums, wholesale apparel bundles, brassware dozens & hardware boxes or request custom B2B & export quotes from ${brand}.`,
      subtitle:
        'Bulk pack options plus dedicated quotation support via WhatsApp, phone, and enquiry forms for traders, retailers, contractors, and exporters.',
      requiresLegalReview: false,
      sections: [
        {
          heading: '1. Wholesale & Bulk Pack Supply',
          paragraphs: [
            'MK Traders supplies larger packaging options across our catalogue—including 25 kg & 50 kg rice sacks, bulk honey containers, trade spice bags, wholesale apparel packs, copper & brass sets, and contractor hardware boxes. Contact our team directly for custom wholesale rates on larger orders.',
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
  const { businessSettings, openQuoteModal } = useStore();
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
          <p className="text-sm text-[#F8F5EE] max-w-2xl leading-relaxed">{policy.subtitle}</p>
          {policy.versionLabel && (
            <p className="mt-3 text-xs text-[#E6C78B] font-medium tracking-wide">
              {policy.versionLabel}
            </p>
          )}
        </div>
      </section>

      <section className="py-12 lg:py-16 bg-[#F6F1E7]">
        <div className="mk-container-narrow">
          <div className="bg-white border border-[#DED6C6] rounded-2xl p-6 sm:p-10 space-y-8">
            {policy.requiresLegalReview && (
              <div className="p-4 rounded-xl bg-[#FBF5E8] border border-[#E5D2A8] text-xs text-[#594318] flex items-start gap-2.5 leading-relaxed">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6A34]" />
                <div>
                  <strong className="font-semibold block">
                    Transparency &amp; Commercial Note
                  </strong>
                  Bracketed fields marked &ldquo;[... to be confirmed by MK Traders]&rdquo; indicate operational details awaiting final confirmation by MK Traders. Bulk wholesale consignments and export shipments are additionally governed by the terms confirmed on your signed Proforma Invoice.
                </div>
              </div>
            )}

            {policy.sections.map((section) => (
              <div key={section.heading} className="space-y-3">
                <h2 className="font-serif text-xl sm:text-2xl font-semibold text-[#141914]">
                  {section.heading}
                </h2>
                {section.paragraphs.map((p, idx) => (
                  <p key={idx} className="text-sm sm:text-base text-[#262D25] leading-relaxed">
                    {p}
                  </p>
                ))}
                {section.bullets && section.bullets.length > 0 && (
                  <ul className="list-disc pl-5 space-y-2 text-sm sm:text-base text-[#262D25] leading-relaxed">
                    {section.bullets.map((bullet, bIdx) => (
                      <li key={bIdx}>{bullet}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}

            {type === 'bulk-orders' && (
              <div className="p-5 sm:p-6 rounded-xl bg-[#102B24] text-[#F6F1E7] border border-[#C4A46A]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-[#F0D89B]">
                    Commercial, Dealer &amp; Export Desk
                  </p>
                  <h3 className="font-serif text-xl sm:text-2xl font-semibold text-white">
                    Ready to request a custom bulk quotation?
                  </h3>
                  <p className="text-xs sm:text-sm text-[#EAF1EC] max-w-xl">
                    Share your product list, estimated volume, and delivery destination for tailored wholesale or export pricing.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
                    className="px-4 py-2.5 rounded-lg bg-[#C4A46A] hover:bg-[#DFC690] text-[#102B24] text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Request Bulk Quote
                  </button>
                  <Link
                    href="/categories"
                    className="px-4 py-2.5 rounded-lg border border-[#C4A46A]/50 text-[#F6F1E7] hover:bg-[#173F32] text-xs font-semibold transition-colors whitespace-nowrap"
                  >
                    Browse Categories
                  </Link>
                </div>
              </div>
            )}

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

            <div className="pt-6 border-t border-[#DED6C6] flex flex-wrap gap-x-5 gap-y-2 text-xs font-semibold text-[#173F32]">
              <Link href="/about" className="hover:underline">About Us</Link>
              <Link href="/contact" className="hover:underline">Contact Us</Link>
              <Link href="/faq" className="hover:underline">FAQs</Link>
              <Link href="/bulk-orders" className="hover:underline">Bulk Orders</Link>
              <Link href="/shipping-policy" className="hover:underline">Shipping Policy</Link>
              <Link href="/returns-policy" className="hover:underline">Returns Policy</Link>
              <Link href="/cancellation-policy" className="hover:underline">Cancellation Policy</Link>
              <Link href="/privacy-policy" className="hover:underline">Privacy Policy</Link>
              <Link href="/terms" className="hover:underline">Terms &amp; Conditions</Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

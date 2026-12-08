export interface FaqRelatedLink {
  label: string;
  href: string;
}

export interface FaqItem {
  id: string;
  q: string;
  a: string;
  links?: FaqRelatedLink[];
}

export interface FaqGroup {
  id: string;
  group: string;
  summary: string;
  items: FaqItem[];
}

export const FAQ_GROUPS: FaqGroup[] = [
  {
    id: 'general',
    group: 'General Questions',
    summary: 'About MK Traders, our six product divisions, and how to reach our desk.',
    items: [
      {
        id: 'general-who-is-mk-traders',
        q: 'What is MK Traders and where are you located?',
        a: 'MK Traders (M.K. Traders) is an Indian multi-category trading business based in Village Lalpur Kalan, Tehsil Tanda, District Rampur, Uttar Pradesh – 244927, India. We operate with registered GSTIN, IEC, and Udyam credentials and supply both household retail orders and commercial bulk/export buyers.',
        links: [
          { label: 'About Us', href: '/about' },
          { label: 'Contact & Showroom', href: '/contact' },
        ],
      },
      {
        id: 'general-product-divisions',
        q: 'What product categories does MK Traders offer?',
        a: 'MK Traders supplies six core categories: Rice & Grains, Natural Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware & Fittings.',
        links: [
          { label: 'Browse All Categories', href: '/categories' },
          { label: 'Shop All Products', href: '/shop' },
        ],
      },
      {
        id: 'general-retail-and-wholesale',
        q: 'Can individual households and wholesale trade buyers both order here?',
        a: 'Yes. Households can order individual retail packs directly online, while retailers, wholesalers, contractors, and importers can purchase bulk packs with automatic tiered volume pricing or request custom commercial and export quotations.',
        links: [
          { label: 'Shop All Products', href: '/shop' },
          { label: 'Bulk Orders Guide', href: '/bulk-orders' },
        ],
      },
      {
        id: 'general-contact-hours',
        q: 'How can I contact MK Traders for help or product questions?',
        a: 'You can reach our team during business hours (Monday – Saturday, 09:30 AM – 06:30 PM IST) by phone or WhatsApp at +91 80573 84418, by email at mktrader8057@gmail.com, or through the online enquiry form on our Contact Us page.',
        links: [{ label: 'Contact Us', href: '/contact' }],
      },
    ],
  },
  {
    id: 'account-registration',
    group: 'Account & Registration',
    summary: 'Guest checkout, customer sign-up, Google sign-in, and managing your profile.',
    items: [
      {
        id: 'account-guest-checkout',
        q: 'Do I need an account to place an order?',
        a: 'No. You can check out as a guest without creating an account and track your order using your Order Number and the private guest access token provided at confirmation. Creating an account lets you save delivery addresses, view order history in one place, and manage privacy or marketing preferences.',
        links: [
          { label: 'Track Order', href: '/track-order' },
          { label: 'Create Account', href: '/signup' },
        ],
      },
      {
        id: 'account-how-to-signup',
        q: 'How do I create a customer account or sign in?',
        a: 'You can register with your name, email address, and password on the Sign Up page, or sign in with Google where enabled. Accepting our Terms & Conditions and Privacy Policy is required to create an account; promotional updates remain strictly optional and unchecked by default.',
        links: [
          { label: 'Sign Up', href: '/signup' },
          { label: 'Sign In', href: '/login' },
        ],
      },
      {
        id: 'account-forgot-password',
        q: 'What should I do if I forget my account password?',
        a: 'Click "Forgot password?" on the Sign In page and enter your registered email address to request a secure password reset link.',
        links: [{ label: 'Reset Password', href: '/forgot-password' }],
      },
      {
        id: 'account-manage-profile',
        q: 'How can I update my saved addresses, profile details, or preferences?',
        a: 'Sign in and open My Account to update your name, phone number, optional company/GSTIN details, saved delivery addresses, and optional marketing communication preferences.',
        links: [{ label: 'My Account', href: '/account' }],
      },
    ],
  },
  {
    id: 'products-pricing',
    group: 'Products & Pricing',
    summary: 'Catalog pricing, currency display, natural product characteristics, and stock alerts.',
    items: [
      {
        id: 'products-pricing-currency',
        q: 'How are product prices and display currencies calculated?',
        a: 'All product catalog prices are anchored in Indian Rupees (INR). International visitors may switch the display currency for indicative price estimates, while final payable totals, eligible discounts, shipping charges, and applicable GST are calculated and verified authoritatively on our server at checkout.',
        links: [
          { label: 'Shop All Products', href: '/shop' },
          { label: 'Terms & Conditions', href: '/terms' },
        ],
      },
      {
        id: 'products-natural-variations',
        q: 'Why does natural honey crystallize or why do spices and brassware vary slightly between batches?',
        a: 'Natural crystallization is a normal physical characteristic of minimally processed honey, particularly in cooler temperatures—standing the sealed jar in warm water gently softens it. Likewise, agricultural harvests (rice and spices) and handcrafted copper or brass utensils naturally show subtle variations in grain, tone, or hammering finish rather than manufacturing defects.',
        links: [
          { label: 'Natural Honey', href: '/category/honey' },
          { label: 'Copper & Brass Utensils', href: '/category/copper-brass' },
        ],
      },
      {
        id: 'products-out-of-stock',
        q: 'Can I be notified if a product or pack size is out of stock?',
        a: 'Yes. On any out-of-stock product page, you can enter your email address in the Back-in-Stock alert form to receive a notification once stock is replenished.',
        links: [{ label: 'Browse Products', href: '/shop' }],
      },
      {
        id: 'products-volume-discounts',
        q: 'Are tiered discounts available on larger pack sizes?',
        a: 'Yes. Selected bulk packaging variants—such as 25 kg or 50 kg rice sacks, larger honey containers, trade spice bags, wholesale apparel packs, copper & brass dozens, and contractor hardware boxes—apply tiered volume pricing automatically when eligible quantities are added to your cart.',
        links: [
          { label: 'Bulk Orders Guide', href: '/bulk-orders' },
          { label: 'Rice & Grains', href: '/category/rice' },
        ],
      },
    ],
  },
  {
    id: 'orders-checkout',
    group: 'Orders & Checkout',
    summary: 'Placing orders, tracking order status, GST invoicing, and pre-dispatch changes.',
    items: [
      {
        id: 'orders-how-to-place',
        q: 'How do I place an order on the website?',
        a: 'Select your preferred product and pack size, add items to your cart, review your cart summary, enter your delivery details at checkout, review and accept our Terms & Conditions and Privacy Policy, and complete your order using an active payment method for your region.',
        links: [
          { label: 'Shop All Products', href: '/shop' },
          { label: 'View Cart', href: '/cart' },
        ],
      },
      {
        id: 'orders-how-to-track',
        q: 'How do I track my order status?',
        a: 'Signed-in customers can check order status directly inside My Account. Guest buyers can open the Track Order page and enter their Order Number along with the private guest tracking token displayed at order confirmation.',
        links: [
          { label: 'Track Order', href: '/track-order' },
          { label: 'My Account', href: '/account' },
        ],
      },
      {
        id: 'orders-gst-invoice',
        q: 'Can I receive a GST invoice for a business or wholesale order?',
        a: 'Yes. Enter your company name and GSTIN at checkout or include your business details in a bulk quotation enquiry so your order can be billed with B2B GST invoicing.',
        links: [
          { label: 'Bulk Orders Guide', href: '/bulk-orders' },
          { label: 'Contact Us', href: '/contact' },
        ],
      },
      {
        id: 'orders-modify-address',
        q: 'Can I change my delivery address after placing an order?',
        a: 'Please contact our support desk promptly with your Order Number if you need an address correction. Modifications can only be reviewed before an order is packed and handed over for dispatch.',
        links: [
          { label: 'Contact Us', href: '/contact' },
          { label: 'Cancellation Policy', href: '/cancellation-policy' },
        ],
      },
    ],
  },
  {
    id: 'payments',
    group: 'Payments',
    summary: 'Supported payment options, active gateway status, and payment security.',
    items: [
      {
        id: 'payments-supported-methods',
        q: 'Which payment methods are accepted at checkout?',
        a: 'Available payment methods depend on your delivery region and active storefront configuration at checkout. Eligible domestic India orders may use Cash on Delivery (up to the active COD limit shown at checkout) or enabled Indian online payment options (UPI, Cards, Netbanking). International orders and trade purchases may use activated international online payment options or Bank Transfer / Proforma Invoice settlement.',
        links: [{ label: 'Terms & Conditions', href: '/terms' }],
      },
      {
        id: 'payments-pending-gateways',
        q: 'Why might a specific online payment gateway or bank transfer option be unavailable?',
        a: 'If a payment gateway or bank transfer account detail is pending live configuration by MK Traders, it is intentionally kept disabled at checkout so customers are never charged on an unconfigured method. Only active, verified payment methods are enabled for selection.',
        links: [
          { label: 'Terms & Conditions', href: '/terms' },
          { label: 'Contact Us', href: '/contact' },
        ],
      },
      {
        id: 'payments-security',
        q: 'Is my payment information secure? Do you store card or UPI details?',
        a: 'MK Traders never sees, collects, or stores raw debit/credit card numbers, CVV codes, netbanking passwords, or UPI PINs. When live online payment gateways are enabled, credentials are entered directly in the gateway’s PCI-DSS compliant checkout interface and verified cryptographically on our server.',
        links: [{ label: 'Privacy Policy', href: '/privacy-policy' }],
      },
      {
        id: 'payments-bank-transfer',
        q: 'How do Bank Transfer and Proforma Invoice orders work?',
        a: 'Where Bank Transfer or Proforma Invoice settlement is enabled for an order or wholesale booking, the order remains in pending payment status until MK Traders verifies payment receipt prior to packing and dispatch.',
        links: [
          { label: 'Bulk Orders Guide', href: '/bulk-orders' },
          { label: 'Terms & Conditions', href: '/terms' },
        ],
      },
    ],
  },
  {
    id: 'shipping-delivery',
    group: 'Shipping & Delivery',
    summary: 'Domestic India dispatch, shipping charges, international freight quotes, and parcel inspection.',
    items: [
      {
        id: 'shipping-domestic-coverage',
        q: 'How are domestic orders within India packed and dispatched?',
        a: 'Domestic retail and wholesale orders across all six categories are packed in moisture-resistant, transit-safe packaging and dispatched via courier or surface freight partners. Dispatch updates are shared via your order status or confirmed by our support desk.',
        links: [{ label: 'Shipping Policy', href: '/shipping-policy' }],
      },
      {
        id: 'shipping-domestic-charges',
        q: 'How are domestic shipping charges and free shipping thresholds applied?',
        a: 'Domestic shipping charges are calculated dynamically at checkout based on order value and your selected service level (Standard or Express). Free standard domestic shipping applies automatically when your order meets the active store threshold shown at checkout.',
        links: [{ label: 'Shipping Policy', href: '/shipping-policy' }],
      },
      {
        id: 'shipping-international-freight',
        q: 'How do international shipping and export freight quotations work?',
        a: 'MK Traders never auto-charges international freight without confirmed carrier tariffs. Overseas buyers should submit an international or bulk enquiry specifying destination country, target port, items, and volume so our export desk can provide an accurate air cargo or sea freight quotation under agreed Incoterms (EXW, FOB India, or CIF).',
        links: [
          { label: 'Shipping Policy', href: '/shipping-policy' },
          { label: 'Bulk Orders Guide', href: '/bulk-orders' },
        ],
      },
      {
        id: 'shipping-damaged-parcel',
        q: 'What should I do if a parcel arrives damaged or tampered with?',
        a: 'Please inspect outer cartons upon receipt and notify our support desk promptly with clear unboxing photographs and your Order Number so we can assist with verification or carrier claims.',
        links: [
          { label: 'Returns Policy', href: '/returns-policy' },
          { label: 'Contact Us', href: '/contact' },
        ],
      },
    ],
  },
  {
    id: 'returns-refunds-cancellations',
    group: 'Returns, Refunds & Cancellations',
    summary: 'Pre-dispatch cancellations, food vs. non-food return eligibility, and refund handling.',
    items: [
      {
        id: 'returns-cancellation-rules',
        q: 'When can I cancel an order?',
        a: 'Retail orders may be cancelled before packing and courier handover. Once an order is marked Packed or Shipped, cancellation is no longer possible and our Return & Refund Policy applies after delivery. Bulk, custom-labelled, or export orders governed by a Proforma Invoice follow the cancellation milestones stated on that invoice.',
        links: [{ label: 'Cancellation Policy', href: '/cancellation-policy' }],
      },
      {
        id: 'returns-consumable-foods',
        q: 'Can food items like rice, honey, or spices be returned?',
        a: 'For hygiene and food safety reasons, opened, unsealed, or partially used packages of rice, honey, or spices cannot be returned. If a consumable product arrives damaged, leaked, expired, or materially different from your order, contact our support desk promptly with clear photographs and your Order Number.',
        links: [{ label: 'Returns Policy', href: '/returns-policy' }],
      },
      {
        id: 'returns-non-consumables',
        q: 'What is the return eligibility for clothing, copper & brass utensils, and gate hardware?',
        a: 'Unused clothing with original tags, unused copper and brass utensils in original protective packaging, and uninstalled gate hardware fittings may qualify for return or exchange subject to physical quality inspection. Contact our support desk with your Order Number before sending any item back.',
        links: [
          { label: 'Returns Policy', href: '/returns-policy' },
          { label: 'Contact Us', href: '/contact' },
        ],
      },
      {
        id: 'returns-refund-process',
        q: 'How are approved refunds issued?',
        a: 'Approved refunds for prepaid online orders are initiated back to the original payment instrument after return verification or confirmed pre-dispatch cancellation. For Cash on Delivery orders, approved refunds are coordinated through verified bank or UPI details confirmed by the customer. Settlement timing depends on your issuing bank or payment gateway.',
        links: [{ label: 'Returns Policy', href: '/returns-policy' }],
      },
    ],
  },
  {
    id: 'bulk-orders',
    group: 'Bulk Orders',
    summary: 'Wholesale pricing, multi-category trade orders, custom packaging, and export documentation.',
    items: [
      {
        id: 'bulk-how-to-quote',
        q: 'How do wholesalers, retailers, contractors, and importers request bulk pricing?',
        a: 'You can purchase eligible bulk pack sizes directly online for automatic volume discounts, or submit your product list, estimated quantity, and destination through the Bulk Orders page, the "Interested in Bulk Buying?" section on any product page, or our Contact desk to receive a tailored commercial quotation.',
        links: [
          { label: 'Bulk Orders Guide', href: '/bulk-orders' },
          { label: 'Contact Us', href: '/contact' },
        ],
      },
      {
        id: 'bulk-multi-category',
        q: 'Can I combine multiple product categories in one wholesale or export enquiry?',
        a: 'Yes. Commercial buyers and importers can consolidate multiple divisions—such as Rice & Grains, Natural Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware—into a single quotation enquiry.',
        links: [
          { label: 'Browse All Categories', href: '/categories' },
          { label: 'Bulk Orders Guide', href: '/bulk-orders' },
        ],
      },
      {
        id: 'bulk-packaging-documentation',
        q: 'Do you support bulk trade packaging, GST billing, and export paperwork?',
        a: 'Depending on order volume, we quote bulk trade packaging (such as 25 kg / 50 kg sacks, bulk containers, and contractor cartons) as well as retail-ready packs. Domestic B2B purchases receive GST billing, and overseas consignments are supported with export documentation under our registered IEC.',
        links: [
          { label: 'Bulk Orders Guide', href: '/bulk-orders' },
          { label: 'About MK Traders', href: '/about' },
        ],
      },
    ],
  },
  {
    id: 'privacy-security',
    group: 'Privacy & Security',
    summary: 'DPDP Act 2023 data protection, zero ad-tracker policy, and consent controls.',
    items: [
      {
        id: 'privacy-data-protection',
        q: 'How does MK Traders protect my personal information?',
        a: 'We align our practices with India’s Digital Personal Data Protection (DPDP) Act, 2023 and collect only data needed to operate accounts, fulfil orders, respond to enquiries, and meet statutory requirements. Technical safeguards include HTTPS/TLS encryption, server-derived authentication, PostgreSQL Row Level Security (RLS), rate limiting, and hashed guest order tokens. We never sell personal data.',
        links: [{ label: 'Privacy Policy', href: '/privacy-policy' }],
      },
      {
        id: 'privacy-cookies-trackers',
        q: 'Does MK Traders use third-party advertising trackers or marketing cookies?',
        a: 'No. We do not run optional advertising pixels, cross-site retargeting scripts, or behavioral analytics trackers. The site uses only strictly essential browser storage for authentication sessions, your shopping cart, wishlist, currency/PIN preferences, and private guest order handoff.',
        links: [{ label: 'Privacy Policy', href: '/privacy-policy' }],
      },
      {
        id: 'privacy-marketing-consent',
        q: 'How do I opt in to or withdraw marketing communications consent?',
        a: 'Marketing communications are optional and unchecked by default on all forms. Signed-in customers can grant or withdraw marketing consent at any time inside My Account → Profile & Security, and each change is logged in an append-only consent history. Essential transactional order and security notices remain active to service your orders.',
        links: [
          { label: 'My Account', href: '/account' },
          { label: 'Privacy Policy', href: '/privacy-policy' },
        ],
      },
      {
        id: 'privacy-data-rights',
        q: 'How can I request access, correction, or deletion of my personal data?',
        a: 'You can update profile details and saved addresses directly in My Account, or contact us using the privacy and grievance contact details published in our Privacy Policy for data access, correction, erasure, or grievance redressal requests.',
        links: [
          { label: 'Privacy Policy', href: '/privacy-policy' },
          { label: 'Contact Us', href: '/contact' },
        ],
      },
    ],
  },
];

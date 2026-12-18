'use client';

import React from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Clock,
  Handshake,
  Layers,
  Mail,
  MapPin,
  MessageCircle,
  PackageCheck,
  Phone,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { SeoHead } from '../components/SeoHead';
import { BUSINESS_CONFIG, buildTelHref, buildWhatsAppChatUrl } from '../config/business';
import { useStore } from '../context/StoreContext';
import { CATEGORIES } from '../data/categories';

const STOREFRONT_HERO_IMAGE =
  '/assets/images/storefront_dual_proprietor_banner_1796926801319.jpg';
const SHOP_INTERIOR_AUTHENTIC_IMAGE =
  '/assets/images/brassware_shop_solo_1796863093649.jpg';
const SHOP_PEOPLE_TRUST_IMAGE =
  '/assets/aistudio/file_000000005a70821186d75ce9120b30ab_c1dff3cc.png';

const CORE_VALUES = [
  {
    icon: ShieldCheck,
    title: 'Quality First',
    description:
      'Every batch of grain, spice, honey, textile, copper-brass ware, and gate hardware is checked at our store before retail or bulk dispatch.',
  },
  {
    icon: Handshake,
    title: 'Honest Dealings & Trust',
    description:
      'Transparent pricing, clear product details, and straightforward commitments — whether a family buys a single pack or a merchant places a bulk order.',
  },
  {
    icon: Users,
    title: 'Customer Relationships',
    description:
      'We serve customers directly with personal accountability rather than anonymous call centres, building repeat relationships across households and traders.',
  },
  {
    icon: Layers,
    title: 'Multi-Category Variety',
    description:
      'Six practical everyday and trade categories under one trusted roof: rice & grains, honey, spices, clothing, copper & brass utensils, and gate hardware.',
  },
  {
    icon: PackageCheck,
    title: 'Reliable Retail & Bulk Service',
    description:
      'Consistent grading, careful packing, and responsive support across domestic Indian orders, wholesale trade enquiries, and international export quotations.',
  },
];

export function AboutPage() {
  const { openQuoteModal, businessSettings } = useStore();

  const telHref = buildTelHref(businessSettings.phoneNumber);
  const whatsappHref = buildWhatsAppChatUrl(
    businessSettings.whatsappNumber,
    'Hello MK Traders, I would like to learn more about your products and retail/bulk ordering options.',
  );

  return (
    <>
      <SeoHead
        title="About MK Traders | Rampur Multi-Category Trading Store"
        description="Learn about MK Traders in Rampur, Uttar Pradesh — our shop, GST/IEC/MSME credentials, quality checks, and retail, wholesale & export fulfillment."
        path="/about"
        breadcrumbs={[
          { name: 'Home', path: '/' },
          { name: 'About Us', path: '/about' },
        ]}
      />

      {/* SECTION 1 — HERO (STOREFRONT VISUAL ANCHOR + BRAND LOCKUP) */}
      <section className="bg-[#102B24] text-[#F6F1E7] border-b border-[#C4A46A]/25">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-10 pb-12 sm:pt-14 sm:pb-16">
          <div className="max-w-3xl">
            <div className="mb-5">
              <BrandLogo tone="dark" size="md" showTagline />
            </div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#E6C78B] mb-2.5">
              About MK Traders · Rampur, Uttar Pradesh
            </p>
            <h1 className="font-serif text-3xl sm:text-5xl font-bold text-white leading-[1.12] tracking-[-0.015em] text-balance">
              MK Traders — Quality Products. Trusted Partner.
            </h1>
            <p className="mt-4 text-sm sm:text-base text-[#E6EFEA] leading-relaxed max-w-2xl">
              {BUSINESS_CONFIG.legalNamePlaceholder} is a real, multi-category Indian trading
              business based in Village Lalpur Kalan, Rampur, Uttar Pradesh. We supply everyday
              essentials and trade goods — from rice, honey, and spices to clothing, traditional
              copper &amp; brass utensils, and gate hardware — serving both retail families and
              wholesale buyers across India and international trade destinations.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Link
                href="/shop"
                className="inline-flex items-center justify-center gap-2 h-11 px-6 rounded-xl bg-[#C4A46A] hover:bg-[#D5B579] text-[#102B24] text-sm font-bold transition-colors whitespace-nowrap"
              >
                <span>Explore All Products</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </Link>
              <button
                type="button"
                onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
                className="inline-flex items-center justify-center gap-2 h-11 px-6 rounded-xl border border-[#C4A46A]/50 bg-[#173F32]/70 hover:bg-[#173F32] text-[#F6F1E7] text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
              >
                <span>Request Bulk / Trade Quote</span>
              </button>
            </div>
          </div>

          {/* Primary Storefront Showcase — Natural Aspect Ratio, Dominant Hero Visual */}
          <figure className="mt-8 sm:mt-10">
            <div className="rounded-2xl overflow-hidden border border-[#C4A46A]/35 bg-[#0C211B] shadow-2xl">
              <img
                src={STOREFRONT_HERO_IMAGE}
                alt="MK Traders storefront featuring the forest-green and gold signboard with the proprietor portrait emblem, six product categories, and blue-shuttered trading bays"
                width={1376}
                height={768}
                loading="eager"
                fetchPriority="high"
                decoding="async"
                className="w-full h-auto block object-cover"
                referrerPolicy="no-referrer"
              />
            </div>
            <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[#C7D7CE]">
              <span>
                MK Traders storefront visual concept showcasing our shop facade, official emblem
                signage, and six core trading categories.
              </span>
              <span className="text-[#E6C78B] font-medium">
                Lalpur Kalan, Tehsil Tanda, Rampur (U.P.)
              </span>
            </figcaption>
          </figure>
        </div>
      </section>

      {/* SECTION 2 — OUR BUSINESS & PEOPLE (GENUINE SHOP PHOTOGRAPH) */}
      <section className="py-12 sm:py-16 bg-[#F8F6F1] border-b border-[#E5DEC9]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
            <div className="lg:col-span-5">
              <figure className="rounded-2xl overflow-hidden bg-white border border-[#E5DEC9] shadow-sm">
                <img
                  src={SHOP_INTERIOR_AUTHENTIC_IMAGE}
                  alt="Inside the MK Traders shop with the proprietor seated on a traditional striped rug in front of shelves stocked with brass and copper vessels"
                  width={896}
                  height={1200}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-auto block"
                  referrerPolicy="no-referrer"
                />
                <figcaption className="px-4 py-3 text-xs text-[#4A554E] bg-[#FAF8F4] border-t border-[#EFEAE0]">
                  Inside our physical shop in Rampur — authentic brass and copper utensils stocked
                  on our trading shelves alongside everyday customer service.
                </figcaption>
              </figure>
            </div>

            <div className="lg:col-span-7 space-y-5">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#8A6D3B] mb-2">
                  Our Business &amp; Roots
                </p>
                <h2 className="font-serif text-2xl sm:text-4xl font-bold text-[#141914] leading-tight text-balance">
                  A Real Indian Trading Shop Serving Retail Families &amp; Wholesale Buyers
                </h2>
              </div>

              <p className="text-sm sm:text-base text-[#2E3832] leading-relaxed">
                MK Traders is built around practical, everyday trade — not a faceless catalogue.
                From our shop in Rampur, Uttar Pradesh, we work directly with customers who walk in
                for household groceries, festive brass and copperware, or gate fittings, as well as
                traders and business buyers ordering in bulk sacks, cartons, and mixed wholesale
                lots.
              </p>

              <p className="text-sm sm:text-base text-[#2E3832] leading-relaxed">
                Online shopping with MK Traders brings the same honest shop-floor approach to buyers
                across India and abroad. Every product listing on our website reflects real
                merchandise categories we actively handle — backed by transparent unit sizes, clear
                policies, and a direct team you can call or message whenever you have a question.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                <div className="p-4 rounded-xl bg-white border border-[#E5DEC9]">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#173F32]">
                    Retail Households
                  </p>
                  <p className="text-xs sm:text-sm text-[#4A554E] mt-1.5 leading-relaxed">
                    Clean retail pack sizes for rice, honey, spices, everyday garments, traditional
                    utensils, and home hardware with clear pricing.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-white border border-[#E5DEC9]">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#173F32]">
                    Wholesale &amp; Export Trade
                  </p>
                  <p className="text-xs sm:text-sm text-[#4A554E] mt-1.5 leading-relaxed">
                    Dedicated bulk quotation desk for shopkeepers, distributors, caterers, and
                    international buyers requiring proforma invoices and custom packing.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 3 — BUILT ON TRUST: THE PEOPLE BEHIND MK TRADERS */}
      <section className="py-12 sm:py-16 bg-white border-b border-[#E5DEC9]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
            <div className="lg:col-span-7 space-y-5 order-2 lg:order-1">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#8A6D3B] mb-2">
                  The People Behind MK Traders
                </p>
                <h2 className="font-serif text-2xl sm:text-4xl font-bold text-[#141914] leading-tight text-balance">
                  Built on Personal Accountability &amp; Long-Term Customer Trust
                </h2>
              </div>

              <p className="text-sm sm:text-base text-[#2E3832] leading-relaxed">
                In Indian trade, a shop&apos;s reputation is earned one customer at a time. At MK
                Traders, orders are handled by real people who stand behind the weight, finish, and
                condition of every item packed. Whether you are buying copper and brass utensils for
                a family occasion or sourcing recurring wholesale stock, we focus on clear
                communication, fair dealing, and dependable follow-through.
              </p>

              <p className="text-sm sm:text-base text-[#2E3832] leading-relaxed">
                Our registered proprietorship, <strong>{BUSINESS_CONFIG.legalNamePlaceholder}</strong>,
                operates with active Indian statutory and export registrations so both retail buyers
                and commercial partners can transact with confidence.
              </p>

              {/* Verified Business Identity Strip — Strictly Confirmed Details Only */}
              <div className="rounded-xl bg-[#F8F6F1] border border-[#E5DEC9] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E5DEC9]">
                  <BrandLogo tone="light" size="sm" />
                  <div className="text-left sm:text-right">
                    <p className="text-xs font-bold text-[#141914]">
                      {BUSINESS_CONFIG.legalNamePlaceholder}
                    </p>
                    <p className="text-[11px] text-[#4A554E]">
                      Registered Indian Trading &amp; Export Proprietorship
                    </p>
                  </div>
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <dt className="text-[#5C665F] uppercase tracking-wider text-[10px] font-semibold">
                      GSTIN
                    </dt>
                    <dd className="font-mono font-semibold text-[#141914] mt-0.5">
                      {BUSINESS_CONFIG.credentialsPlaceholders.gstin}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[#5C665F] uppercase tracking-wider text-[10px] font-semibold">
                      Import Export Code (IEC)
                    </dt>
                    <dd className="font-mono font-semibold text-[#141914] mt-0.5">
                      {BUSINESS_CONFIG.credentialsPlaceholders.iec}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[#5C665F] uppercase tracking-wider text-[10px] font-semibold">
                      Udyam MSME
                    </dt>
                    <dd className="font-mono font-semibold text-[#141914] mt-0.5">
                      {BUSINESS_CONFIG.credentialsPlaceholders.msme}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>

            <div className="lg:col-span-5 order-1 lg:order-2">
              <figure className="rounded-2xl overflow-hidden bg-[#FAF8F4] border border-[#E5DEC9] shadow-sm">
                <img
                  src={SHOP_PEOPLE_TRUST_IMAGE}
                  alt="MK Traders proprietor seated inside the trading shop in front of shelves stocked with rice, grains, pulses, flour sacks, and a digital weighing scale"
                  width={1086}
                  height={1448}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-auto block"
                />
                <figcaption className="px-4 py-3 text-xs text-[#4A554E] bg-[#FAF8F4] border-t border-[#EFEAE0]">
                  At our grain and trading counter — personal oversight, honest weighing, and
                  direct accountability for every retail and wholesale order.
                </figcaption>
              </figure>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 4 — WHAT WE OFFER (ALL 6 GENUINE PRODUCT CATEGORIES) */}
      <section className="py-12 sm:py-16 bg-[#F8F6F1] border-b border-[#E5DEC9]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#8A6D3B] mb-2">
                What We Offer
              </p>
              <h2 className="font-serif text-2xl sm:text-4xl font-bold text-[#141914] leading-tight">
                Six Core Product Categories
              </h2>
              <p className="text-sm text-[#4A554E] mt-2 leading-relaxed">
                Explore the full range of everyday essentials, artisanal metalwork, textiles, and
                hardware available for retail purchase and wholesale supply.
              </p>
            </div>
            <Link
              href="/shop"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#173F32] hover:text-[#102B24] whitespace-nowrap"
            >
              <span>Browse Full Catalogue</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {CATEGORIES.map((category) => (
              <Link
                key={category.slug}
                href={`/category/${category.slug}`}
                className="group rounded-2xl overflow-hidden bg-white border border-[#E5DEC9] hover:border-[#C4A46A] transition-colors flex flex-col"
              >
                <div className="aspect-[16/10] w-full overflow-hidden bg-[#EFEAE0]">
                  <img
                    src={category.heroImage}
                    alt={category.heroImageAlt}
                    width={1000}
                    height={747}
                    className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    loading="lazy"
                    decoding="async"
                  />
                </div>
                <div className="p-5 flex-1 flex flex-col">
                  <h3 className="font-serif text-lg font-bold text-[#141914] group-hover:text-[#173F32] transition-colors">
                    {category.name}
                  </h3>
                  <p className="text-xs sm:text-sm text-[#4A554E] mt-1.5 leading-relaxed flex-1">
                    {category.tagline}
                  </p>
                  <div className="mt-4 pt-3 border-t border-[#F0EBE0] flex items-center justify-between text-xs font-semibold text-[#173F32]">
                    <span>Explore Category</span>
                    <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* SECTION 5 — OUR VALUES */}
      <section className="py-12 sm:py-16 bg-white border-b border-[#E5DEC9]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl mb-8">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#8A6D3B] mb-2">
              Our Values
            </p>
            <h2 className="font-serif text-2xl sm:text-4xl font-bold text-[#141914] leading-tight">
              How We Do Business Every Day
            </h2>
            <p className="text-sm text-[#4A554E] mt-2 leading-relaxed">
              Simple, durable principles that guide our retail counter, online storefront, and
              bulk trade desk.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {CORE_VALUES.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="p-6 rounded-2xl bg-[#F8F6F1] border border-[#E5DEC9]"
                >
                  <div className="w-10 h-10 rounded-xl bg-[#173F32] text-[#F0D89B] flex items-center justify-center mb-4">
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="font-serif text-lg font-bold text-[#141914]">{item.title}</h3>
                  <p className="text-xs sm:text-sm text-[#4A554E] mt-2 leading-relaxed">
                    {item.description}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* SECTION 6 — CONTACT & BUSINESS ENQUIRIES */}
      <section className="py-12 sm:py-16 bg-[#102B24] text-[#F6F1E7]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-6 space-y-4">
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-[#E6C78B]">
                Contact &amp; Business Enquiries
              </p>
              <h2 className="font-serif text-2xl sm:text-4xl font-bold text-white leading-tight text-balance">
                Speak Directly With the MK Traders Desk
              </h2>
              <p className="text-sm sm:text-base text-[#E2ECE6] leading-relaxed">
                Have a question about retail availability, bulk sack pricing, mixed wholesale
                orders, or international export quotations? Reach our team directly by phone,
                WhatsApp, email, or our online enquiry form.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <Link
                  href="/contact"
                  className="inline-flex items-center justify-center gap-2 h-11 px-6 rounded-xl bg-[#C4A46A] hover:bg-[#D5B579] text-[#102B24] text-sm font-bold transition-colors whitespace-nowrap"
                >
                  <span>Contact Us</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </Link>
                <Link
                  href="/bulk-orders"
                  className="inline-flex items-center justify-center gap-2 h-11 px-6 rounded-xl border border-[#C4A46A]/50 bg-[#173F32]/70 hover:bg-[#173F32] text-[#F6F1E7] text-sm font-semibold transition-colors whitespace-nowrap"
                >
                  <span>Bulk &amp; Export Orders</span>
                </Link>
                <a
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 h-11 px-5 rounded-xl bg-[#25D366] hover:bg-[#1FB858] text-[#0B2214] text-sm font-bold transition-colors whitespace-nowrap"
                >
                  <MessageCircle className="w-4 h-4 shrink-0" />
                  <span>WhatsApp Desk</span>
                </a>
              </div>
            </div>

            <div className="lg:col-span-6 rounded-2xl bg-[#173F32]/85 border border-[#C4A46A]/30 p-6 space-y-4">
              <h3 className="font-serif text-lg font-bold text-white">
                Verified Business &amp; Showroom Details
              </h3>
              <ul className="space-y-3 text-sm text-[#EAF2ED]">
                <li className="flex items-start gap-3">
                  <MapPin className="w-4 h-4 text-[#E6C78B] shrink-0 mt-1" />
                  <span>{businessSettings.address}</span>
                </li>
                <li className="flex items-center gap-3">
                  <Phone className="w-4 h-4 text-[#E6C78B] shrink-0" />
                  <a href={telHref} className="hover:text-[#F0D89B] font-semibold transition-colors">
                    {businessSettings.phoneNumber}
                  </a>
                </li>
                <li className="flex items-center gap-3">
                  <Mail className="w-4 h-4 text-[#E6C78B] shrink-0" />
                  <a
                    href={`mailto:${businessSettings.salesEmail}`}
                    className="hover:text-[#F0D89B] transition-colors break-all"
                  >
                    {businessSettings.salesEmail}
                  </a>
                </li>
                <li className="flex items-center gap-3">
                  <Clock className="w-4 h-4 text-[#E6C78B] shrink-0" />
                  <span>{businessSettings.businessHours}</span>
                </li>
              </ul>
              <div className="pt-3 border-t border-[#C4A46A]/20 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#C7D7CE]">
                <Link href="/privacy-policy" className="hover:text-[#F0D89B] underline underline-offset-2">
                  Privacy Policy
                </Link>
                <span aria-hidden="true">·</span>
                <Link href="/terms" className="hover:text-[#F0D89B] underline underline-offset-2">
                  Terms &amp; Conditions
                </Link>
                <span aria-hidden="true">·</span>
                <Link href="/shipping-policy" className="hover:text-[#F0D89B] underline underline-offset-2">
                  Shipping Policy
                </Link>
                <span aria-hidden="true">·</span>
                <Link href="/returns-policy" className="hover:text-[#F0D89B] underline underline-offset-2">
                  Returns &amp; Refunds
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

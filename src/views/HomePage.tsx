'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { ArrowRight, Boxes, ShieldCheck, Truck, Users } from 'lucide-react';
import { AnimatedProductCarousel } from '../components/AnimatedProductCarousel';
import { CategoryTileStrip } from '../components/CategoryTileStrip';
import { HomepageFilterableCatalog } from '../components/HomepageFilterableCatalog';
import { HorizontalProductRow } from '../components/HorizontalProductRow';
import { MarketplaceHeroBanner } from '../components/MarketplaceHeroBanner';
import { MobileCategoryShortcutStrip } from '../components/MobileCategoryShortcutStrip';
import {
  PromotionalCollectionsGrid,
  WholesaleSupplyBanner,
} from '../components/PromotionalBanners';
import { SeoHead } from '../components/SeoHead';
import { useStore } from '../context/StoreContext';
import {
  getNewArrivalProducts,
  getPopularProducts,
  getProductsByCategory,
} from '../data/products';

export function HomePage() {
  const { products, managedCategories } = useStore();

  const activeCategories = useMemo(
    () =>
      [...managedCategories]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  const trendingProducts = useMemo(() => getPopularProducts(8, products), [products]);
  const newArrivals = useMemo(() => getNewArrivalProducts(8, products), [products]);

  const toSubLinks = (slug: string, subs: string[]) =>
    subs.map((sub) => ({
      label: sub,
      to: `/category/${slug}?sub=${encodeURIComponent(sub)}`,
    }));

  return (
    <div className="bg-[#F8F6F1]">
      <SeoHead
        title="MK Traders – Indian Multi-Category Shopping Marketplace | Rice, Honey, Spices, Clothing, Copper & Brass, Gate Hardware"
        description="Shop MK Traders' multi-category Indian marketplace across Rice & Grains, Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware & Fittings — retail packs and bulk wholesale supply."
        path="/"
      />

      {/* Mobile Compact 6-Category Shortcut Strip directly below mobile search bar */}
      <MobileCategoryShortcutStrip />

      {/* Promotional Hero Banner + Desktop Assurance Strip */}
      <MarketplaceHeroBanner />

      {/* Shop by Category Section (All 6 Categories in equal grid) */}
      <CategoryTileStrip />

      {/* Featured Products (Vertical 2/3/4-col grid with category filter tabs) */}
      <AnimatedProductCarousel />

      {/* Trending / Popular Products (Visible on mobile, tablet & desktop) */}
      <HorizontalProductRow
        title="Trending Products"
        subtitle="Popular everyday packs and bulk lots across all six MK Traders divisions"
        viewAllTo="/shop?filter=popular"
        viewAllLabel="View All Trending"
        products={trendingProducts}
        surfaceClass="bg-white"
        mobileLimit={4}
        desktopLimit={4}
      />

      {/* Tablet/Desktop Dual Promotional Collection Banner */}
      <PromotionalCollectionsGrid />

      {/* All 6 Active Category Sections in Balanced Vertical Grids */}
      {activeCategories.map((cat, idx) => {
        const catProducts = getProductsByCategory(cat.slug, products);
        if (catProducts.length === 0) return null;
        const surfaceClass = idx % 2 === 0 ? 'bg-white' : 'bg-[#F8F6F1]';

        return (
          <HorizontalProductRow
            key={cat.slug}
            title={cat.name}
            subtitle={cat.tagline}
            viewAllTo={`/category/${cat.slug}`}
            viewAllLabel={`View All (${catProducts.length})`}
            products={catProducts}
            subLinks={toSubLinks(cat.slug, cat.subcategories)}
            surfaceClass={surfaceClass}
            mobileLimit={4}
            desktopLimit={4}
          />
        );
      })}

      {/* Wholesale & Bulk Buying Promotional Banner */}
      <WholesaleSupplyBanner />

      {/* Desktop/Tablet Supplemental Recently Added & Filterable Catalogue */}
      <div className="hidden md:block">
        {newArrivals.length > 0 && (
          <HorizontalProductRow
            title="Recently Added Products"
            subtitle="Latest catalog additions across apparel, copperware, hardware, and pantry staples"
            viewAllTo="/shop?filter=new"
            viewAllLabel="View All New"
            products={newArrivals}
            surfaceClass="bg-white"
            mobileLimit={4}
            desktopLimit={4}
          />
        )}

        <HomepageFilterableCatalog />
      </div>

      {/* About MK Traders Showcase (Uploaded Storefront & Shop Photography — Visible on Mobile, Tablet & Desktop) */}
      <section
        aria-label="About MK Traders Marketplace"
        className="bg-white border-t border-[#E6DFD2] py-10 sm:py-14"
      >
        <div className="mk-container space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-center">
            {/* Uploaded Storefront Image — Dominant Visual */}
            <div className="lg:col-span-7">
              <figure className="rounded-2xl overflow-hidden border border-[#DED6C6] bg-[#102B24] shadow-sm">
                <img
                  src="/assets/images/storefront_proprietor_logo_1796863099563.jpg"
                  alt="MK Traders storefront showing the proprietor portrait emblem signboard and six core product categories"
                  className="w-full h-auto block object-cover"
                  referrerPolicy="no-referrer"
                />
                <figcaption className="px-4 py-2.5 text-[11.5px] text-[#EAF1EC] bg-[#102B24] flex flex-wrap items-center justify-between gap-2">
                  <span>MK Traders Storefront · Village Lalpur Kalan, Rampur (U.P.)</span>
                  <span className="text-[#F0D89B] font-medium">Retail · Wholesale · Export</span>
                </figcaption>
              </figure>
            </div>

            {/* Authentic Story + Uploaded Shop Preview + Direct Links to /about and /faq */}
            <div className="lg:col-span-5 space-y-5">
              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#6B4C1A]">
                  About MK Traders
                </p>
                <h2 className="font-serif text-2xl sm:text-3xl font-bold text-[#141914] leading-tight text-balance">
                  A Real Indian Trading Shop for Retail Families &amp; Bulk Buyers
                </h2>
                <p className="text-xs sm:text-sm text-[#2E352D] leading-relaxed">
                  Based in Rampur, Uttar Pradesh, MK Traders supplies Rice &amp; Grains, Natural
                  Honey, Spices &amp; Masala, Clothing, Copper &amp; Brass Utensils, and Gate
                  Hardware &amp; Fittings — backed by personal shop-floor accountability, transparent
                  pack pricing, and registered GSTIN, IEC, and Udyam credentials.
                </p>
              </div>

              <div className="flex items-center gap-3.5 p-3 rounded-xl bg-[#F8F6F1] border border-[#E6DFD2]">
                <img
                  src="/assets/images/brassware_shop_solo_1796863093649.jpg"
                  alt="Inside the MK Traders shop with brass and copper utensils stocked on shelves"
                  className="w-20 h-20 sm:w-24 sm:h-24 rounded-lg object-cover shrink-0 border border-[#DED6C6]"
                  referrerPolicy="no-referrer"
                />
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-bold text-[#141914]">
                    Inside Our Physical Trading Store
                  </p>
                  <p className="text-[11.5px] text-[#2E352D] leading-relaxed">
                    See our shop photographs, business story, verified registrations, and direct
                    trade desk on our About Us page.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <Link
                  href="/about"
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  <span>About MK Traders</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
                <Link
                  href="/faq"
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#F8F6F1] border border-[#DED7C8] hover:border-[#173F32] text-xs font-semibold text-[#173F32] transition-colors whitespace-nowrap"
                >
                  <span>Read FAQs</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
                <Link
                  href="/contact"
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-white border border-[#DED7C8] hover:border-[#173F32] text-xs font-semibold text-[#262D25] hover:text-[#173F32] transition-colors whitespace-nowrap"
                >
                  <span>Contact Us</span>
                </Link>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 pt-6 border-t border-[#EFEAE0]">
            {[
              {
                icon: ShieldCheck,
                title: 'Six Curated Divisions',
                desc: 'Pantry staples, everyday apparel, metalware & gate hardware under one storefront.',
              },
              {
                icon: Boxes,
                title: 'Retail & Bulk Packs',
                desc: 'Order single household packs or scale to 25 kg–50 kg bags, drums, and cartons.',
              },
              {
                icon: Users,
                title: 'Guest or Account Checkout',
                desc: 'Place orders quickly as a guest with secure order tracking or sign in to save addresses.',
              },
              {
                icon: Truck,
                title: 'Pan-India Dispatch',
                desc: 'Protective trade-grade packaging with shipment tracking and bulk quote support.',
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="p-3 sm:p-4 rounded-lg bg-[#F8F6F1] border border-[#E6DFD2] space-y-1.5 min-w-0"
                >
                  <Icon className="w-4 h-4 text-[#173F32]" />
                  <h3 className="text-xs sm:text-[13px] font-bold text-[#141914] leading-snug">
                    {item.title}
                  </h3>
                  <p className="text-[11px] sm:text-xs text-[#2E352D] leading-relaxed">
                    {item.desc}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}

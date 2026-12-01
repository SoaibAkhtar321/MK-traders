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

      {/* Brand Information & Trust Details (Visible on Mobile, Tablet & Desktop) */}
      <section
        aria-label="About MK Traders Marketplace"
        className="bg-white border-t border-[#E6DFD2] py-6 sm:py-8"
      >
        <div className="mk-container space-y-5">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
            <div className="max-w-3xl space-y-1">
              <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#6B4C1A]">
                MK Traders Marketplace
              </p>
              <h2 className="mk-section-title font-bold text-[#141914]">
                Curated Multi-Category Retail &amp; Bulk Supply
              </h2>
              <p className="text-xs sm:text-[13px] text-[#2E352D] leading-relaxed">
                Shop Rice &amp; Grains, Natural Honey, Spices &amp; Masala, Clothing, Copper &amp; Brass Utensils, and Gate Hardware &amp; Fittings in one store — with clear retail pack rates, automatic multi-unit tiers, and dedicated trade enquiry support.
              </p>
            </div>
            <Link
              href="/about"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#F8F6F1] border border-[#DED7C8] hover:border-[#173F32] text-xs font-semibold text-[#173F32] transition-colors whitespace-nowrap shrink-0 self-start md:self-auto"
            >
              <span>About MK Traders</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 pt-2 border-t border-[#EFEAE0]">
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

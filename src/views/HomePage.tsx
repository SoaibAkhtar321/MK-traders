'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { AnimatedProductCarousel } from '../components/AnimatedProductCarousel';
import { CategoryTileStrip } from '../components/CategoryTileStrip';
import { HomepageFaqSection } from '../components/HomepageFaqSection';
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
import { normalizeWhatsAppDigits } from '../config/business';
import type { Product } from '../types/store';
import {
  getNewArrivalProducts,
  getPopularProducts,
  getProductsByCategory,
} from '../data/products';

const MIN_ROW_ITEMS = 4;

/** Newest-first by updatedAt (stable for products without a timestamp). */
function sortNewestFirst(list: Product[]): Product[] {
  return [...list].sort((a, b) => {
    const at = a.updatedAt ? Date.parse(a.updatedAt) || 0 : 0;
    const bt = b.updatedAt ? Date.parse(b.updatedAt) || 0 : 0;
    return bt - at;
  });
}

/** Keeps flagged products first, then tops the row up with newest published products. */
function topUpRow(flagged: Product[], all: Product[], limit: number): Product[] {
  if (flagged.length >= MIN_ROW_ITEMS) return flagged;
  const seen = new Set(flagged.map((p) => p.id));
  const extras = sortNewestFirst(all).filter((p) => !seen.has(p.id));
  return [...flagged, ...extras].slice(0, limit);
}

export function HomePage() {
  const { products, managedCategories, openQuoteModal, businessSettings } = useStore();
  const hasProducts = products.length > 0;
  const whatsappHref = `https://wa.me/${normalizeWhatsAppDigits(businessSettings?.whatsappNumber)}`;

  const activeCategories = useMemo(
    () =>
      [...managedCategories]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  const trendingProducts = useMemo(
    () => topUpRow(getPopularProducts(8, products), products, 8),
    [products],
  );
  const newArrivals = useMemo(
    () => topUpRow(getNewArrivalProducts(8, products), sortNewestFirst(products), 8),
    [products],
  );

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

      {/* Catalogue launching soon (only while there are zero published products) */}
      {!hasProducts && (
        <section aria-label="Catalogue launching soon" className="bg-white py-8 sm:py-10">
          <div className="mk-container">
            <div className="rounded-xl border border-dashed border-[#D8D0C0] bg-[#FAF8F3] px-5 py-8 text-center space-y-3">
              <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#141914]">
                Catalogue launching soon
              </h2>
              <p className="text-xs sm:text-sm text-[#3A433A] max-w-xl mx-auto">
                We are adding stock across Rice &amp; Grains, Honey, Spices, Clothing, Copper &amp;
                Brass and Gate Hardware. Contact our trade desk for availability and bulk pricing.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
                  className="px-5 py-2.5 rounded-md bg-[#173F32] text-white text-xs font-semibold cursor-pointer"
                >
                  Request Bulk Quote
                </button>
                <a
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-5 py-2.5 rounded-md bg-white border border-[#173F32] text-[#173F32] text-xs font-semibold"
                >
                  WhatsApp Us
                </a>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Featured Products (Vertical 2/3/4-col grid with category filter tabs) */}
      {hasProducts && <AnimatedProductCarousel />}

      {/* Trending / Popular Products (Visible on mobile, tablet & desktop) */}
      {hasProducts && trendingProducts.length > 0 && (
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
      )}

      {/* Tablet/Desktop Dual Promotional Collection Banner */}
      <PromotionalCollectionsGrid />

      {/* All 6 Active Category Sections — strictly scoped per category, no duplicate cards */}
      {activeCategories.map((cat, idx) => {
        const seenIds = new Set<string>();
        const catProducts = getProductsByCategory(cat.slug, products).filter((item) => {
          if (item.category !== cat.slug || seenIds.has(item.id)) return false;
          seenIds.add(item.id);
          return true;
        });
        const surfaceClass = idx % 2 === 0 ? 'bg-white' : 'bg-[#F8F6F1]';

        if (catProducts.length === 0) {
          if (!hasProducts) return null;
          return (
            <section
              key={cat.slug}
              aria-label={cat.name}
              className={`hidden md:block ${surfaceClass} py-8 sm:py-10 border-t border-[#EFEAE0]`}
            >
              <div className="mk-container">
                <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
                  <div>
                    <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#141914]">
                      {cat.name}
                    </h2>
                    <p className="text-xs sm:text-sm text-[#4A534A] mt-0.5">{cat.tagline}</p>
                  </div>
                  <Link
                    href={`/category/${cat.slug}`}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#173F32] hover:text-[#102B24]"
                  >
                    <span>Explore {cat.shortName}</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </Link>
                </div>
                <div className="rounded-xl border border-dashed border-[#D8D0C0] bg-[#FAF8F3] px-5 py-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <p className="text-xs sm:text-sm text-[#3A433A]">
                    New stock for {cat.name} is being updated. Contact our trade desk for current
                    availability and bulk enquiries.
                  </p>
                  <Link
                    href="/contact"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#173F32] hover:text-[#102B24] shrink-0"
                  >
                    <span>Enquire Now</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </Link>
                </div>
              </div>
            </section>
          );
        }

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

      {/* Newly Published & Recently Added Products */}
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

      {/* All-Products Catalog ("Products For You") — desktop, tablet & mobile */}
      <HomepageFilterableCatalog />

      {/* Homepage FAQ Accordion Section (Immediately Before Footer) */}
      <HomepageFaqSection />
    </div>
  );
}

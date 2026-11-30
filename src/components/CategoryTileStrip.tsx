'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { CATEGORY_THEMES } from '../data/categories';
import { getProductsByCategory } from '../data/products';
import { ResilientImage } from './ResilientImage';

/**
 * Clean, image-first Shop by Category section band.
 * Displays all 6 active MK Traders divisions with equal visual weight:
 * 3x2 grid on mobile (safe at 320px+), 6-column equal row on desktop.
 */
export function CategoryTileStrip() {
  const { products, managedCategories, formatPrice } = useStore();

  const activeCategories = useMemo(
    () =>
      [...managedCategories]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  return (
    <section
      aria-label="Shop by Category"
      className="bg-white border-y border-[#E6DFD2] py-4 sm:py-6"
    >
      <div className="mk-container">
        <div className="flex items-center justify-between gap-2 mb-3 sm:mb-4">
          <div className="min-w-0">
            <h2 className="mk-section-title font-bold text-[#141914]">
              Shop by Category
            </h2>
            <p className="hidden sm:block text-xs text-[#2E352D] mt-0.5">
              Six curated MK Traders divisions — retail packs to bulk wholesale supply
            </p>
          </div>
          <Link
            href="/categories"
            className="inline-flex items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-md bg-[#F8F6F1] border border-[#DED7C8] hover:border-[#173F32] hover:bg-[#EDF3EF] text-[11px] sm:text-xs font-semibold text-[#173F32] transition-colors whitespace-nowrap shrink-0"
          >
            <span>All Categories</span>
            <ArrowRight className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
          </Link>
        </div>

        {/* Mobile: Crisp 3x2 grid showing all 6 categories at once; Desktop: Equal 6-column row */}
        <div className="grid grid-cols-3 lg:grid-cols-6 gap-2 sm:gap-3">
          {activeCategories.map((category) => {
            const theme = CATEGORY_THEMES[category.slug] || {
              tileBgClass: 'bg-[#F8F6F1]',
              borderClass: 'border-[#E2DACB]',
            };
            const catProducts = getProductsByCategory(category.slug, products);
            const lowestVariant = catProducts.reduce(
              (best, p) => {
                const first = p.variants[0];
                return first && (!best || first.priceINR < best.priceINR) ? first : best;
              },
              catProducts[0]?.variants[0],
            );

            return (
              <Link
                key={category.slug}
                href={`/category/${category.slug}`}
                className={`group flex flex-col rounded-lg ${theme.tileBgClass} border ${theme.borderClass} hover:border-[#173F32] sm:hover:-translate-y-0.5 transition-all duration-200 overflow-hidden min-w-0`}
              >
                <div className="p-1.5 sm:p-2 pb-0">
                  <div className="aspect-[4/3.1] sm:aspect-[4/3.2] rounded-md overflow-hidden bg-white">
                    <ResilientImage
                      src={category.heroImage}
                      alt={category.heroImageAlt}
                      fallbackLabel={category.name}
                      loading="eager"
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                    />
                  </div>
                </div>

                <div className="p-1.5 sm:p-2.5 text-center flex-1 flex flex-col justify-between min-w-0">
                  <h3 className="text-[10.5px] sm:text-[13px] font-bold text-[#141914] group-hover:text-[#173F32] leading-[1.25] sm:leading-snug line-clamp-2">
                    <span className="sm:hidden">{category.shortName}</span>
                    <span className="hidden sm:inline">{category.name}</span>
                  </h3>
                  <div className="mt-1 sm:mt-1.5 flex items-center justify-center gap-1 text-[9.5px] sm:text-[11px] text-[#2E352D] tabular-nums truncate">
                    <span className="hidden sm:inline">{catProducts.length} items</span>
                    {lowestVariant && (
                      <>
                        <span className="hidden sm:inline" aria-hidden="true">·</span>
                        <span className="font-semibold text-[#173F32] truncate">
                          From {formatPrice(lowestVariant.priceINR)}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      </div>
    </section>
  );
}

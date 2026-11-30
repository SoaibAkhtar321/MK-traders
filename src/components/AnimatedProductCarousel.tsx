'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { getBalancedFeaturedProducts, getProductsByCategory } from '../data/products';
import { CategorySlug } from '../types/store';
import { ProductCard } from './ProductCard';

type FilterTab = 'all' | CategorySlug;

/**
 * Vertical responsive "Featured Products" grid with interactive underline category tabs
 * across all active MK Traders categories (zero horizontal product carousels).
 */
export function AnimatedProductCarousel() {
  const { products, managedCategories } = useStore();
  const [activeFilter, setActiveFilter] = useState<FilterTab>('all');

  const activeCategories = useMemo(
    () =>
      [...managedCategories]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  const allBalancedProducts = useMemo(() => {
    return getBalancedFeaturedProducts(2, products);
  }, [products]);

  const visibleProducts = useMemo(() => {
    if (activeFilter === 'all') return allBalancedProducts.slice(0, 8);
    return getProductsByCategory(activeFilter, products).slice(0, 8);
  }, [activeFilter, allBalancedProducts, products]);

  const mobileLimit = 4;
  const tabletLimit = 6;
  const desktopLimit = 8;

  return (
    <section
      aria-label="Featured Products"
      className="bg-[#F8F6F1] py-4 sm:py-6"
    >
      <div className="mk-container">
        {/* Section Header */}
        <div className="flex items-end justify-between gap-2 sm:gap-4 mb-3">
          <div className="min-w-0">
            <h2 className="mk-section-title font-bold text-[#141914] truncate">
              <span className="sm:hidden">Featured Products</span>
              <span className="hidden sm:inline">Best Picks &amp; Featured Products</span>
            </h2>
            <p className="hidden sm:block text-xs text-[#2E352D] mt-0.5">
              Curated retail and bulk essentials across all six MK Traders divisions
            </p>
          </div>

          <Link
            href={activeFilter === 'all' ? '/shop' : `/category/${activeFilter}`}
            className="inline-flex items-center gap-1 px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-md bg-[#173F32] text-white hover:bg-[#102B24] text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <span>View All</span>
            <ArrowRight className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
          </Link>
        </div>

        {/* Clean Underline Category Filter Tabs (Accessible on Mobile, Tablet & Desktop) */}
        <div
          role="tablist"
          aria-label="Filter featured products by category"
          className="flex items-center gap-4 sm:gap-5 overflow-x-auto no-scrollbar border-b border-[#DED7C8] mb-3.5 sm:mb-4"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeFilter === 'all'}
            onClick={() => setActiveFilter('all')}
            className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeFilter === 'all'
                ? 'border-[#173F32] text-[#173F32]'
                : 'border-transparent text-[#2E352D] hover:text-[#173F32]'
            }`}
          >
            All Categories
          </button>

          {activeCategories.map((cat) => (
            <button
              key={cat.slug}
              type="button"
              role="tab"
              aria-selected={activeFilter === cat.slug}
              onClick={() => setActiveFilter(cat.slug)}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeFilter === cat.slug
                  ? 'border-[#173F32] text-[#173F32]'
                  : 'border-transparent text-[#2E352D] hover:text-[#173F32]'
              }`}
            >
              {cat.shortName}
            </button>
          ))}
        </div>

        {/* Vertical Responsive Grid: 2-col mobile (4 items) · 3-col tablet (6 items) · 4-col desktop (8 items) */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2 sm:gap-3.5 lg:gap-4">
          {visibleProducts.map((product, idx) => {
            const visibilityClasses = [
              idx >= mobileLimit ? 'hidden' : 'block',
              idx >= tabletLimit ? 'md:hidden' : 'md:block',
              idx >= desktopLimit ? 'lg:hidden' : 'lg:block',
            ].join(' ');

            return (
              <div key={product.id} className={`min-w-0 ${visibilityClasses}`}>
                <ProductCard product={product} />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { ResilientImage } from '../components/ResilientImage';
import { SeoHead } from '../components/SeoHead';
import { useStore } from '../context/StoreContext';
import { CATEGORY_THEMES } from '../data/categories';
import { getProductsByCategory } from '../data/products';

export function CategoriesPage() {
  const { products, managedCategories, formatPrice, openQuoteModal } = useStore();

  const activeCategories = useMemo(
    () =>
      [...managedCategories]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  return (
    <div className="bg-[#F8F6F1] pb-12">
      <SeoHead
        title="All Categories – Rice & Grains, Honey, Spices, Clothing, Copper & Brass, Gate Hardware | MK Traders"
        description="Explore all six MK Traders marketplace categories: Rice & Grains, Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware & Fittings."
        path="/categories"
        breadcrumbs={[
          { name: 'Home', path: '/' },
          { name: 'All Categories', path: '/categories' },
        ]}
      />

      <div className="mk-container pt-3 sm:pt-4 space-y-3.5 sm:space-y-5">
        <nav aria-label="Breadcrumb" className="text-xs text-[#2E352D] flex items-center gap-2">
          <Link href="/" className="hover:text-[#173F32]">Home</Link>
          <span aria-hidden="true">/</span>
          <span className="font-semibold text-[#141914]">All Categories</span>
        </nav>

        {/* Compact Marketplace Directory Header */}
        <div className="bg-white rounded-xl border border-[#E2DACB] p-3.5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-3 sm:gap-4">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-3xl font-bold text-[#141914] mb-1">
              Shop All {activeCategories.length} Categories
            </h1>
            <p className="text-xs sm:text-sm text-[#2E352D] max-w-2xl">
              Browse Rice &amp; Grains, Natural Honey, Spices &amp; Masala, Clothing, Copper &amp; Brass Utensils, and Gate Hardware &amp; Fittings.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
            className="px-3.5 sm:px-4 py-2 sm:py-2.5 rounded-md bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] transition-colors whitespace-nowrap self-start lg:self-auto cursor-pointer"
          >
            Request Bulk / Wholesale Quote
          </button>
        </div>

        {/* MOBILE: Compact 2-Column Visual Category Directory */}
        <div className="grid grid-cols-2 gap-2 md:hidden">
          {activeCategories.map((category) => {
            const theme = CATEGORY_THEMES[category.slug] || {
              tileBgClass: 'bg-[#F8F6F1]',
              surfaceClass: 'bg-[#F8F6F1]',
              borderClass: 'border-[#E2DACB]',
              accentClass: 'text-[#173F32]',
              tradeNote: 'Retail & Bulk Options',
            };
            const items = getProductsByCategory(category.slug, products);
            const lowestVariant = items.reduce((best, p) => {
              const first = p.variants[0];
              return first && (!best || first.priceINR < best.priceINR) ? first : best;
            }, items[0]?.variants[0]);

            return (
              <article
                key={category.slug}
                className="bg-white rounded-lg border border-[#E2DACB] overflow-hidden flex flex-col min-w-0"
              >
                <Link
                  href={`/category/${category.slug}`}
                  className={`block ${theme.tileBgClass} p-2 pb-0`}
                >
                  <div className="aspect-[4/3.1] rounded-md overflow-hidden bg-white">
                    <ResilientImage
                      src={category.heroImage}
                      alt={category.heroImageAlt}
                      fallbackLabel={category.name}
                      className="w-full h-full object-cover"
                    />
                  </div>
                </Link>

                <div className="p-2.5 flex-1 flex flex-col justify-between gap-2 min-w-0">
                  <div>
                    <h2 className="text-[12.5px] font-bold text-[#141914] leading-snug line-clamp-2">
                      <Link href={`/category/${category.slug}`} className="hover:text-[#173F32]">
                        {category.name}
                      </Link>
                    </h2>
                    <p className="text-[10.5px] text-[#2E352D] mt-0.5 tabular-nums truncate">
                      {items.length} items
                      {lowestVariant ? ` · From ${formatPrice(lowestVariant.priceINR)}` : ''}
                    </p>
                  </div>

                  <p className="text-[10px] text-[#2E352D] line-clamp-1">
                    {category.subcategories.slice(0, 2).join(' · ')}
                  </p>

                  <Link
                    href={`/category/${category.slug}`}
                    className="w-full h-8 rounded-md bg-[#173F32] text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1"
                  >
                    <span>Explore</span>
                    <ArrowRight className="w-3 h-3" />
                  </Link>
                </div>
              </article>
            );
          })}
        </div>

        {/* TABLET & DESKTOP: Detailed 6-Category Visual Cards */}
        <div className="hidden md:grid md:grid-cols-2 gap-4 sm:gap-5">
          {activeCategories.map((category) => {
            const theme = CATEGORY_THEMES[category.slug] || {
              tileBgClass: 'bg-[#F8F6F1]',
              surfaceClass: 'bg-[#F8F6F1]',
              borderClass: 'border-[#E2DACB]',
              accentClass: 'text-[#173F32]',
              tradeNote: 'Retail & Bulk Options',
            };
            const items = getProductsByCategory(category.slug, products);
            const lowestVariant = items.reduce((best, p) => {
              const first = p.variants[0];
              return first && (!best || first.priceINR < best.priceINR) ? first : best;
            }, items[0]?.variants[0]);

            return (
              <article
                key={category.slug}
                className="bg-white rounded-xl border border-[#E2DACB] hover:border-[#C4A46A] transition-all overflow-hidden flex flex-col"
              >
                {/* Top Photo & Quick Details */}
                <div className={`grid grid-cols-12 items-stretch ${theme.surfaceClass} border-b ${theme.borderClass}`}>
                  <div className="col-span-5 min-h-[150px] bg-[#ECE4D5]">
                    <Link href={`/category/${category.slug}`} className="block w-full h-full">
                      <ResilientImage
                        src={category.heroImage}
                        alt={category.heroImageAlt}
                        fallbackLabel={category.name}
                        className="w-full h-full object-cover"
                      />
                    </Link>
                  </div>
                  <div className="col-span-7 p-4 sm:p-5 flex flex-col justify-between">
                    <div>
                      <p className={`text-[11px] font-bold mb-1 ${theme.accentClass}`}>
                        {items.length} Products
                        {lowestVariant ? ` · From ${formatPrice(lowestVariant.priceINR)}` : ''}
                      </p>
                      <h2 className="text-lg sm:text-xl font-bold text-[#141914] mb-1.5">
                        <Link href={`/category/${category.slug}`} className="hover:text-[#173F32]">
                          {category.name}
                        </Link>
                      </h2>
                      <p className="text-xs text-[#2E352D] line-clamp-2 leading-relaxed">
                        {category.tagline}
                      </p>
                    </div>

                    <div className="pt-3 flex flex-wrap gap-1.5">
                      {category.subcategories.map((sub) => (
                        <Link
                          key={sub}
                          href={`/category/${category.slug}?sub=${encodeURIComponent(sub)}`}
                          className="px-2.5 py-1 rounded-md bg-white border border-[#DED7C8] text-[11px] font-semibold text-[#141914] hover:border-[#173F32] hover:text-[#173F32] transition-colors"
                        >
                          {sub}
                        </Link>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Live Product Preview Row */}
                <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                  <div className="grid grid-cols-3 gap-2.5">
                    {items.slice(0, 3).map((item) => (
                      <Link
                        key={item.id}
                        href={`/product/${item.slug}`}
                        className="group block rounded-lg border border-[#EFEAE0] hover:border-[#173F32] p-2 transition-colors"
                      >
                        <div className="aspect-[4/3] rounded-md overflow-hidden bg-[#F3EFE6] mb-1.5">
                          <ResilientImage
                            src={item.images[0]?.src || ''}
                            alt={item.images[0]?.alt || item.name}
                            fallbackLabel={item.name}
                            className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                          />
                        </div>
                        <p className="text-[11px] font-semibold text-[#141914] line-clamp-1">
                          {item.name}
                        </p>
                        <p className="text-[11px] font-bold text-[#173F32] tabular-nums mt-0.5">
                          {formatPrice(item.variants[0]?.priceINR ?? 0)}
                        </p>
                      </Link>
                    ))}
                  </div>

                  <div className="pt-2 border-t border-[#F0EBE0] flex items-center justify-between">
                    <span className="text-[11px] text-[#2E352D] truncate pr-2">
                      {theme.tradeNote}
                    </span>
                    <Link
                      href={`/category/${category.slug}`}
                      className="inline-flex items-center gap-1 px-3.5 py-2 rounded-md bg-[#173F32] text-white hover:bg-[#102B24] text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                    >
                      <span>Shop {category.shortName}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}

import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { Product } from '../types/store';
import { ProductCard } from './ProductCard';

interface SubcategoryLink {
  label: string;
  to: string;
}

interface HorizontalProductRowProps {
  title: string;
  subtitle?: string;
  viewAllTo: string;
  viewAllLabel?: string;
  products: Product[];
  subLinks?: SubcategoryLink[];
  surfaceClass?: string;
  mobileLimit?: number;
  desktopLimit?: number;
}

/**
 * Vertical responsive marketplace product shelf (no horizontal product carousels):
 * - Mobile (< md): 2-column vertical product grid (shows mobileLimit items, default 4)
 * - Tablet (md to < lg): 3-column vertical product grid (shows up to 6 items)
 * - Desktop (lg+): 4-column vertical product grid (shows desktopLimit items, default 4)
 */
export function HorizontalProductRow({
  title,
  subtitle,
  viewAllTo,
  viewAllLabel = 'View All',
  products,
  subLinks,
  surfaceClass = 'bg-[#F8F6F1]',
  mobileLimit = 4,
  desktopLimit = 4,
}: HorizontalProductRowProps) {
  if (products.length === 0) return null;

  const tabletLimit = Math.max(mobileLimit, Math.min(6, Math.max(desktopLimit, 6)));
  const maxItems = Math.max(mobileLimit, tabletLimit, desktopLimit);
  const visibleProducts = products.slice(0, maxItems);

  return (
    <section className={`${surfaceClass} border-t border-[#E6DFD2] py-4 sm:py-6`}>
      <div className="mk-container">
        {/* Section Header */}
        <div className="flex items-end justify-between gap-2 sm:gap-4 mb-3 sm:mb-4">
          <div className="min-w-0 flex-1">
            <h2 className="mk-section-title font-bold text-[#141914] truncate">
              {title}
            </h2>
            {subtitle && (
              <p className="hidden sm:block text-xs text-[#2E352D] mt-0.5 line-clamp-1">
                {subtitle}
              </p>
            )}
            {subLinks && subLinks.length > 0 && (
              <div className="hidden lg:flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-[11.5px] text-[#2E352D]">
                {subLinks.map((sub, idx) => (
                  <span key={sub.label} className="inline-flex items-center gap-3">
                    {idx > 0 && (
                      <span aria-hidden="true" className="text-[#C8BFA9]">
                        /
                      </span>
                    )}
                    <Link
                      to={sub.to}
                      className="font-medium text-[#2E352D] hover:text-[#173F32] hover:underline transition-colors whitespace-nowrap"
                    >
                      {sub.label}
                    </Link>
                  </span>
                ))}
              </div>
            )}
          </div>

          <Link
            to={viewAllTo}
            className="inline-flex items-center gap-1 px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-md bg-[#173F32] text-white hover:bg-[#102B24] text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <span className="sm:hidden">View All</span>
            <span className="hidden sm:inline">{viewAllLabel}</span>
            <ArrowRight className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
          </Link>
        </div>

        {/* Unified Vertical Responsive Grid: 2-col mobile · 3-col tablet · 4-col desktop */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2 sm:gap-3.5 lg:gap-4">
          {visibleProducts.map((product, idx) => {
            const hideOnMobile = idx >= mobileLimit;
            const hideOnTablet = idx >= tabletLimit;
            const hideOnDesktop = idx >= desktopLimit;

            const visibilityClasses = [
              hideOnMobile ? 'hidden' : 'block',
              hideOnTablet ? 'md:hidden' : 'md:block',
              hideOnDesktop ? 'lg:hidden' : 'lg:block',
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

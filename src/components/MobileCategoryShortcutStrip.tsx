'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useStore } from '../context/StoreContext';
import { ResilientImage } from './ResilientImage';

/**
 * Compact horizontal category shortcut strip strictly for mobile (md:hidden),
 * placed directly below the mobile search bar.
 * Displays all active MK Traders categories with circular thumbnails and crisp short labels.
 */
export function MobileCategoryShortcutStrip() {
  const pathname = usePathname() || '/';
  const { managedCategories } = useStore();

  const activeCategories = useMemo(
    () =>
      [...managedCategories]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  return (
    <nav
      aria-label="Quick Category Shortcuts"
      className="md:hidden bg-white border-b border-[#E5DEC9] py-2"
    >
      <div className="flex items-start gap-2 overflow-x-auto no-scrollbar px-2.5">
        {activeCategories.map((cat) => {
          const isActive = pathname === `/category/${cat.slug}`;
          return (
            <Link
              key={cat.slug}
              href={`/category/${cat.slug}`}
              className="flex flex-col items-center w-[62px] shrink-0 group"
            >
              <div
                className={`w-12 h-12 rounded-full overflow-hidden border-2 transition-colors bg-[#F3EFE6] ${
                  isActive ? 'border-[#173F32]' : 'border-[#E2DACB] group-active:border-[#173F32]'
                }`}
              >
                <ResilientImage
                  src={cat.heroImage}
                  alt={cat.heroImageAlt}
                  fallbackLabel={cat.shortName}
                  loading="eager"
                  className="w-full h-full object-cover"
                />
              </div>
              <span
                className={`mt-1 text-[10px] leading-[1.2] text-center line-clamp-2 ${
                  isActive ? 'font-bold text-[#173F32]' : 'font-medium text-[#141914]'
                }`}
              >
                {cat.shortName}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

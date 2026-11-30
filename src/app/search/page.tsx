import { Suspense } from 'react';
import type { Metadata } from 'next';
import { ShopPage } from '../../pages/ShopPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Search Catalog | MK Traders',
  description: 'Search products across MK Traders rice, honey, spices, clothing, copper & brassware, and gate hardware.',
  path: '/search',
  noIndex: true,
});

export default function Page() {
  return (
    <Suspense fallback={null}>
      <ShopPage />
    </Suspense>
  );
}

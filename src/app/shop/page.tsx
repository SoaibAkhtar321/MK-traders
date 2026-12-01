import { Suspense } from 'react';
import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { ShopPage } from '../../views/ShopPage';
import { buildBreadcrumbJsonLd, buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Shop All Products | MK Traders',
  description:
    'Explore the complete MK Traders catalog across Basmati rice, natural honey, Indian spices, clothing, copper & brass utensils, and gate hardware with retail & wholesale packs.',
  path: '/shop',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={buildBreadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'Shop', path: '/shop' },
        ])}
      />
      <Suspense fallback={null}>
        <ShopPage />
      </Suspense>
    </>
  );
}

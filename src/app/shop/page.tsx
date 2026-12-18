import { Suspense } from 'react';
import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { ShopPage } from '../../views/ShopPage';
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  buildWebPageJsonLd,
} from '../../lib/seo';

export const dynamic = 'force-dynamic';

const SHOP_TITLE = 'Shop All Marketplace Products | MK Traders';
const SHOP_DESCRIPTION =
  'Browse all MK Traders products across Basmati rice, natural honey, spices, clothing, copper & brass utensils, and gate hardware with retail & wholesale packs.';

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const params = await searchParams;
  const saved = params.saved === '1';
  const query = typeof params.q === 'string' ? params.q.trim() : '';
  const filter = typeof params.filter === 'string' ? params.filter.trim() : '';
  const category = typeof params.category === 'string' ? params.category.trim() : '';

  if (saved) {
    return buildPageMetadata({
      title: 'Saved Wishlist | MK Traders',
      description: 'Your saved wishlist products on MK Traders.',
      path: '/shop',
      noIndex: true,
      followOnNoIndex: false,
    });
  }

  if (query || filter || category) {
    const dynamicTitle = query
      ? `Search "${query}" | MK Traders`
      : filter === 'popular'
      ? 'Trending Products | MK Traders'
      : filter === 'new'
      ? 'New Arrival Products | MK Traders'
      : SHOP_TITLE;

    return buildPageMetadata({
      title: dynamicTitle,
      description: SHOP_DESCRIPTION,
      path: '/shop',
      noIndex: true,
      followOnNoIndex: true,
    });
  }

  return buildPageMetadata({
    title: SHOP_TITLE,
    description: SHOP_DESCRIPTION,
    path: '/shop',
  });
}

export default function Page() {
  return (
    <>
      <JsonLd
        data={[
          buildWebPageJsonLd({
            name: SHOP_TITLE,
            description: SHOP_DESCRIPTION,
            path: '/shop',
            pageType: 'CollectionPage',
          }),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'Shop', path: '/shop' },
          ]),
        ]}
      />
      <Suspense fallback={null}>
        <ShopPage />
      </Suspense>
    </>
  );
}

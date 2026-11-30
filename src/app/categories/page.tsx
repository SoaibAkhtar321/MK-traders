import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { CategoriesPage } from '../../pages/CategoriesPage';
import { buildBreadcrumbJsonLd, buildPageMetadata } from '../../lib/seo';

export const revalidate = 300;

export const metadata: Metadata = buildPageMetadata({
  title: 'All Product Categories | MK Traders',
  description:
    'Browse all six MK Traders divisions: Rice & Grains, Natural Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware.',
  path: '/categories',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={buildBreadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'Categories', path: '/categories' },
        ])}
      />
      <CategoriesPage />
    </>
  );
}

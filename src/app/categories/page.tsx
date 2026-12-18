import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { CategoriesPage } from '../../views/CategoriesPage';
import {
  buildBreadcrumbJsonLd,
  buildCategoriesCollectionJsonLd,
  buildPageMetadata,
} from '../../lib/seo';
import { getServerCategories } from '../../lib/server/catalog';

export const revalidate = 300;

export const metadata: Metadata = buildPageMetadata({
  title: 'All Product Categories | MK Traders',
  description:
    'Explore all 6 MK Traders categories: Rice & Grains, Natural Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware & Fittings.',
  path: '/categories',
});

export default async function Page() {
  const categories = await getServerCategories();

  return (
    <>
      <JsonLd
        data={[
          buildCategoriesCollectionJsonLd(categories),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'Categories', path: '/categories' },
          ]),
        ]}
      />
      <CategoriesPage />
    </>
  );
}

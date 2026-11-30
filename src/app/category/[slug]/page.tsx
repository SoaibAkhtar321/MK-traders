import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { JsonLd } from '../../../components/JsonLd';
import { CategoryPage } from '../../../pages/CategoryPage';
import {
  buildBreadcrumbJsonLd,
  buildCollectionJsonLd,
  buildPageMetadata,
} from '../../../lib/seo';
import {
  getServerCategories,
  getServerCategoryBySlug,
  getServerProductsByCategory,
} from '../../../lib/server/catalog';

export const revalidate = 300;

export async function generateStaticParams() {
  const categories = await getServerCategories();
  return categories.map((cat) => ({ slug: cat.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const resolvedSlug = slug === 'brass-utensils' ? 'copper-brass' : slug;
  const category = await getServerCategoryBySlug(resolvedSlug);

  if (!category) {
    return buildPageMetadata({
      title: 'Category Not Found | MK Traders',
      description: 'The requested product category could not be found on MK Traders.',
      path: `/category/${slug}`,
      noIndex: true,
    });
  }

  return buildPageMetadata({
    title: category.seoTitle,
    description: category.seoDescription,
    path: `/category/${category.slug}`,
    image: category.heroImage,
  });
}

export default async function Page({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  if (slug === 'brass-utensils') {
    permanentRedirect('/category/copper-brass');
  }

  const category = await getServerCategoryBySlug(slug);
  if (!category) {
    notFound();
  }

  const products = await getServerProductsByCategory(category.slug);

  return (
    <>
      <JsonLd
        data={[
          buildCollectionJsonLd(category, products),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'Categories', path: '/categories' },
            { name: category.name, path: `/category/${category.slug}` },
          ]),
        ]}
      />
      <Suspense fallback={null}>
        <CategoryPage slug={category.slug} />
      </Suspense>
    </>
  );
}

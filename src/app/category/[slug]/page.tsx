import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { JsonLd } from '../../../components/JsonLd';
import { CategoryPage } from '../../../views/CategoryPage';
import {
  buildBreadcrumbJsonLd,
  buildCollectionJsonLd,
  buildFaqJsonLd,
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
    notFound();
  }

  return buildPageMetadata({
    title: category.seoTitle,
    description: category.seoDescription,
    path: `/category/${category.slug}`,
    canonicalUrl: category.canonicalUrl,
    image: category.ogImage || category.heroImage,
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
  const validFaqs = (category.faqEntries || []).filter(
    (f) => f.question?.trim() && f.answer?.trim(),
  );

  const jsonLdItems: Record<string, unknown>[] = [
    buildCollectionJsonLd(category, products),
    buildBreadcrumbJsonLd([
      { name: 'Home', path: '/' },
      { name: 'Categories', path: '/categories' },
      { name: category.name, path: `/category/${category.slug}` },
    ]),
  ];

  if (validFaqs.length > 0) {
    jsonLdItems.push(buildFaqJsonLd(validFaqs));
  }

  return (
    <>
      <JsonLd data={jsonLdItems} />
      <CategoryPage
        slug={category.slug}
        initialCategory={category}
        initialCategoryProducts={products}
      />
    </>
  );
}

import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { JsonLd } from '../../../components/JsonLd';
import { ProductDetailPage } from '../../../views/ProductDetailPage';
import {
  buildBreadcrumbJsonLd,
  buildFaqJsonLd,
  buildPageMetadata,
  buildProductJsonLd,
} from '../../../lib/seo';
import {
  getServerApprovedProductReviews,
  getServerCatalog,
  getServerProductBySlug,
} from '../../../lib/server/catalog';

export const revalidate = 120;

export async function generateStaticParams() {
  const products = await getServerCatalog();
  return products.map((product) => ({ slug: product.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const product = await getServerProductBySlug(slug);

  if (!product) {
    notFound();
  }

  return buildPageMetadata({
    title: product.seoTitle || `${product.name} | MK Traders`,
    description: product.seoDescription || product.shortSubtitle || product.description,
    path: `/product/${product.slug}`,
    canonicalUrl: product.canonicalUrl,
    image: product.ogImage || product.images[0]?.src,
  });
}

export default async function Page({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const product = await getServerProductBySlug(slug);

  if (!product) {
    notFound();
  }

  const reviewSummary = await getServerApprovedProductReviews(product.id);
  const validFaqs = (product.faqEntries || []).filter(
    (f) => f.question?.trim() && f.answer?.trim(),
  );

  const jsonLdItems: Record<string, unknown>[] = [
    buildProductJsonLd(product, reviewSummary),
    buildBreadcrumbJsonLd([
      { name: 'Home', path: '/' },
      { name: product.categoryName, path: `/category/${product.category}` },
      { name: product.name, path: `/product/${product.slug}` },
    ]),
  ];

  if (validFaqs.length > 0) {
    jsonLdItems.push(buildFaqJsonLd(validFaqs));
  }

  return (
    <>
      <JsonLd data={jsonLdItems} />
      <Suspense
        fallback={
          <div className="min-h-[85vh] bg-[#F8F6F1]" aria-busy="true" aria-label="Loading product" />
        }
      >
        <ProductDetailPage slug={product.slug} />
      </Suspense>
    </>
  );
}

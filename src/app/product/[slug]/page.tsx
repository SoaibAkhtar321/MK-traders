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
  getServerProductBySlug,
  getServerPublishedProductSlugs,
} from '../../../lib/server/catalog';

export const revalidate = 120;

export async function generateStaticParams() {
  const slugs = await getServerPublishedProductSlugs();
  return slugs.map((slug) => ({ slug }));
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

  const prices = product.variants
    .map((v) => v.priceINR)
    .filter((n) => Number.isFinite(n) && n > 0);
  const minPriceINR = prices.length > 0 ? Math.min(...prices) : null;

  const fallbackDesc = `${product.name} in ${product.categoryName}${
    minPriceINR !== null ? ` — starting at ₹${minPriceINR.toLocaleString('en-IN')}` : ''
  }. Available in retail & bulk packs at MK Traders.`;

  const seoDescription =
    product.seoDescription && product.seoDescription.trim() !== product.name
      ? product.seoDescription.trim()
      : product.shortSubtitle && product.shortSubtitle.trim() !== product.name
      ? product.shortSubtitle.trim()
      : product.description?.trim() || fallbackDesc;

  const allVariantsOutOfStock =
    product.variants.length > 0 && product.variants.every((v) => v.inStock === false);
  const isOutOfStock = product.availability === 'out_of_stock' || allVariantsOutOfStock;

  return buildPageMetadata({
    title: product.seoTitle?.trim() || `${product.name} | MK Traders`,
    description: seoDescription,
    path: `/product/${product.slug}`,
    canonicalUrl: product.canonicalUrl,
    image: product.ogImage || product.images.find((i) => i.isPrimary)?.src || product.images[0]?.src,
    other: {
      ...(minPriceINR !== null
        ? {
            'product:price:amount': String(minPriceINR),
            'product:price:currency': 'INR',
          }
        : {}),
      'product:availability': isOutOfStock ? 'out of stock' : 'in stock',
      'product:brand': 'MK Traders',
      'product:category': product.categoryName,
    },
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
      <ProductDetailPage slug={product.slug} initialProduct={product} />
    </>
  );
}

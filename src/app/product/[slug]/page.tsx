import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { JsonLd } from '../../../components/JsonLd';
import { ProductDetailPage } from '../../../pages/ProductDetailPage';
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  buildProductJsonLd,
} from '../../../lib/seo';
import {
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
    return buildPageMetadata({
      title: 'Product Not Found | MK Traders',
      description: 'The requested product could not be found in the MK Traders catalog.',
      path: `/product/${slug}`,
      noIndex: true,
    });
  }

  return buildPageMetadata({
    title: product.seoTitle || `${product.name} | MK Traders`,
    description: product.seoDescription || product.shortSubtitle || product.description,
    path: `/product/${product.slug}`,
    image: product.images[0]?.src,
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

  return (
    <>
      <JsonLd
        data={[
          buildProductJsonLd(product),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: product.categoryName, path: `/category/${product.category}` },
            { name: product.name, path: `/product/${product.slug}` },
          ]),
        ]}
      />
      <Suspense fallback={null}>
        <ProductDetailPage slug={product.slug} />
      </Suspense>
    </>
  );
}

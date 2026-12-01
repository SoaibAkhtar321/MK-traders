import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { PolicyPage } from '../../views/PolicyPage';
import { buildBreadcrumbJsonLd, buildPageMetadata } from '../../lib/seo';

export const revalidate = 3600;

export const metadata: Metadata = buildPageMetadata({
  title: 'Bulk & Wholesale Orders | MK Traders',
  description:
    'How to place wholesale, dealer, contractor, and export bulk orders across all six MK Traders product categories.',
  path: '/bulk-orders',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={buildBreadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'Bulk & Wholesale Orders', path: '/bulk-orders' },
        ])}
      />
      <PolicyPage type="bulk-orders" />
    </>
  );
}

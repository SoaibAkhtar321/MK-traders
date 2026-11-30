import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { PolicyPage } from '../../pages/PolicyPage';
import { buildBreadcrumbJsonLd, buildPageMetadata } from '../../lib/seo';

export const revalidate = 3600;

export const metadata: Metadata = buildPageMetadata({
  title: 'Cancellation Policy | MK Traders',
  description:
    'Rules and timelines for cancelling retail or wholesale orders with MK Traders before dispatch.',
  path: '/cancellation-policy',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={buildBreadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'Order Cancellation Policy', path: '/cancellation-policy' },
        ])}
      />
      <PolicyPage type="cancellation" />
    </>
  );
}

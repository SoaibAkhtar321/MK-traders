import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { PolicyPage } from '../../pages/PolicyPage';
import { buildBreadcrumbJsonLd, buildPageMetadata } from '../../lib/seo';

export const revalidate = 3600;

export const metadata: Metadata = buildPageMetadata({
  title: 'Shipping & Delivery Policy | MK Traders',
  description:
    'Domestic India dispatch guidelines and international export freight quotation workflow for MK Traders.',
  path: '/shipping-policy',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={buildBreadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'Shipping & Delivery Policy', path: '/shipping-policy' },
        ])}
      />
      <PolicyPage type="shipping" />
    </>
  );
}

import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { PolicyPage } from '../../views/PolicyPage';
import { buildBreadcrumbJsonLd, buildPageMetadata } from '../../lib/seo';

export const revalidate = 3600;

export const metadata: Metadata = buildPageMetadata({
  title: 'Return & Refund Policy | MK Traders',
  description:
    'Return, replacement, transit damage claim, and refund terms across food commodities, clothing, brassware, and hardware at MK Traders.',
  path: '/returns-policy',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={buildBreadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'Return & Refund Policy', path: '/returns-policy' },
        ])}
      />
      <PolicyPage type="returns" />
    </>
  );
}

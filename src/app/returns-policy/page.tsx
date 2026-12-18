import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { PolicyPage } from '../../views/PolicyPage';
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  buildWebPageJsonLd,
} from '../../lib/seo';

export const revalidate = 3600;

const RETURNS_TITLE = 'Return & Refund Policy | MK Traders';
const RETURNS_DESCRIPTION =
  'Return, replacement, transit damage claim, and refund terms across food commodities, clothing, brassware, and hardware at MK Traders.';

export const metadata: Metadata = buildPageMetadata({
  title: RETURNS_TITLE,
  description: RETURNS_DESCRIPTION,
  path: '/returns-policy',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={[
          buildWebPageJsonLd({
            name: RETURNS_TITLE,
            description: RETURNS_DESCRIPTION,
            path: '/returns-policy',
          }),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'Return & Refund Policy', path: '/returns-policy' },
          ]),
        ]}
      />
      <PolicyPage type="returns" />
    </>
  );
}

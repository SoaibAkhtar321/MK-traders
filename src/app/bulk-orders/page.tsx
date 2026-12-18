import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { PolicyPage } from '../../views/PolicyPage';
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  buildWebPageJsonLd,
} from '../../lib/seo';

export const revalidate = 3600;

const BULK_TITLE = 'Bulk & Wholesale Orders | MK Traders';
const BULK_DESCRIPTION =
  'Order 25 kg–50 kg bags, honey drums, wholesale apparel bundles, brassware dozens & hardware boxes or request custom B2B & export quotes from MK Traders.';

export const metadata: Metadata = buildPageMetadata({
  title: BULK_TITLE,
  description: BULK_DESCRIPTION,
  path: '/bulk-orders',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={[
          buildWebPageJsonLd({
            name: BULK_TITLE,
            description: BULK_DESCRIPTION,
            path: '/bulk-orders',
          }),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'Bulk & Wholesale Orders', path: '/bulk-orders' },
          ]),
        ]}
      />
      <PolicyPage type="bulk-orders" />
    </>
  );
}

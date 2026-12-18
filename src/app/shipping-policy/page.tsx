import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { PolicyPage } from '../../views/PolicyPage';
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  buildWebPageJsonLd,
} from '../../lib/seo';

export const revalidate = 3600;

const SHIPPING_TITLE = 'Shipping & Delivery Policy | MK Traders';
const SHIPPING_DESCRIPTION =
  'Domestic India dispatch guidelines and international export freight quotation workflow for MK Traders.';

export const metadata: Metadata = buildPageMetadata({
  title: SHIPPING_TITLE,
  description: SHIPPING_DESCRIPTION,
  path: '/shipping-policy',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={[
          buildWebPageJsonLd({
            name: SHIPPING_TITLE,
            description: SHIPPING_DESCRIPTION,
            path: '/shipping-policy',
          }),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'Shipping & Delivery Policy', path: '/shipping-policy' },
          ]),
        ]}
      />
      <PolicyPage type="shipping" />
    </>
  );
}

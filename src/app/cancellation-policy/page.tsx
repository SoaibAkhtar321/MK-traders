import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { PolicyPage } from '../../views/PolicyPage';
import {
  buildBreadcrumbJsonLd,
  buildPageMetadata,
  buildWebPageJsonLd,
} from '../../lib/seo';

export const revalidate = 3600;

const CANCELLATION_TITLE = 'Cancellation Policy | MK Traders';
const CANCELLATION_DESCRIPTION =
  'Rules and timelines for cancelling retail or wholesale orders with MK Traders before dispatch.';

export const metadata: Metadata = buildPageMetadata({
  title: CANCELLATION_TITLE,
  description: CANCELLATION_DESCRIPTION,
  path: '/cancellation-policy',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={[
          buildWebPageJsonLd({
            name: CANCELLATION_TITLE,
            description: CANCELLATION_DESCRIPTION,
            path: '/cancellation-policy',
          }),
          buildBreadcrumbJsonLd([
            { name: 'Home', path: '/' },
            { name: 'Order Cancellation Policy', path: '/cancellation-policy' },
          ]),
        ]}
      />
      <PolicyPage type="cancellation" />
    </>
  );
}

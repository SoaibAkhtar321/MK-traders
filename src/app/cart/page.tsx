import type { Metadata } from 'next';
import { CartPage } from '../../pages/CartPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Shopping Bag | MK Traders',
  description: 'Review your selected retail packs and wholesale items in your MK Traders bag.',
  path: '/cart',
  noIndex: true,
});

export default function Page() {
  return <CartPage />;
}

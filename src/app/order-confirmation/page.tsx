import type { Metadata } from 'next';
import { OrderConfirmationPage } from '../../views/OrderConfirmationPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Order Confirmation | MK Traders',
  description: 'Your MK Traders order confirmation and private tracking receipt.',
  path: '/order-confirmation',
  noIndex: true,
});

export default function Page() {
  return <OrderConfirmationPage />;
}

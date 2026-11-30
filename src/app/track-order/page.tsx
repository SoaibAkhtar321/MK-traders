import { Suspense } from 'react';
import type { Metadata } from 'next';
import { TrackOrderPage } from '../../pages/TrackOrderPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Track Order | MK Traders',
  description: 'Check live fulfillment and shipment status for your MK Traders order.',
  path: '/track-order',
  noIndex: true,
});

export default function Page() {
  return (
    <Suspense fallback={null}>
      <TrackOrderPage />
    </Suspense>
  );
}

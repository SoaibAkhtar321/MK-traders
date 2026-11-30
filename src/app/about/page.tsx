import type { Metadata } from 'next';
import { JsonLd } from '../../components/JsonLd';
import { AboutPage } from '../../pages/AboutPage';
import { buildBreadcrumbJsonLd, buildPageMetadata } from '../../lib/seo';

export const revalidate = 3600;

export const metadata: Metadata = buildPageMetadata({
  title: 'About MK Traders – Sourcing, Quality & Indian Export Capabilities',
  description:
    'Learn about MK Traders sourcing standards, domestic retail & wholesale fulfillment, and international export capabilities across India.',
  path: '/about',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={buildBreadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'About Us', path: '/about' },
        ])}
      />
      <AboutPage />
    </>
  );
}

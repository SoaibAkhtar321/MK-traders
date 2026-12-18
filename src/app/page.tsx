import type { Metadata } from 'next';
import { JsonLd } from '../components/JsonLd';
import { HomePage } from '../views/HomePage';
import { buildPageMetadata, buildWebPageJsonLd } from '../lib/seo';

export const revalidate = 300;

const HOME_TITLE = 'MK Traders | Rice, Honey, Spices, Clothing & Wholesale Products';
const HOME_DESCRIPTION =
  'Shop quality rice, natural honey, spices, clothing, copper and brass utensils, and gate hardware at MK Traders. Explore retail and wholesale products with bulk enquiry and delivery across India.';

export const metadata: Metadata = buildPageMetadata({
  title: HOME_TITLE,
  description: HOME_DESCRIPTION,
  path: '/',
  image: '/assets/images/hero_mk_traders_export_1795808401964.jpg',
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={buildWebPageJsonLd({
          name: HOME_TITLE,
          description: HOME_DESCRIPTION,
          path: '/',
        })}
      />
      <HomePage />
    </>
  );
}

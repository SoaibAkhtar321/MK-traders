import type { Metadata } from 'next';
import { HomePage } from '../views/HomePage';
import { buildPageMetadata } from '../lib/seo';

export const revalidate = 300;

export const metadata: Metadata = buildPageMetadata({
  title: 'MK Traders | Indian Multi-Category Retail, Wholesale & Export Marketplace',
  description:
    'Shop premium Basmati & Sona Masoori rice, natural forest honey, authentic Indian spices & masala, traditional clothing, solid copper & brass utensils, and heavy-duty gate hardware directly from MK Traders.',
  path: '/',
  image: '/assets/images/hero_mk_traders_export_1795808401964.jpg',
});

export default function Page() {
  return <HomePage />;
}

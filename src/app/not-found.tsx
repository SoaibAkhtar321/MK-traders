import type { Metadata } from 'next';
import { NotFoundPage } from '../pages/NotFoundPage';

export const metadata: Metadata = {
  title: 'Page Not Found | MK Traders',
  description: 'The requested page or product could not be found on MK Traders.',
  robots: {
    index: false,
    follow: false,
  },
};

export default function NotFound() {
  return <NotFoundPage />;
}

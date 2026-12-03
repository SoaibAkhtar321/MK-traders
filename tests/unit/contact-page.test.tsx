// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_SETTINGS } from '../../src/config/business';
import { ContactPage } from '../../src/views/ContactPage';

if (typeof globalThis.IntersectionObserver === 'undefined') {
  globalThis.IntersectionObserver = class IntersectionObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
    root = null;
    rootMargin = '';
    thresholds = [];
  } as unknown as typeof IntersectionObserver;
}

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/contact',
}));

vi.mock('../../src/context/StoreContext', () => ({
  useStore: () => ({
    businessSettings: DEFAULT_BUSINESS_SETTINGS,
  }),
}));

vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({
    accessToken: null,
  }),
}));

vi.mock('../../src/components/TurnstileWidget', () => ({
  TurnstileWidget: () => null,
  isTurnstileClientConfigured: () => false,
}));

describe('ContactPage contact links and showroom map', () => {
  it('renders tel: link, Chat on WhatsApp button, and Visit our showroom Google Maps embed', () => {
    render(React.createElement(ContactPage));

    const telLinks = screen.getAllByRole('link', { name: /\+91 80573 84418/i });
    expect(telLinks.length).toBeGreaterThanOrEqual(1);
    expect(telLinks[0]).toHaveAttribute('href', 'tel:+918057384418');

    const waLinks = screen.getAllByRole('link', { name: /chat on whatsapp/i });
    expect(waLinks.length).toBeGreaterThanOrEqual(1);
    expect(waLinks[0]).toHaveAttribute('href', 'https://wa.me/918057384418');

    expect(screen.getByRole('heading', { name: /visit our showroom/i })).toBeInTheDocument();
    expect(screen.getByText('28.9055750, 79.0057781')).toBeInTheDocument();

    const directionsLink = screen.getByRole('link', { name: /get directions/i });
    expect(directionsLink).toHaveAttribute(
      'href',
      'https://www.google.com/maps/dir/?api=1&destination=28.9055750,79.0057781',
    );

    const openMapLink = screen.getByRole('link', { name: /open in google maps/i });
    expect(openMapLink).toHaveAttribute(
      'href',
      'https://www.google.com/maps/search/?api=1&query=28.9055750,79.0057781',
    );

    const mapIframe = screen.getByTitle('MK Traders Showroom Location Map');
    expect(mapIframe).toHaveAttribute(
      'src',
      'https://www.google.com/maps?q=28.9055750,79.0057781&z=17&output=embed',
    );
  });
});

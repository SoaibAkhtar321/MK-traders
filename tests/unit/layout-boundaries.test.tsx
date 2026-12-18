// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RouteError from '../../src/app/error';
import NotFound from '../../src/app/not-found';
import { AppProviders } from '../../src/components/AppProviders';
import { DEFAULT_BUSINESS_SETTINGS } from '../../src/config/business';
import { PRODUCTS } from '../../src/data/products';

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
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/faqs',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('../../src/components/PolicyConsentGate', () => ({
  PolicyConsentGate: () => null,
}));

vi.mock('../../src/components/QuickQuoteModal', () => ({
  QuickQuoteModal: () => null,
}));

vi.mock('../../src/components/CartDrawer', () => ({
  CartDrawer: () => null,
}));

afterEach(() => {
  cleanup();
});

describe('Layout duplication prevention across AppProviders, NotFound, and RouteError', () => {
  it('renders exactly one header, one category nav, one main, and one footer on 404 NotFound pages', () => {
    const { container } = render(
      React.createElement(
        AppProviders,
        {
          initialProducts: PRODUCTS.slice(0, 3),
          initialBusinessSettings: DEFAULT_BUSINESS_SETTINGS,
        },
        React.createElement(NotFound),
      ),
    );

    expect(container.querySelectorAll('header')).toHaveLength(1);
    expect(container.querySelectorAll('footer')).toHaveLength(1);
    expect(container.querySelectorAll('main')).toHaveLength(1);
    expect(container.querySelectorAll('nav[aria-label="Marketplace Categories"]')).toHaveLength(1);
    expect(container.textContent).toContain('Page Not Found');
  });

  it('renders exactly one header, one main, and one footer on route Error boundaries', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(
      React.createElement(
        AppProviders,
        {
          initialProducts: PRODUCTS.slice(0, 3),
          initialBusinessSettings: DEFAULT_BUSINESS_SETTINGS,
        },
        React.createElement(RouteError, {
          error: new Error('Simulated runtime failure'),
          reset: vi.fn(),
        }),
      ),
    );

    expect(container.querySelectorAll('header')).toHaveLength(1);
    expect(container.querySelectorAll('footer')).toHaveLength(1);
    expect(container.querySelectorAll('main')).toHaveLength(1);
    expect(container.textContent).toContain('Something went wrong');
  });
});

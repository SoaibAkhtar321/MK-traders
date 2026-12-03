'use client';

import React from 'react';
import { MotionConfig } from 'motion/react';
import { AuthProvider } from '../context/AuthContext';
import { StoreProvider } from '../context/StoreContext';
import { Layout } from './Layout';
import type { BusinessSettings, Product } from '../types/store';

export function AppProviders({
  children,
  initialProducts,
  initialBusinessSettings,
}: {
  children: React.ReactNode;
  initialProducts?: Product[];
  initialBusinessSettings?: BusinessSettings;
}) {
  return (
    <MotionConfig reducedMotion="user">
      <AuthProvider>
        <StoreProvider
          initialProducts={initialProducts}
          initialBusinessSettings={initialBusinessSettings}
        >
          <Layout>{children}</Layout>
        </StoreProvider>
      </AuthProvider>
    </MotionConfig>
  );
}

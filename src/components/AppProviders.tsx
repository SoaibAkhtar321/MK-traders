'use client';

import React from 'react';
import { MotionConfig } from 'motion/react';
import { AuthProvider } from '../context/AuthContext';
import { StoreProvider } from '../context/StoreContext';
import { Layout } from './Layout';
import type { Product } from '../types/store';

export function AppProviders({
  children,
  initialProducts,
}: {
  children: React.ReactNode;
  initialProducts?: Product[];
}) {
  return (
    <MotionConfig reducedMotion="user">
      <AuthProvider>
        <StoreProvider initialProducts={initialProducts}>
          <Layout>{children}</Layout>
        </StoreProvider>
      </AuthProvider>
    </MotionConfig>
  );
}

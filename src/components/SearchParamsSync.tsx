'use client';

import { Suspense, useEffect } from 'react';
import { useSearchParams, type ReadonlyURLSearchParams } from 'next/navigation';

function SearchParamsEffect({
  onChange,
}: {
  onChange: (params: ReadonlyURLSearchParams) => void;
}) {
  const searchParams = useSearchParams();

  useEffect(() => {
    if (searchParams) {
      onChange(searchParams);
    }
  }, [searchParams, onChange]);

  return null;
}

/**
 * Isolates Next.js `useSearchParams()` inside a tiny `fallback={null}` Suspense boundary
 * so parent page views render their full server HTML (including a single `<h1>`) cleanly
 * without Suspense fallback duplication or CSR bailout.
 */
export function SearchParamsSync({
  onChange,
}: {
  onChange: (params: ReadonlyURLSearchParams) => void;
}) {
  return (
    <Suspense fallback={null}>
      <SearchParamsEffect onChange={onChange} />
    </Suspense>
  );
}

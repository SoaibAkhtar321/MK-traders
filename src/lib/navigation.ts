'use client';

import { useCallback } from 'react';
import { usePathname, useRouter } from 'next/navigation';

/**
 * Clean Next.js App Router helper for updating URL query parameters without scroll jump.
 */
export function useSearchParamUpdater() {
  const router = useRouter();
  const pathname = usePathname() || '/';

  return useCallback(
    (
      next: URLSearchParams | Record<string, string>,
      options: { replace?: boolean } = { replace: true },
    ) => {
      const sp = next instanceof URLSearchParams ? next : new URLSearchParams(next);
      const qs = sp.toString();
      const target = qs ? `${pathname}?${qs}` : pathname;
      if (options.replace !== false) {
        router.replace(target, { scroll: false });
      } else {
        router.push(target);
      }
    },
    [router, pathname],
  );
}

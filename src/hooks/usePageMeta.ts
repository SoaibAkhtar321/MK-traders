'use client';

import { useEffect } from 'react';

interface PageMetaOptions {
  title: string;
  description?: string;
  noIndex?: boolean;
}

export function usePageMeta({ title, description, noIndex }: PageMetaOptions) {
  useEffect(() => {
    document.title = title;

    if (description) {
      let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
      if (!meta) {
        meta = document.createElement('meta');
        meta.name = 'description';
        document.head.appendChild(meta);
      }
      meta.content = description;
    }

    if (noIndex !== undefined) {
      let robots = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
      if (noIndex) {
        if (!robots) {
          robots = document.createElement('meta');
          robots.name = 'robots';
          document.head.appendChild(robots);
        }
        robots.content = 'noindex, nofollow';
      } else if (robots) {
        robots.content = 'index, follow';
      }
    }
  }, [title, description, noIndex]);
}

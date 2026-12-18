import { quotePostgrestLogicValue } from './postgrest';

/** Bound public catalogue page size to keep product/image joins below Worker limits. */
export const PUBLIC_CATALOG_PAGE_SIZE = 100;
export const PUBLIC_CATALOG_MAX_PAGE_SIZE = 100;

export type CatalogCursor = { updatedAt: string; id: string };

/** URLSearchParams encodes this opaque-to-the-client JSON token on the wire. */
export function encodeCatalogCursor(last: CatalogCursor): string {
  return JSON.stringify([last.updatedAt, last.id]);
}

export function decodeCatalogCursor(value: string | null): CatalogCursor | null {
  if (value === null || value === '') return null;
  if (value.length > 320) throw new Error('INVALID_CATALOG_CURSOR');
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length !== 2) throw new Error('invalid');
    const [updatedAt, id] = parsed;
    if (typeof updatedAt !== 'string' || typeof id !== 'string' ||
        updatedAt.length > 64 || !updatedAt.includes('T') ||
        !Number.isFinite(Date.parse(updatedAt)) || !id.trim() || id.length > 128) {
      throw new Error('invalid');
    }
    return { updatedAt, id };
  } catch {
    throw new Error('INVALID_CATALOG_CURSOR');
  }
}

/** Ordering: updated_at DESC, id ASC. No offset drift between pages. */
export function catalogCursorPostgrestFilter(cursor: CatalogCursor): string {
  const time = quotePostgrestLogicValue(cursor.updatedAt, 64);
  const id = quotePostgrestLogicValue(cursor.id, 128);
  return `or=(updated_at.lt.${time},and(updated_at.eq.${time},id.gt.${id}))`;
}

export function deduplicateCatalogPage<T extends { id: string }>(old: T[], incoming: T[]): T[] {
  const seen = new Set<string>();
  return [...old, ...incoming].filter((item) => {
    const id = item?.id;
    if (typeof id !== 'string' || !id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * PostgREST Query & Filter Safety Helpers
 *
 * Centralizes validation, quoting, and wildcard escaping for all server-side
 * Supabase PostgREST queries so untrusted user input can never break out of
 * `or=(...)`, `in.(...)`, `eq.`, or `ilike` filter grammars, inject SQL LIKE
 * wildcards (`%`, `_`), or traverse REST paths.
 */

const SAFE_IDENTIFIER_RE = /^[a-z][a-z0-9_]{0,62}$/;
const SAFE_TABLE_PATH_RE = /^(?:rpc\/)?[a-z][a-z0-9_]{0,62}(?:\?.*)?$/;
const ASCII_CONTROL_RE = /[\x00-\x1f\x7f]/g;
const POSTGREST_LOGIC_META_RE = /[*(),\\"]/g;

export const SAFE_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SAFE_FILTER_TOKEN_RE = /^[a-zA-Z0-9._:@+-]{1,128}$/;

/**
 * Ensures a column name is a strictly static snake_case SQL identifier.
 */
export function assertSafePostgrestColumn(column: string): string {
  if (!SAFE_IDENTIFIER_RE.test(column)) {
    throw new Error(`Unsafe PostgREST column identifier rejected: "${column}"`);
  }
  return column;
}

/**
 * Verifies a `tablePath` passed to `supabaseAdminFetch` targets only a valid
 * table or `rpc/<function>` endpoint with no path traversal or control bytes.
 */
export function isSafeSupabaseTablePath(tablePath: string): boolean {
  if (typeof tablePath !== 'string' || tablePath.length === 0) return false;
  if (ASCII_CONTROL_RE.test(tablePath)) return false;
  const [rawPath] = tablePath.split('?', 1);
  if (rawPath.includes('..') || rawPath.includes('//') || rawPath.includes('\\')) {
    return false;
  }
  return SAFE_TABLE_PATH_RE.test(rawPath);
}

/**
 * Sanitizes a user search string for safe interpolation inside PostgREST
 * `col.ilike.*<term>*` clauses:
 * - Strips ASCII control characters and caps length.
 * - Strips PostgREST logic-tree & quoting syntax characters (`*`, `(`, `)`, `,`, `\`, `"`).
 * - Escapes PostgreSQL LIKE/ILIKE wildcards (`%` -> `\%`, `_` -> `\_`) so they match literally.
 */
export function sanitizePostgrestIlikeTerm(raw: string, maxLength = 100): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(ASCII_CONTROL_RE, '')
    .trim()
    .slice(0, maxLength)
    .replace(POSTGREST_LOGIC_META_RE, '')
    .trim();

  if (!cleaned) return '';

  return cleaned.replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/**
 * Builds a safe PostgREST `or=(col1.ilike.*term*,col2.ilike.*term*)` filter string.
 * Returns `null` when the sanitized query is empty (avoiding degenerate `ilike.**` scans).
 */
export function buildPostgrestOrIlikeFilter(
  columns: readonly string[],
  rawQuery: string,
  maxLength = 100,
): string | null {
  if (columns.length === 0) return null;
  const safeTerm = sanitizePostgrestIlikeTerm(rawQuery, maxLength);
  if (!safeTerm) return null;

  const encoded = encodeURIComponent(safeTerm);
  const clauses = columns.map((col) => {
    const safeCol = assertSafePostgrestColumn(col);
    return `${safeCol}.ilike.*${encoded}*`;
  });
  return `or=(${clauses.join(',')})`;
}

/**
 * Safely quotes and URL-encodes a scalar value for use inside PostgREST
 * `or=(...)` / `and=(...)` expressions (e.g. `order_number.eq.${quotePostgrestLogicValue(v)}`).
 * Escapes backslashes and double quotes per PostgREST's double-quoted string grammar.
 */
export function quotePostgrestLogicValue(raw: string, maxLength = 256): string {
  const cleaned = String(raw || '')
    .replace(ASCII_CONTROL_RE, '')
    .trim()
    .slice(0, maxLength);
  const escaped = cleaned.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return encodeURIComponent(`"${escaped}"`);
}

/**
 * Builds a safe PostgREST `column=in.(...)` filter using properly escaped
 * double-quoted string literals so commas, parentheses, quotes, and trailing
 * backslashes in untrusted values can never break out of the `in.(...)` grammar.
 */
export function buildPostgrestInFilter(
  column: string,
  values: readonly string[],
  options?: {
    maxItems?: number;
    maxItemLength?: number;
    pattern?: RegExp;
  },
): string | null {
  const safeCol = assertSafePostgrestColumn(column);
  const maxItems = options?.maxItems ?? 200;
  const maxItemLength = options?.maxItemLength ?? 128;
  const pattern = options?.pattern;

  const unique = new Set<string>();
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.replace(ASCII_CONTROL_RE, '').trim();
    if (!cleaned || cleaned.length > maxItemLength) continue;
    if (pattern && !pattern.test(cleaned)) continue;
    unique.add(cleaned);
    if (unique.size >= maxItems) break;
  }

  if (unique.size === 0) return null;

  const quotedList = Array.from(unique)
    .map((val) => {
      const escaped = val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      return `"${escaped}"`;
    })
    .join(',');

  return `${safeCol}=in.(${encodeURIComponent(quotedList)})`;
}

/**
 * Builds a safe PostgREST `column=eq.<encoded>` filter after stripping control
 * characters and enforcing optional length/pattern allowlists.
 */
export function buildPostgrestEqFilter(
  column: string,
  rawValue: string,
  options?: {
    maxLength?: number;
    pattern?: RegExp;
  },
): string | null {
  const safeCol = assertSafePostgrestColumn(column);
  const maxLength = options?.maxLength ?? 128;
  const cleaned = String(rawValue || '')
    .replace(ASCII_CONTROL_RE, '')
    .trim();
  if (!cleaned || cleaned.length > maxLength) return null;
  if (options?.pattern && !options.pattern.test(cleaned)) return null;
  return `${safeCol}=eq.${encodeURIComponent(cleaned)}`;
}

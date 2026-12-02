/**
 * Safe RFC 4180 CSV serializer & parser for server-generated admin exports and bulk imports.
 * Protects spreadsheet users against CSV formula injection (=, +, -, @, tab, CR).
 */

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  str = str.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Neutralize Excel/Sheets formula injection while preserving pure negative numbers
  if (FORMULA_PREFIX_RE.test(str) && !/^-\d+(\.\d+)?$/.test(str)) {
    str = `'${str}`;
  }

  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsvDocument(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const bodyLines = rows.map((row) => row.map(escapeCsvCell).join(','));
  // UTF-8 BOM ensures Excel renders ₹ and Unicode properly
  return `\uFEFF${[headerLine, ...bodyLines].join('\r\n')}\r\n`;
}

export function csvDownloadResponse(filename: string, csvContent: string): Response {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]+/g, '_');
  return new Response(csvContent, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeName}"`,
      'Cache-Control': 'private, no-store, no-cache, must-revalidate, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

/**
 * Parses an RFC 4180 CSV string into header-keyed objects.
 */
export function parseCsvText(rawText: string, maxRows = 500): {
  headers: string[];
  rows: Record<string, string>[];
  truncated: boolean;
} {
  const cleaned = rawText.replace(/^\uFEFF/, '');
  const matrix: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && cleaned[i + 1] === '\n') i += 1;
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        matrix.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      matrix.push(row);
    }
  }

  if (matrix.length === 0) {
    return { headers: [], rows: [], truncated: false };
  }

  const headers = matrix[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const dataLines = matrix.slice(1);
  const truncated = dataLines.length > maxRows;
  const rows = dataLines.slice(0, maxRows).map((cells) => {
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      if (headers[c]) {
        obj[headers[c]] = (cells[c] ?? '').trim();
      }
    }
    return obj;
  });

  return { headers, rows, truncated };
}

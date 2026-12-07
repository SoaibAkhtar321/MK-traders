import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'supabase', 'migrations');
const file = readdirSync(dir).find((f) => f.startsWith('0028_'))!;
const sql = readFileSync(join(dir, file), 'utf8');

describe('migration 0028 (Phase 4: F6 + A2) static contract', () => {
  it('is the next migration after 0027 and historical migrations are not renamed', () => {
    const names = readdirSync(dir).filter((f) => /^\d{4}_/.test(f)).sort();
    const idx = names.indexOf(file);
    expect(idx).toBeGreaterThan(0);
    expect(names[idx - 1].startsWith('0027_')).toBe(true);
  });
  it('adds NOT VALID FKs to orders(order_number) with ON DELETE RESTRICT, validated only when clean', () => {
    expect(sql).toContain('order_refunds_order_number_fkey');
    expect(sql).toContain('provider_refund_ledger_order_number_fkey');
    expect(sql).toMatch(/ON DELETE RESTRICT NOT VALID/);
    expect(sql).toContain('VALIDATE CONSTRAINT');
  });
  it('serialises gateway refund ownership with an advisory lock and checks both tables', () => {
    expect(sql).toContain("pg_advisory_xact_lock(hashtext('gateway_refund:'");
    expect(sql).toContain('refund_gateway_id_single_owner');
    expect(sql).toMatch(/FROM public\.provider_refund_ledger l[\s\S]*FROM public\.order_refunds r/);
  });
  it('makes ledger identity/amount immutable and processed/failed terminal', () => {
    expect(sql).toContain('provider_refund_ledger_immutability_guard');
    expect(sql).toContain("OLD.status IN ('processed', 'failed')");
  });
  it('enforces payments.order_number consistency with payments.order_id', () => {
    expect(sql).toContain('payments_order_identity_guard');
  });
  it('records existing violations without deleting or rewriting financial rows', () => {
    expect(sql).toContain("'orphan_refund_row'");
    expect(sql).toContain("'cross_order_gateway_refund_existing'");
    expect(sql).toContain("'payment_order_identity_mismatch'");
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sql).not.toMatch(/UPDATE\s+public\.(order_refunds|provider_refund_ledger|orders)\b/i);
  });
  it('uses no floating-point arithmetic', () => {
    expect(sql).not.toMatch(/\b(float|double precision|real)\b/i);
  });
  it('locks trigger functions down', () => {
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.refund_gateway_id_ownership_guard()');
    expect(sql).toContain('SET search_path = public, pg_temp');
  });
});

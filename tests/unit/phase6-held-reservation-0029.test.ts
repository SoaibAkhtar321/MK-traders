import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), 'supabase', 'migrations');
const file = readdirSync(dir).find((f) => f.startsWith('0029_'))!;
const sql = readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n');

describe('migration 0029 (Phase 6: held refund reservation lifecycle) static contract', () => {
  it('immediately follows migration 0028 without renaming historical migrations', () => {
    const names = readdirSync(dir).filter((f) => /^\d{4}_/.test(f)).sort();
    const idx = names.indexOf(file);
    expect(idx).toBeGreaterThan(0);
    expect(names[idx - 1].startsWith('0028_')).toBe(true);
  });

  it('enforces database-backed admin authorization against public.user_roles and auth.users', () => {
    expect(sql).toContain('resolve_authorized_refund_admin_role');
    expect(sql).toContain('FROM public.user_roles ur');
    expect(sql).toContain('JOIN auth.users u ON u.id = ur.user_id');
    expect(sql).toContain("ur.role IN ('super_admin', 'admin')");
    expect(sql).toContain("'UNAUTHORIZED_ACTOR'");
  });

  it('creates an append-only, RLS-protected resolution audit table with schema-level uniqueness', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.refund_reservation_resolution_audit');
    expect(sql).toContain('ALTER TABLE public.refund_reservation_resolution_audit ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('idx_refund_res_audit_one_resolved_per_refund');
    expect(sql).toContain('idx_refund_res_audit_unique_resolved_idem_key');
    expect(sql).toContain('trg_refund_res_audit_append_only');
    expect(sql).toContain('BEFORE UPDATE OR DELETE ON public.refund_reservation_resolution_audit');
    expect(sql).toContain('BEFORE TRUNCATE ON public.refund_reservation_resolution_audit');
    expect(sql).toContain('GRANT SELECT ON TABLE public.refund_reservation_resolution_audit TO service_role');
  });

  it('follows the canonical deadlock-free advisory lock hierarchy', () => {
    const l1 = sql.indexOf("pg_advisory_xact_lock(hashtext('refund_res_idem:'");
    const l2 = sql.indexOf("pg_advisory_xact_lock(hashtext('order_refund:'");
    const l3 = sql.indexOf('FROM public.orders o\n  WHERE o.order_number = v_order_number\n  FOR UPDATE');
    const l4 = sql.indexOf('FROM public.order_refunds r\n  WHERE r.id = p_refund_id\n    AND r.order_number = v_order.order_number\n  FOR UPDATE');
    const l5 = sql.indexOf("hashtext('gateway_refund:'");
    expect(l1).toBeGreaterThan(-1);
    expect(l2).toBeGreaterThan(l1);
    expect(l3).toBeGreaterThan(l2);
    expect(l4).toBeGreaterThan(l3);
    expect(l5).toBeGreaterThan(l4);
  });

  it('supports idempotent identical retries and rejects conflicting retries', () => {
    expect(sql).toContain("'ALREADY_RESOLVED'");
    expect(sql).toContain("'RESOLUTION_CONFLICT'");
    expect(sql).toContain("'IDEMPOTENCY_KEY_CONFLICT'");
  });

  it('validates gateway refund ID ownership across both order_refunds and provider_refund_ledger', () => {
    expect(sql).toContain("'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'");
    expect(sql).toContain("'DUPLICATE_GATEWAY_REFUND_ID'");
    expect(sql).toContain("'GATEWAY_REFUND_FAILED_IN_LEDGER'");
    expect(sql).toContain("'GATEWAY_REFUND_ID_MISMATCH'");
    expect(sql).toContain('FROM public.provider_refund_ledger pl');
    expect(sql).toContain('public.finalize_order_refund_atomic');
  });

  it('locks down privileges to service_role only and uses no floating-point arithmetic', () => {
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.resolve_held_refund_reservation(uuid, text, text, uuid, text, jsonb, text)',
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.resolve_held_refund_reservation(uuid, text, text, uuid, text, jsonb, text)',
    );
    expect(sql).toContain('SET search_path = public, pg_temp');
    expect(sql).not.toMatch(/\b(float|double precision|real)\b/i);
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
  });
});

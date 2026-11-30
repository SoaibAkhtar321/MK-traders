'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Check, Lock, RefreshCw, Shield, ShieldCheck, Trash2, UserPlus, X } from 'lucide-react';
import { isSupabaseClientConfigured } from '../../lib/supabaseClient';
import {
  assignAdminRole,
  fetchAdminAuditLogs,
  fetchAdminRoles,
  revokeAdminRole,
  type AdminRoleAssignmentRecord,
} from '../../services/paymentGateway';
import { AuditLogRecord } from '../../types/store';

interface AdminUsersRolesTabProps {
  adminToken: string;
  actorRole?: 'admin' | 'super_admin';
  onSessionExpired?: () => void;
}

const PERMISSION_MATRIX: {
  capability: string;
  guest: boolean;
  customer: boolean;
  admin: boolean;
  superAdmin: boolean;
}[] = [
  {
    capability: 'Browse catalog, search, cart & Guest Checkout',
    guest: true,
    customer: true,
    admin: true,
    superAdmin: true,
  },
  {
    capability: 'Track guest order via secure order access token',
    guest: true,
    customer: true,
    admin: true,
    superAdmin: true,
  },
  {
    capability: 'Saved profile, addresses & authenticated order history',
    guest: false,
    customer: true,
    admin: true,
    superAdmin: true,
  },
  {
    capability: 'Manage products, drafts, inventory, categories & banners',
    guest: false,
    customer: false,
    admin: true,
    superAdmin: true,
  },
  {
    capability: 'Fulfill orders, update tracking & answer bulk enquiries',
    guest: false,
    customer: false,
    admin: true,
    superAdmin: true,
  },
  {
    capability: 'Configure payment gateway, store settings & read audit logs',
    guest: false,
    customer: false,
    admin: true,
    superAdmin: true,
  },
  {
    capability: 'Assign / revoke Admin & Super Admin roles (public.user_roles)',
    guest: false,
    customer: false,
    admin: false,
    superAdmin: true,
  },
];

export function AdminUsersRolesTab({
  adminToken,
  actorRole = 'super_admin',
  onSessionExpired,
}: AdminUsersRolesTabProps) {
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [roles, setRoles] = useState<AdminRoleAssignmentRecord[]>([]);
  const [canManageRoles, setCanManageRoles] = useState(actorRole === 'super_admin');
  const [loading, setLoading] = useState(true);

  const [targetEmail, setTargetEmail] = useState('');
  const [targetRole, setTargetRole] = useState<'admin' | 'super_admin'>('admin');
  const [roleBusy, setRoleBusy] = useState(false);
  const [roleMessage, setRoleMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null,
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [auditData, rolesRes] = await Promise.all([
        fetchAdminAuditLogs(adminToken),
        fetchAdminRoles(adminToken),
      ]);
      setLogs(auditData);
      if (rolesRes.ok) {
        setRoles(rolesRes.roles);
        setCanManageRoles(rolesRes.canManageRoles);
      } else if (rolesRes.status === 401 && onSessionExpired) {
        onSessionExpired();
      }
    } finally {
      setLoading(false);
    }
  }, [adminToken, onSessionExpired]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleAssignRole = async (e: React.FormEvent) => {
    e.preventDefault();
    setRoleMessage(null);
    const emailClean = targetEmail.trim().toLowerCase();
    if (!emailClean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailClean)) {
      setRoleMessage({ kind: 'error', text: 'Enter a valid registered account email address.' });
      return;
    }

    setRoleBusy(true);
    const res = await assignAdminRole(adminToken, { email: emailClean, role: targetRole });
    setRoleBusy(false);

    if (!res.ok) {
      if (res.status === 401 && onSessionExpired) {
        onSessionExpired();
        return;
      }
      setRoleMessage({ kind: 'error', text: res.error });
      return;
    }

    setTargetEmail('');
    setRoleMessage({
      kind: 'success',
      text: `Assigned ${targetRole} role to ${emailClean}. Action recorded in audit log.`,
    });
    await loadData();
  };

  const handleRevokeRole = async (userId: string, role: 'admin' | 'super_admin') => {
    setRoleMessage(null);
    setRoleBusy(true);
    const res = await revokeAdminRole(adminToken, userId, role);
    setRoleBusy(false);

    if (!res.ok) {
      if (res.status === 401 && onSessionExpired) {
        onSessionExpired();
        return;
      }
      setRoleMessage({ kind: 'error', text: res.error });
      return;
    }

    setRoleMessage({ kind: 'success', text: `Revoked ${role} privilege cleanly.` });
    await loadData();
  };

  return (
    <div className="space-y-6">
      {/* Supabase Auth & RBAC Status Notice */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#173F32]" />
            <div>
              <h2 className="text-base font-bold text-[#141914]">
                Authentication &amp; Role-Based Access Control (RBAC)
              </h2>
              <p className="text-xs text-[#2E352D]">
                Guest Checkout stays enabled. Customer, Admin, and Super Admin permissions are enforced server-side in Cloudflare Worker routes and PostgreSQL Row Level Security.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-1 rounded-lg bg-[#102B24] text-[#F0D89B] text-xs font-bold uppercase tracking-wider">
              Session Role: {actorRole === 'super_admin' ? 'Super Admin' : 'Admin'}
            </span>
            <span
              className={`px-3 py-1 rounded-lg text-xs font-bold ${
                isSupabaseClientConfigured
                  ? 'bg-[#EDF3EF] text-[#173F32]'
                  : 'bg-[#FAF2E1] text-[#6E4F1E] border border-[#DFC793]'
              }`}
            >
              {isSupabaseClientConfigured
                ? 'Supabase Auth Connected'
                : 'Supabase Credentials Pending'}
            </span>
          </div>
        </div>

        <div className="p-3.5 rounded-lg bg-[#FAF8F4] border border-[#E2DACB] text-xs text-[#2E352D] leading-relaxed space-y-1.5">
          <p className="font-bold text-[#141914]">
            Initial First-Administrator Bootstrap Process (Trusted SQL Only)
          </p>
          <p>
            Public registration always assigns the <code className="px-1 py-0.5 bg-white border border-[#DFD7C8] rounded text-[#141914]">customer</code> role and never grants admin access. To promote the first store owner after applying migrations <code className="px-1 py-0.5 bg-white border border-[#DFD7C8] rounded text-[#141914]">0001</code>–<code className="px-1 py-0.5 bg-white border border-[#DFD7C8] rounded text-[#141914]">0005</code>, register the owner&apos;s email via <code className="px-1 py-0.5 bg-white border border-[#DFD7C8] rounded text-[#141914]">/signup</code> and run the privileged helper inside Supabase SQL Editor:
          </p>
          <pre className="p-2.5 rounded bg-[#102B24] text-[#F0D89B] font-mono text-[11px] overflow-x-auto">
            select public.bootstrap_first_super_admin(&apos;owner@yourdomain.com&apos;);
          </pre>
        </div>
      </div>

      {/* Role Governance Panel (Super Admin Only Mutations) */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
        <div className="px-5 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-[#173F32]" />
            <div>
              <h3 className="text-sm font-bold text-[#141914]">
                Role Governance &amp; Elevated Assignments ({roles.length})
              </h3>
              <p className="text-[11.5px] text-[#2E352D]">
                Only Super Admins can assign or revoke elevated roles. Database triggers prevent removing the last Super Admin.
              </p>
            </div>
          </div>
          {!canManageRoles && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#FAF2E1] border border-[#DFC793] text-[11px] font-bold text-[#6E4F1E]">
              <Lock className="w-3 h-3" />
              <span>Read-Only (Super Admin required to modify roles)</span>
            </span>
          )}
        </div>

        <div className="p-5 space-y-4">
          {roleMessage && (
            <div
              role="status"
              className={`p-3 rounded-lg border text-xs font-semibold ${
                roleMessage.kind === 'success'
                  ? 'bg-[#EDF3EF] border-[#B6D3C1] text-[#173F32]'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              {roleMessage.text}
            </div>
          )}

          {canManageRoles && (
            <form onSubmit={handleAssignRole} className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-6">
                <label htmlFor="role-target-email" className="block text-xs font-bold text-[#141914] mb-1">
                  Registered User Email
                </label>
                <input
                  id="role-target-email"
                  type="email"
                  value={targetEmail}
                  onChange={(e) => setTargetEmail(e.target.value)}
                  placeholder="staff@mktraders.in"
                  className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-xs text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                />
              </div>
              <div className="sm:col-span-3">
                <label htmlFor="role-target-level" className="block text-xs font-bold text-[#141914] mb-1">
                  Role Level
                </label>
                <select
                  id="role-target-level"
                  value={targetRole}
                  onChange={(e) => setTargetRole(e.target.value as 'admin' | 'super_admin')}
                  className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#CFC6B4] text-xs font-semibold text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                >
                  <option value="admin">Admin (Operations)</option>
                  <option value="super_admin">Super Admin (Full Governance)</option>
                </select>
              </div>
              <div className="sm:col-span-3 flex items-end">
                <button
                  type="submit"
                  disabled={roleBusy}
                  className="w-full h-10 px-4 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                >
                  {roleBusy ? 'Saving...' : 'Assign Role'}
                </button>
              </div>
            </form>
          )}

          {roles.length === 0 ? (
            <p className="text-xs text-[#2E352D] py-3">
              No elevated role rows returned yet. Once Supabase is connected and roles are assigned via SQL bootstrap or the form above, they will appear here.
            </p>
          ) : (
            <div className="divide-y divide-[#EFEAE0] border border-[#EFEAE0] rounded-lg overflow-hidden">
              {roles.map((r) => (
                <div
                  key={`${r.userId}-${r.role}`}
                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs bg-white"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-[#141914] truncate">
                      {r.email || r.fullName || r.userId}
                    </p>
                    <p className="text-[11px] text-[#454D43] font-mono truncate">
                      ID: {r.userId}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded bg-[#EDF3EF] text-[#173F32] font-bold uppercase text-[10.5px]">
                      {r.role}
                    </span>
                    {canManageRoles && (r.role === 'admin' || r.role === 'super_admin') && (
                      <button
                        type="button"
                        disabled={roleBusy}
                        onClick={() => handleRevokeRole(r.userId, r.role as 'admin' | 'super_admin')}
                        className="h-7 px-2.5 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-red-800 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Revoke</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Role & Permission Matrix */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
        <div className="px-5 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex items-center gap-2">
          <Shield className="w-4 h-4 text-[#173F32]" />
          <h3 className="text-sm font-bold text-[#141914]">Role &amp; Permission Matrix</h3>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs min-w-[640px]">
            <thead className="bg-white border-b border-[#EFEAE0] text-[#141914]">
              <tr>
                <th className="py-3 px-4 font-bold">Capability</th>
                <th className="py-3 px-3 font-bold text-center">Guest</th>
                <th className="py-3 px-3 font-bold text-center">Customer</th>
                <th className="py-3 px-3 font-bold text-center">Admin</th>
                <th className="py-3 px-3 font-bold text-center">Super Admin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFEAE0]">
              {PERMISSION_MATRIX.map((row) => (
                <tr key={row.capability} className="hover:bg-[#FAF8F4]/60">
                  <td className="py-3 px-4 font-medium text-[#141914]">{row.capability}</td>
                  {[row.guest, row.customer, row.admin, row.superAdmin].map((allowed, i) => (
                    <td key={i} className="py-3 px-3 text-center">
                      {allowed ? (
                        <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-[#EDF3EF] text-[#173F32]">
                          <Check className="w-3.5 h-3.5" />
                        </span>
                      ) : (
                        <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-[#F5F2EB] text-[#6B726A]">
                          <X className="w-3.5 h-3.5" />
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Live Worker Audit Log Viewer */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
        <div className="px-5 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#141914]">
              Admin &amp; Security Audit Log ({logs.length})
            </h3>
            <p className="text-[11.5px] text-[#2E352D]">
              Append-only sanitized audit records for products, prices, inventory, orders, enquiries, roles, and settings (secrets &amp; tokens are automatically redacted).
            </p>
          </div>
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="h-8 px-3 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {logs.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#2E352D]">
            {loading
              ? 'Loading server audit events...'
              : 'No admin audit events recorded yet in this Worker session. Updating products, prices, inventory, orders, enquiries, or roles will log entries here.'}
          </div>
        ) : (
          <div className="divide-y divide-[#EFEAE0]">
            {logs.slice(0, 50).map((log) => (
              <div
                key={log.id}
                className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-[#EDF3EF] text-[#173F32] font-bold font-mono text-[10.5px]">
                      {log.action}
                    </span>
                    <span className="font-semibold text-[#141914]">
                      {log.entityType}: {log.entityId}
                    </span>
                    <span className="text-[11px] text-[#454D43]">by {log.actorRole}</span>
                  </div>
                  {Object.keys(log.changes || {}).length > 0 && (
                    <p className="text-[11px] font-mono text-[#2E352D] truncate max-w-2xl">
                      {JSON.stringify(log.changes)}
                    </p>
                  )}
                </div>
                <span className="text-[11px] text-[#454D43] tabular-nums shrink-0">
                  {new Date(log.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

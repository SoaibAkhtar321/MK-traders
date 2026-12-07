'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw, Search, Users } from 'lucide-react';
import { useStore } from '../../context/StoreContext';
import {
  downloadAdminCsvExport,
  fetchAdminCustomersPaginated,
} from '../../services/paymentGateway';
import { PaginationMeta } from '../../types/store';

interface AdminCustomersTabProps {
  adminToken?: string;
}

interface DerivedCustomerRow {
  key: string;
  fullName: string;
  email: string;
  phone: string;
  companyName?: string;
  location: string;
  accountKind: 'Registered' | 'Guest';
  orderCount: number;
  totalSpentINR: number;
  enquiryCount: number;
  lastActivityAt: string;
}

export function AdminCustomersTab({ adminToken }: AdminCustomersTabProps) {
  const { orderHistory, enquiries, formatPrice, showToast } = useStore();
  const [query, setQuery] = useState('');
  const [accountFilter, setAccountFilter] = useState<'all' | 'registered' | 'guest'>('all');
  const [exporting, setExporting] = useState(false);

  // Server-paginated customers state
  const [serverRows, setServerRows] = useState<DerivedCustomerRow[] | null>(null);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 25,
    total: 0,
    totalPages: 1,
  });
  const [loading, setLoading] = useState(false);

  const loadServerCustomers = useCallback(
    async (page = 1) => {
      if (!adminToken) return;
      setLoading(true);
      const res = await fetchAdminCustomersPaginated(adminToken, {
        page,
        limit: 25,
        q: query.trim() || undefined,
        accountType: accountFilter !== 'all' ? accountFilter : undefined,
      });
      setLoading(false);
      if (!res || res.customers.length === 0) {
        setServerRows(null);
        return;
      }

      const mapped: DerivedCustomerRow[] = res.customers.map((row, idx) => {
        const email = String(row.email || '');
        const phone = String(row.phone || '');
        const city = String(row.city || '');
        const country = String(row.countryName || row.country || 'India');
        const accountType = String(row.accountType || row.account_type || '');
        const isRegistered =
          Boolean(row.userId || row.user_id) ||
          accountType.toLowerCase() === 'registered' ||
          accountType.toLowerCase() === 'business' ||
          accountType.toLowerCase() === 'retail';

        return {
          key: String(row.id || email || phone || idx),
          fullName: String(row.fullName || row.full_name || row.name || 'Customer'),
          email: email || '—',
          phone: phone || '—',
          companyName: row.companyName || row.company_name ? String(row.companyName || row.company_name) : undefined,
          location: city ? `${city}, ${country}` : country,
          accountKind: isRegistered ? 'Registered' : 'Guest',
          orderCount: Number(row.orderCount ?? row.orders_count ?? 0),
          totalSpentINR: Number(row.totalSpentINR ?? row.total_spent_inr ?? 0),
          enquiryCount: Number(row.enquiryCount ?? row.enquiries_count ?? 0),
          lastActivityAt: String(
            row.lastActivityAt || row.updated_at || row.created_at || new Date().toISOString(),
          ),
        };
      });

      setServerRows(mapped);
      setPagination(res.pagination);
    },
    [adminToken, query, accountFilter],
  );

  useEffect(() => {
    if (!adminToken) return;
    const timer = setTimeout(() => {
      void loadServerCustomers(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [adminToken, query, accountFilter, loadServerCustomers]);

  const derivedCustomers = useMemo(() => {
    const map = new Map<string, DerivedCustomerRow>();

    for (const order of orderHistory) {
      const emailKey = (order.customer.email || order.customer.phone || order.orderNumber)
        .trim()
        .toLowerCase();
      const existing = map.get(emailKey);
      const isRegistered = order.isGuestOrder === false || Boolean(order.userId);
      const orderAmount = order.fulfillmentStatus === 'cancelled' ? 0 : order.totalINR || 0;

      if (!existing) {
        map.set(emailKey, {
          key: emailKey,
          fullName: order.customer.fullName,
          email: order.customer.email,
          phone: order.customer.phone,
          companyName: order.customer.companyName || undefined,
          location: `${order.customer.city}, ${order.customer.countryName}`,
          accountKind: isRegistered ? 'Registered' : 'Guest',
          orderCount: 1,
          totalSpentINR: orderAmount,
          enquiryCount: 0,
          lastActivityAt: order.createdAt,
        });
      } else {
        existing.orderCount += 1;
        existing.totalSpentINR += orderAmount;
        if (isRegistered) existing.accountKind = 'Registered';
        if (order.createdAt > existing.lastActivityAt) {
          existing.lastActivityAt = order.createdAt;
        }
      }
    }

    for (const enq of enquiries) {
      const emailKey = (enq.payload.email || enq.payload.phone || enq.referenceId)
        .trim()
        .toLowerCase();
      const existing = map.get(emailKey);
      if (!existing) {
        map.set(emailKey, {
          key: emailKey,
          fullName: enq.payload.name,
          email: enq.payload.email,
          phone: enq.payload.phone,
          companyName: enq.payload.company || undefined,
          location: enq.payload.country || 'India',
          accountKind: 'Guest',
          orderCount: 0,
          totalSpentINR: 0,
          enquiryCount: 1,
          lastActivityAt: enq.submittedAt,
        });
      } else {
        existing.enquiryCount += 1;
        if (enq.submittedAt > existing.lastActivityAt) {
          existing.lastActivityAt = enq.submittedAt;
        }
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      b.lastActivityAt.localeCompare(a.lastActivityAt),
    );
  }, [orderHistory, enquiries]);

  const filteredDerived = useMemo(() => {
    const q = query.trim().toLowerCase();
    return derivedCustomers.filter((c) => {
      if (accountFilter === 'registered' && c.accountKind !== 'Registered') return false;
      if (accountFilter === 'guest' && c.accountKind !== 'Guest') return false;
      if (!q) return true;
      return (
        c.fullName.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        (c.companyName || '').toLowerCase().includes(q) ||
        c.location.toLowerCase().includes(q)
      );
    });
  }, [derivedCustomers, query, accountFilter]);

  const displayedRows = serverRows ?? filteredDerived;
  const totalCount = serverRows ? pagination.total : derivedCustomers.length;

  const handleExportCsv = async () => {
    if (!adminToken) return;
    setExporting(true);
    const res = await downloadAdminCsvExport(adminToken, 'customers');
    setExporting(false);
    if (res.ok) {
      showToast(`Downloaded ${res.filename}.`);
    } else {
      showToast(res.error);
    }
  };

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[#141914]">
              Customers &amp; Trade Buyers ({totalCount})
            </h2>
            <p className="text-xs text-[#2E352D] mt-0.5">
              Registered buyers, guest checkouts, and wholesale enquiry contacts.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {adminToken && (
              <>
                <button
                  type="button"
                  onClick={() => loadServerCustomers(pagination.page)}
                  disabled={loading}
                  className="h-9 px-3 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  <span>Sync</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={exporting}
                  className="h-9 px-3.5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Download className="w-3.5 h-3.5 text-[#F0D89B]" />
                  <span>{exporting ? 'Exporting...' : 'Export Customers CSV'}</span>
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[240px] flex-1 max-w-md">
            <Search className="w-4 h-4 text-[#2E352D] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, email, phone, company, city..."
              className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'registered', label: 'Registered' },
                { id: 'guest', label: 'Guest' },
              ] as const
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => setAccountFilter(btn.id)}
                className={`h-8 px-3 rounded-lg text-xs font-bold cursor-pointer ${
                  accountFilter === btn.id
                    ? 'bg-[#173F32] text-white'
                    : 'bg-[#F8F6F1] border border-[#DDD4C4] text-[#141914] hover:border-[#173F32]'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {displayedRows.length === 0 ? (
        <div className="bg-white rounded-xl border border-[#DFD7C8] p-10 text-center space-y-2">
          <Users className="w-10 h-10 text-[#173F32] mx-auto" strokeWidth={1.5} />
          <h3 className="text-base font-bold text-[#141914]">
            {totalCount === 0 ? 'No Customer Records Yet' : 'No Matching Customers'}
          </h3>
          <p className="text-xs text-[#2E352D] max-w-md mx-auto">
            Customer profiles populate automatically when shoppers place guest or registered orders or submit wholesale bulk enquiries.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs min-w-[760px]">
              <thead className="bg-[#FAF8F4] border-b border-[#DFD7C8] text-[#141914]">
                <tr>
                  <th className="py-3 px-4 font-bold">Buyer / Company</th>
                  <th className="py-3 px-3 font-bold">Contact</th>
                  <th className="py-3 px-3 font-bold">Location</th>
                  <th className="py-3 px-3 font-bold">Type</th>
                  <th className="py-3 px-3 font-bold text-center">Orders</th>
                  <th className="py-3 px-3 font-bold text-center">Enquiries</th>
                  <th className="py-3 px-4 font-bold text-right">Total Spend</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFEAE0]">
                {displayedRows.map((c) => (
                  <tr key={c.key} className="hover:bg-[#FAF8F4]/60">
                    <td className="py-3 px-4">
                      <p className="font-bold text-[#141914]">{c.fullName}</p>
                      {c.companyName && (
                        <p className="text-[11px] text-[#2E352D]">{c.companyName}</p>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <p>
                        <a
                          href={`mailto:${c.email}`}
                          className="text-[#173F32] hover:underline break-all"
                        >
                          {c.email}
                        </a>
                      </p>
                      {c.phone && c.phone !== '—' ? (
                        <p className="text-[11px] tabular-nums">
                          <a
                            href={`tel:${c.phone.replace(/[^+\d]/g, '')}`}
                            className="text-[#2E352D] hover:text-[#173F32] hover:underline"
                          >
                            {c.phone}
                          </a>
                        </p>
                      ) : (
                        <p className="text-[11px] text-[#2E352D] tabular-nums">{c.phone}</p>
                      )}
                    </td>
                    <td className="py-3 px-3 text-[#2E352D]">{c.location}</td>
                    <td className="py-3 px-3">
                      <span
                        className={`px-2 py-0.5 rounded text-[10.5px] font-bold ${
                          c.accountKind === 'Registered'
                            ? 'bg-[#EDF3EF] text-[#173F32]'
                            : 'bg-[#F3EFE6] text-[#2E352D]'
                        }`}
                      >
                        {c.accountKind}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-center font-bold tabular-nums text-[#141914]">
                      {c.orderCount}
                    </td>
                    <td className="py-3 px-3 text-center font-semibold tabular-nums text-[#2E352D]">
                      {c.enquiryCount}
                    </td>
                    <td className="py-3 px-4 text-right font-bold tabular-nums text-[#173F32]">
                      {formatPrice(c.totalSpentINR)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {serverRows && pagination.totalPages > 1 && (
            <div className="px-4 py-3 bg-[#FAF8F4] border-t border-[#DFD7C8] flex items-center justify-between text-xs">
              <span className="text-[#2E352D] tabular-nums">
                Page {pagination.page} of {pagination.totalPages} ({pagination.total} customers)
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={pagination.page <= 1 || loading}
                  onClick={() => loadServerCustomers(pagination.page - 1)}
                  className="h-8 px-3 rounded-lg border border-[#CFC6B4] bg-white font-bold text-[#141914] disabled:opacity-40 cursor-pointer"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.totalPages || loading}
                  onClick={() => loadServerCustomers(pagination.page + 1)}
                  className="h-8 px-3 rounded-lg border border-[#CFC6B4] bg-white font-bold text-[#141914] disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

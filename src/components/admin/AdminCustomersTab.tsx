'use client';

import { useMemo, useState } from 'react';
import { Search, Users } from 'lucide-react';
import { useStore } from '../../context/StoreContext';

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

export function AdminCustomersTab() {
  const { orderHistory, enquiries, formatPrice } = useStore();
  const [query, setQuery] = useState('');

  const customers = useMemo(() => {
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.fullName.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        (c.companyName || '').toLowerCase().includes(q) ||
        c.location.toLowerCase().includes(q),
    );
  }, [customers, query]);

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[#141914]">
            Customers &amp; Trade Buyers ({customers.length})
          </h2>
          <p className="text-xs text-[#2E352D] mt-0.5">
            Automatically compiled from verified retail orders, guest checkouts, and wholesale enquiries.
          </p>
        </div>

        <div className="relative min-w-[240px] flex-1 sm:flex-initial sm:w-72">
          <Search className="w-4 h-4 text-[#2E352D] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, email, phone, city..."
            className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white rounded-xl border border-[#DFD7C8] p-10 text-center space-y-2">
          <Users className="w-10 h-10 text-[#173F32] mx-auto" strokeWidth={1.5} />
          <h3 className="text-base font-bold text-[#141914]">
            {customers.length === 0 ? 'No Customer Records Yet' : 'No Matching Customers'}
          </h3>
          <p className="text-xs text-[#2E352D] max-w-md mx-auto">
            Customer profiles populate automatically when shoppers place guest or registered orders or submit wholesale bulk enquiries.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-x-auto">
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
              {filtered.map((c) => (
                <tr key={c.key} className="hover:bg-[#FAF8F4]/60">
                  <td className="py-3 px-4">
                    <p className="font-bold text-[#141914]">{c.fullName}</p>
                    {c.companyName && (
                      <p className="text-[11px] text-[#2E352D]">{c.companyName}</p>
                    )}
                  </td>
                  <td className="py-3 px-3">
                    <p className="text-[#141914]">{c.email}</p>
                    <p className="text-[11px] text-[#2E352D] tabular-nums">{c.phone}</p>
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
      )}
    </div>
  );
}

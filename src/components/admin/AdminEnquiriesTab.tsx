'use client';

import { useMemo, useState } from 'react';
import { MessageCircle, Phone, RefreshCw, Save, Inbox } from 'lucide-react';
import { buildTelHref, buildWhatsAppEnquiryUrl } from '../../config/business';
import { useStore } from '../../context/StoreContext';
import { patchAdminEnquiry } from '../../services/paymentGateway';
import { EnquiryStatus, TradeEnquiryRecord } from '../../types/store';

interface AdminEnquiriesTabProps {
  adminToken: string;
  onRefresh: () => Promise<void>;
  refreshing: boolean;
}

const ENQUIRY_STATUSES: { value: EnquiryStatus; label: string }[] = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'quoted', label: 'Quoted' },
  { value: 'closed', label: 'Closed' },
];

export function AdminEnquiriesTab({
  adminToken,
  onRefresh,
  refreshing,
}: AdminEnquiriesTabProps) {
  const { enquiries, updateEnquiryStatus, showToast } = useStore();
  const [statusFilter, setStatusFilter] = useState<'all' | EnquiryStatus>('all');
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({});
  const [statusDraft, setStatusDraft] = useState<Record<string, EnquiryStatus>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    return enquiries.filter((e) => {
      if (statusFilter !== 'all' && (e.status || 'new') !== statusFilter) return false;
      return true;
    });
  }, [enquiries, statusFilter]);

  const handleSaveEnquiry = async (record: TradeEnquiryRecord) => {
    const nextStatus = statusDraft[record.referenceId] || record.status || 'new';
    const nextNotes =
      notesDraft[record.referenceId] !== undefined
        ? notesDraft[record.referenceId]
        : record.adminNotes || '';

    setSavingId(record.referenceId);
    await patchAdminEnquiry(adminToken, record.referenceId, {
      status: nextStatus,
      adminNotes: nextNotes,
    });
    updateEnquiryStatus(record.referenceId, { status: nextStatus, adminNotes: nextNotes });
    setSavingId(null);
    showToast(`Enquiry ${record.referenceId} updated to "${nextStatus}".`);
  };

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'new', 'contacted', 'quoted', 'closed'] as const).map((st) => {
            const active = statusFilter === st;
            const count =
              st === 'all'
                ? enquiries.length
                : enquiries.filter((e) => (e.status || 'new') === st).length;
            return (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`h-8 px-3 rounded-lg text-xs font-bold capitalize cursor-pointer ${
                  active
                    ? 'bg-[#173F32] text-white'
                    : 'bg-[#F8F6F1] border border-[#DDD4C4] text-[#141914] hover:border-[#173F32]'
                }`}
              >
                {st} ({count})
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="h-9 px-3.5 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Syncing...' : 'Refresh Enquiries'}</span>
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white rounded-xl border border-[#DFD7C8] p-10 text-center space-y-2">
          <Inbox className="w-10 h-10 text-[#173F32] mx-auto" strokeWidth={1.5} />
          <h3 className="text-base font-bold text-[#141914]">No Bulk or Trade Enquiries Yet</h3>
          <p className="text-xs text-[#2E352D] max-w-md mx-auto">
            Wholesale, retail bulk, and international export quotes submitted from the Contact page or Quick Quote modal will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((rec) => {
            const currentStatus = statusDraft[rec.referenceId] || rec.status || 'new';
            const currentNotes =
              notesDraft[rec.referenceId] !== undefined
                ? notesDraft[rec.referenceId]
                : rec.adminNotes || '';
            const whatsappHref = buildWhatsAppEnquiryUrl(
              rec.payload.phone,
              rec.payload.categoryInterest || 'your MK Traders enquiry',
            );

            return (
              <div
                key={rec.referenceId}
                className="bg-white rounded-xl border border-[#DFD7C8] p-4 sm:p-5 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#EFEAE0]">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-[#173F32] tabular-nums">
                        {rec.referenceId}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-[#EFE8D8] text-[#141914] text-[11px] font-bold uppercase">
                        {rec.type}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-[#173F32] text-white text-[11px] font-bold capitalize">
                        {rec.status || 'new'}
                      </span>
                    </div>
                    <p className="text-sm font-bold text-[#141914]">
                      {rec.payload.name}
                      {rec.payload.company ? ` · ${rec.payload.company}` : ''}
                    </p>
                    <p className="text-xs text-[#2E352D] break-words">
                      <a
                        href={`mailto:${rec.payload.email}`}
                        className="text-[#173F32] font-medium hover:underline break-all"
                      >
                        {rec.payload.email}
                      </a>{' '}
                      ·{' '}
                      <a
                        href={buildTelHref(rec.payload.phone)}
                        className="text-[#173F32] font-medium hover:underline tabular-nums"
                      >
                        {rec.payload.phone}
                      </a>
                      {rec.payload.country ? ` · ${rec.payload.country}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={whatsappHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-8 px-3 rounded-lg bg-[#1F7A4D] hover:bg-[#17613D] text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      <span>WhatsApp</span>
                    </a>
                    <a
                      href={buildTelHref(rec.payload.phone)}
                      className="h-8 px-3 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span>Call</span>
                    </a>
                  </div>
                </div>

                <div className="bg-[#FAF8F4] border border-[#EAE2D3] rounded-lg p-3.5 space-y-1.5 text-xs">
                  {(rec.payload.categoryInterest ||
                    rec.payload.estimatedQuantity ||
                    rec.payload.destinationPort) && (
                    <p className="text-[#141914] font-semibold">
                      {[
                        rec.payload.categoryInterest && `Category: ${rec.payload.categoryInterest}`,
                        rec.payload.estimatedQuantity && `Qty: ${rec.payload.estimatedQuantity}`,
                        rec.payload.destinationPort && `Port: ${rec.payload.destinationPort}`,
                        rec.payload.incoterms && `Terms: ${rec.payload.incoterms}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                  <p className="text-[#141914] leading-relaxed">{rec.payload.message}</p>
                  <p className="text-[11px] text-[#2E352D] tabular-nums">
                    Submitted: {new Date(rec.submittedAt).toLocaleString()}
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div className="md:col-span-3">
                    <label className="block text-xs font-bold text-[#141914] mb-1">
                      Lead Status
                    </label>
                    <select
                      value={currentStatus}
                      onChange={(e) =>
                        setStatusDraft((prev) => ({
                          ...prev,
                          [rec.referenceId]: e.target.value as EnquiryStatus,
                        }))
                      }
                      className="w-full h-9 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs font-semibold text-[#141914] cursor-pointer"
                    >
                      {ENQUIRY_STATUSES.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="md:col-span-7">
                    <label className="block text-xs font-bold text-[#141914] mb-1">
                      Admin Follow-up Notes
                    </label>
                    <input
                      type="text"
                      value={currentNotes}
                      onChange={(e) =>
                        setNotesDraft((prev) => ({
                          ...prev,
                          [rec.referenceId]: e.target.value,
                        }))
                      }
                      placeholder="Quoted price, callback schedule, or proforma reference..."
                      className="w-full h-9 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914] placeholder:text-[#454D43]"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <button
                      type="button"
                      disabled={savingId === rec.referenceId}
                      onClick={() => handleSaveEnquiry(rec)}
                      className="w-full h-9 px-3 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Save className="w-3.5 h-3.5 text-[#F0D89B]" />
                      <span>{savingId === rec.referenceId ? 'Saving...' : 'Save'}</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

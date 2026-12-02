'use client';

import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, ShieldCheck, Star, XCircle } from 'lucide-react';
import { useStore } from '../../context/StoreContext';
import { fetchAdminReviews, moderateAdminReview } from '../../services/paymentGateway';
import { PaginationMeta, ProductReviewRecord } from '../../types/store';

interface AdminReviewsTabProps {
  adminToken: string;
}

export function AdminReviewsTab({ adminToken }: AdminReviewsTabProps) {
  const { allProducts, showToast } = useStore();
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>(
    'pending',
  );
  const [reviews, setReviews] = useState<ProductReviewRecord[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 25,
    total: 0,
    totalPages: 1,
  });
  const [loading, setLoading] = useState(true);
  const [moderatingId, setModeratingId] = useState<string | null>(null);

  const loadReviews = useCallback(
    async (page = 1) => {
      setLoading(true);
      const res = await fetchAdminReviews(adminToken, {
        page,
        limit: 25,
        status: statusFilter === 'all' ? undefined : statusFilter,
      });
      setLoading(false);
      if (res) {
        setReviews(res.reviews);
        setPagination(res.pagination);
      }
    },
    [adminToken, statusFilter],
  );

  useEffect(() => {
    void loadReviews(1);
  }, [loadReviews]);

  const handleModerate = async (reviewId: string, status: 'approved' | 'rejected') => {
    setModeratingId(reviewId);
    const res = await moderateAdminReview(adminToken, reviewId, { status });
    setModeratingId(null);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    showToast(`Review ${status}.`);
    void loadReviews(pagination.page);
  };

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[#141914]">
            Verified Buyer Reviews Moderation ({pagination.total})
          </h2>
          <p className="text-xs text-[#2E352D] mt-0.5">
            Only customers with verified paid or delivered orders can submit reviews. Approve genuine reviews to publish them on product pages.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadReviews(pagination.page)}
          disabled={loading}
          className="h-9 px-3.5 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {(['pending', 'approved', 'rejected', 'all'] as const).map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={`h-8 px-3 rounded-lg text-xs font-bold capitalize cursor-pointer ${
              statusFilter === st
                ? 'bg-[#173F32] text-white'
                : 'bg-white border border-[#DDD4C4] text-[#141914] hover:border-[#173F32]'
            }`}
          >
            {st}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="bg-white rounded-xl border border-[#DFD7C8] p-8 text-center text-xs text-[#2E352D]">
          Loading reviews...
        </div>
      ) : reviews.length === 0 ? (
        <div className="bg-white rounded-xl border border-[#DFD7C8] p-10 text-center space-y-2">
          <Star className="w-9 h-9 text-[#173F32] mx-auto" strokeWidth={1.5} />
          <p className="text-sm font-bold text-[#141914]">
            No {statusFilter === 'all' ? '' : `${statusFilter} `}reviews found
          </p>
          <p className="text-xs text-[#2E352D] max-w-md mx-auto">
            Verified customer reviews submitted after completed orders will appear here for moderation before publishing.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {reviews.map((rev) => {
            const product = allProducts.find((p) => p.id === rev.productId);
            return (
              <div
                key={rev.id}
                className="bg-white rounded-xl border border-[#DFD7C8] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-bold text-[#141914]">{rev.reviewerName}</span>
                    {rev.verifiedPurchase && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EDF3EF] text-[#173F32] text-[10.5px] font-bold">
                        <ShieldCheck className="w-3 h-3" />
                        Verified Purchase
                      </span>
                    )}
                    <span className="inline-flex items-center gap-0.5 font-bold text-[#8A5A12]">
                      {Array.from({ length: 5 }).map((_, i) => (
                        <Star
                          key={i}
                          className="w-3.5 h-3.5"
                          fill={i < rev.rating ? 'currentColor' : 'none'}
                        />
                      ))}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10.5px] font-bold uppercase ${
                        rev.status === 'approved'
                          ? 'bg-[#173F32] text-white'
                          : rev.status === 'rejected'
                          ? 'bg-red-100 text-red-900'
                          : 'bg-[#FAF2E1] text-[#6E4F1E]'
                      }`}
                    >
                      {rev.status}
                    </span>
                  </div>

                  <p className="text-xs font-semibold text-[#173F32]">
                    Product: {product?.name || rev.productId}
                    {rev.orderNumber ? ` · Order #${rev.orderNumber}` : ''}
                  </p>

                  {rev.title && <p className="text-sm font-bold text-[#141914]">{rev.title}</p>}
                  <p className="text-xs text-[#2E352D] leading-relaxed">{rev.body}</p>
                  <p className="text-[11px] text-[#454D43] tabular-nums">
                    Submitted {new Date(rev.createdAt).toLocaleString()}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {rev.status !== 'approved' && (
                    <button
                      type="button"
                      disabled={moderatingId === rev.id}
                      onClick={() => handleModerate(rev.id, 'approved')}
                      className="h-9 px-3 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#F0D89B]" />
                      <span>Approve</span>
                    </button>
                  )}
                  {rev.status !== 'rejected' && (
                    <button
                      type="button"
                      disabled={moderatingId === rev.id}
                      onClick={() => handleModerate(rev.id, 'rejected')}
                      className="h-9 px-3 rounded-lg border border-red-300 bg-white hover:bg-red-50 text-red-800 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Reject</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          {pagination.totalPages > 1 && (
            <div className="flex items-center justify-between bg-white rounded-xl border border-[#DFD7C8] px-4 py-3 text-xs">
              <span className="text-[#2E352D] tabular-nums">
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={pagination.page <= 1}
                  onClick={() => loadReviews(pagination.page - 1)}
                  className="h-8 px-3 rounded-lg border border-[#CFC6B4] bg-white font-bold disabled:opacity-40 cursor-pointer"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => loadReviews(pagination.page + 1)}
                  className="h-8 px-3 rounded-lg border border-[#CFC6B4] bg-white font-bold disabled:opacity-40 cursor-pointer"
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

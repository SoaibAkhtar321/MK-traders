'use client';

import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ResilientImage } from '../ResilientImage';
import { useStore } from '../../context/StoreContext';
import { ASSETS } from '../../data/categories';
import { uploadImageToR2 } from '../../services/paymentGateway';
import { PromoBanner } from '../../types/store';

interface AdminBannersTabProps {
  adminToken: string;
}

const BLANK_BANNER: Omit<PromoBanner, 'id' | 'sortOrder'> = {
  title: '',
  subtitle: '',
  ctaText: 'Shop Now',
  ctaLink: '/shop',
  imageSrc: ASSETS.bannerEssentialsWide,
  imageAlt: 'MK Traders promotional banner',
  isActive: true,
};

export function AdminBannersTab({ adminToken }: AdminBannersTabProps) {
  const {
    promoBanners,
    addPromoBanner,
    updatePromoBanner,
    deletePromoBanner,
    reorderPromoBanner,
    resetBannersToDefaults,
    showToast,
  } = useStore();

  const [mode, setMode] = useState<'none' | 'create' | 'edit'>('none');
  const [editingBanner, setEditingBanner] = useState<PromoBanner | null>(null);
  const [form, setForm] = useState<Omit<PromoBanner, 'id' | 'sortOrder'>>(BLANK_BANNER);
  const [uploading, setUploading] = useState(false);

  const sorted = [...promoBanners].sort((a, b) => a.sortOrder - b.sortOrder);

  const openCreate = () => {
    setMode('create');
    setEditingBanner(null);
    setForm(BLANK_BANNER);
  };

  const openEdit = (banner: PromoBanner) => {
    setMode('edit');
    setEditingBanner(banner);
    setForm({
      title: banner.title,
      subtitle: banner.subtitle,
      ctaText: banner.ctaText,
      ctaLink: banner.ctaLink,
      imageSrc: banner.imageSrc,
      imageAlt: banner.imageAlt,
      isActive: banner.isActive,
    });
  };

  const handleUploadBannerImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const r2Res = await uploadImageToR2(adminToken, file, {
        folder: 'banners',
        slug: form.title || 'promo-banner',
      });
      if (r2Res?.url) {
        setForm((prev) => ({ ...prev, imageSrc: r2Res.url }));
        showToast('Banner image uploaded to Cloudflare R2.');
      } else {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            setForm((prev) => ({ ...prev, imageSrc: reader.result as string }));
            showToast('Banner preview image attached locally.');
          }
        };
        reader.readAsDataURL(file);
      }
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) {
      showToast('Please enter a banner title.');
      return;
    }
    if (mode === 'create') {
      addPromoBanner({
        ...form,
        title: form.title.trim(),
        subtitle: form.subtitle.trim(),
        ctaText: form.ctaText.trim() || 'Shop Now',
        ctaLink: form.ctaLink.trim() || '/shop',
      });
    } else if (mode === 'edit' && editingBanner) {
      updatePromoBanner({
        ...editingBanner,
        ...form,
        title: form.title.trim(),
        subtitle: form.subtitle.trim(),
      });
    }
    setMode('none');
    setEditingBanner(null);
  };

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[#141914]">
            Homepage Promotional Banners ({sorted.length})
          </h2>
          <p className="text-xs text-[#2E352D] mt-0.5">
            Create, reorder, activate, or pause seasonal marketplace hero banners and destination links.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={resetBannersToDefaults}
            className="h-9 px-3.5 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Restore Defaults</span>
          </button>

          <button
            type="button"
            onClick={openCreate}
            className="h-9 px-4 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4 text-[#F0D89B]" />
            <span>Add Banner</span>
          </button>
        </div>
      </div>

      {mode !== 'none' && (
        <form
          onSubmit={handleSubmit}
          className="bg-white rounded-2xl border border-[#173F32] overflow-hidden shadow-sm"
        >
          <div className="px-5 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#141914]">
              {mode === 'create' ? 'Create Promotional Banner' : 'Edit Promotional Banner'}
            </h3>
            <button
              type="button"
              onClick={() => setMode('none')}
              className="h-8 px-3 rounded-lg border border-[#CFC6B4] bg-white text-xs font-bold text-[#141914] inline-flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Cancel</span>
            </button>
          </div>

          <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-[#141914] mb-1">
                Banner Headline *
              </label>
              <input
                type="text"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="e.g., Festive Brassware & Kitchen Essentials"
                className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-[#141914] mb-1">
                Supporting Subtitle
              </label>
              <input
                type="text"
                value={form.subtitle}
                onChange={(e) => setForm({ ...form, subtitle: e.target.value })}
                placeholder="Short offer or category description..."
                className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#141914] mb-1">
                CTA Button Text
              </label>
              <input
                type="text"
                value={form.ctaText}
                onChange={(e) => setForm({ ...form, ctaText: e.target.value })}
                className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#141914] mb-1">
                Destination Path
              </label>
              <input
                type="text"
                value={form.ctaLink}
                onChange={(e) => setForm({ ...form, ctaLink: e.target.value })}
                placeholder="/category/rice or /shop"
                className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm font-mono text-[#141914]"
              />
            </div>

            <div className="md:col-span-2 flex flex-col sm:flex-row sm:items-end gap-4 p-3.5 rounded-xl bg-[#FAF8F4] border border-[#E6E0D4]">
              <div className="w-32 h-20 rounded-lg overflow-hidden bg-[#EFEAE0] border border-[#D8D0C0] shrink-0">
                <ResilientImage
                  src={form.imageSrc}
                  alt={form.imageAlt}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="flex-1 min-w-0 space-y-2">
                <label className="block text-xs font-bold text-[#141914]">
                  Banner Image URL or R2 Upload
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={form.imageSrc}
                    onChange={(e) => setForm({ ...form, imageSrc: e.target.value })}
                    className="flex-1 min-w-[200px] h-9 px-3 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914]"
                  />
                  <label className="h-9 px-3 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                    <Upload className="w-3.5 h-3.5 text-[#F0D89B]" />
                    <span>{uploading ? 'Uploading...' : 'Upload to R2'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleUploadBannerImage}
                      className="sr-only"
                    />
                  </label>
                </div>
              </div>
            </div>
          </div>

          <div className="px-5 py-3.5 bg-[#FAF8F4] border-t border-[#DFD7C8] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setMode('none')}
              className="h-9 px-4 rounded-lg border border-[#CFC6B4] bg-white text-xs font-bold text-[#141914] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-9 px-5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5 text-[#F0D89B]" />
              <span>{mode === 'create' ? 'Add Banner' : 'Save Banner'}</span>
            </button>
          </div>
        </form>
      )}

      <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden divide-y divide-[#EFEAE0]">
        {sorted.map((banner, idx) => (
          <div
            key={banner.id}
            className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#FAF8F4]/70"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-24 h-16 rounded-lg overflow-hidden bg-[#F3EFE6] border border-[#DDD4C4] shrink-0">
                <ResilientImage
                  src={banner.imageSrc}
                  alt={banner.imageAlt}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-[#141914]">{banner.title}</span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10.5px] font-bold ${
                      banner.isActive
                        ? 'bg-[#EDF3EF] text-[#173F32]'
                        : 'bg-[#F3EFE6] text-[#454D43]'
                    }`}
                  >
                    {banner.isActive ? 'Active' : 'Paused'}
                  </span>
                </div>
                <p className="text-xs text-[#2E352D] mt-0.5 line-clamp-1">{banner.subtitle}</p>
                <p className="text-[11px] font-mono text-[#173F32] mt-0.5">
                  CTA: &ldquo;{banner.ctaText}&rdquo; → {banner.ctaLink}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => reorderPromoBanner(banner.id, 'up')}
                disabled={idx === 0}
                aria-label="Move banner up"
                className="w-8 h-8 rounded-lg border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] disabled:opacity-35 cursor-pointer"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => reorderPromoBanner(banner.id, 'down')}
                disabled={idx === sorted.length - 1}
                aria-label="Move banner down"
                className="w-8 h-8 rounded-lg border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] disabled:opacity-35 cursor-pointer"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() =>
                  updatePromoBanner({ ...banner, isActive: !banner.isActive })
                }
                className="h-8 px-2.5 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1 cursor-pointer"
              >
                {banner.isActive ? (
                  <>
                    <EyeOff className="w-3.5 h-3.5" />
                    <span>Pause</span>
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5 text-[#173F32]" />
                    <span>Activate</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => openEdit(banner)}
                className="h-8 px-3 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                onClick={() => deletePromoBanner(banner.id)}
                disabled={sorted.length <= 1}
                aria-label="Delete banner"
                className="w-8 h-8 rounded-lg border border-red-300 bg-white text-red-700 hover:bg-red-50 flex items-center justify-center disabled:opacity-35 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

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
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ResilientImage } from '../ResilientImage';
import { useStore } from '../../context/StoreContext';
import { patchAdminCategory, uploadImageToR2 } from '../../services/paymentGateway';
import { ManagedCategory } from '../../types/store';

interface AdminCategoriesTabProps {
  adminToken: string;
}

export function AdminCategoriesTab({ adminToken }: AdminCategoriesTabProps) {
  const {
    managedCategories,
    allProducts,
    updateManagedCategory,
    reorderManagedCategory,
    resetCategoriesToDefaults,
    showToast,
  } = useStore();

  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const [draft, setDraft] = useState<ManagedCategory | null>(null);
  const [subcategoriesText, setSubcategoriesText] = useState('');
  const [uploading, setUploading] = useState(false);

  const sorted = [...managedCategories].sort((a, b) => a.sortOrder - b.sortOrder);

  const openEditor = (cat: ManagedCategory) => {
    setEditingSlug(cat.slug);
    setDraft({
      ...cat,
      faqEntries: Array.isArray(cat.faqEntries) ? cat.faqEntries.map((f) => ({ ...f })) : [],
    });
    setSubcategoriesText(cat.subcategories.join(', '));
  };

  const handleAddFaq = () => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            faqEntries: [...(prev.faqEntries || []), { question: '', answer: '' }],
          }
        : prev,
    );
  };

  const handleUpdateFaq = (idx: number, field: 'question' | 'answer', value: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = [...(prev.faqEntries || [])];
      next[idx] = { ...next[idx], [field]: value };
      return { ...prev, faqEntries: next };
    });
  };

  const handleRemoveFaq = (idx: number) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        faqEntries: (prev.faqEntries || []).filter((_, i) => i !== idx),
      };
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const parsedSubs = subcategoriesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const cleanedFaqs = (draft.faqEntries || [])
      .map((f) => ({ question: f.question.trim(), answer: f.answer.trim() }))
      .filter((f) => f.question && f.answer);

    const updatedCategory: ManagedCategory = {
      ...draft,
      name: draft.name.trim() || draft.slug,
      shortName: draft.shortName.trim() || draft.name.trim(),
      subcategories: parsedSubs.length > 0 ? parsedSubs : draft.subcategories,
      seoTitle: (draft.seoTitle || '').trim() || `${draft.name.trim()} | MK Traders`,
      seoDescription: (draft.seoDescription || '').trim() || draft.tagline,
      canonicalUrl: (draft.canonicalUrl || '').trim() || undefined,
      ogImage: (draft.ogImage || '').trim() || undefined,
      faqEntries: cleanedFaqs,
    };

    const res = await patchAdminCategory(adminToken, updatedCategory.slug, {
      name: updatedCategory.name,
      shortName: updatedCategory.shortName,
      tagline: updatedCategory.tagline,
      seoTitle: updatedCategory.seoTitle,
      seoDescription: updatedCategory.seoDescription,
      canonicalUrl: updatedCategory.canonicalUrl || null,
      ogImage: updatedCategory.ogImage || null,
      faqEntries: updatedCategory.faqEntries,
      subcategories: updatedCategory.subcategories,
      heroImage: updatedCategory.heroImage,
      sortOrder: updatedCategory.sortOrder,
      isActive: updatedCategory.isActive,
    });
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    updateManagedCategory(updatedCategory);
    setEditingSlug(null);
    setDraft(null);
  };

  const handleHeroUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !draft) return;
    setUploading(true);
    try {
      const r2Res = await uploadImageToR2(adminToken, file, {
        folder: 'categories',
        slug: draft.slug,
      });
      if (r2Res?.url) {
        setDraft((prev) => (prev ? { ...prev, heroImage: r2Res.url } : prev));
        showToast('Category image uploaded to Cloudflare R2.');
      } else {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            setDraft((prev) => (prev ? { ...prev, heroImage: reader.result as string } : prev));
            showToast('Category preview image attached locally.');
          }
        };
        reader.readAsDataURL(file);
      }
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const siteOrigin = (process.env.NEXT_PUBLIC_SITE_URL || 'https://mktraders.in')
    .trim()
    .replace(/\/+$/, '');

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[#141914]">
            Marketplace Categories ({sorted.length})
          </h2>
          <p className="text-xs text-[#2E352D] mt-0.5">
            Manage category display names, taglines, subcategories, SEO metadata, FAQs, hero imagery, visibility, and storefront order.
          </p>
        </div>

        <button
          type="button"
          onClick={resetCategoriesToDefaults}
          className="h-9 px-3.5 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Restore Default Categories</span>
        </button>
      </div>

      {editingSlug && draft && (
        <form
          onSubmit={handleSave}
          className="bg-white rounded-2xl border border-[#173F32] overflow-hidden shadow-sm"
        >
          <div className="px-5 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#141914]">Edit Category: {draft.name}</h3>
              <p className="text-[11.5px] text-[#2E352D]">Slug: /category/{draft.slug}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingSlug(null);
                setDraft(null);
              }}
              className="h-8 px-3 rounded-lg border border-[#CFC6B4] bg-white text-xs font-bold text-[#141914] inline-flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Cancel</span>
            </button>
          </div>

          <div className="p-5 space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-[#141914] mb-1">
                  Category Full Name *
                </label>
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-[#141914] mb-1">
                  Short Navigation Label
                </label>
                <input
                  type="text"
                  value={draft.shortName}
                  onChange={(e) => setDraft({ ...draft, shortName: e.target.value })}
                  className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-[#141914] mb-1">
                  Category Tagline
                </label>
                <input
                  type="text"
                  value={draft.tagline}
                  onChange={(e) => setDraft({ ...draft, tagline: e.target.value })}
                  className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-[#141914] mb-1">
                  Subcategories (comma-separated)
                </label>
                <input
                  type="text"
                  value={subcategoriesText}
                  onChange={(e) => setSubcategoriesText(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914]"
                />
              </div>

              <div className="md:col-span-2 flex flex-col sm:flex-row sm:items-end gap-4 p-3.5 rounded-xl bg-[#FAF8F4] border border-[#E6E0D4]">
                <div className="w-24 h-20 rounded-lg overflow-hidden bg-[#EFEAE0] border border-[#D8D0C0] shrink-0">
                  <ResilientImage
                    src={draft.heroImage}
                    alt={draft.heroImageAlt}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="flex-1 min-w-0 space-y-2">
                  <label className="block text-xs font-bold text-[#141914]">
                    Category Hero Image URL or R2 Upload
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={draft.heroImage}
                      onChange={(e) => setDraft({ ...draft, heroImage: e.target.value })}
                      className="flex-1 min-w-[200px] h-9 px-3 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914]"
                    />
                    <label className="h-9 px-3 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                      <Upload className="w-3.5 h-3.5 text-[#F0D89B]" />
                      <span>{uploading ? 'Uploading...' : 'Upload to R2'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleHeroUpload}
                        className="sr-only"
                      />
                    </label>
                  </div>
                </div>
              </div>
            </div>

            {/* Category SEO & Search Snippet Preview */}
            <div className="pt-4 border-t border-[#EFEAE0] space-y-4">
              <div className="flex items-center gap-2">
                <Search className="w-4 h-4 text-[#173F32]" />
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#173F32]">
                  SEO Metadata, Canonical &amp; Category FAQs
                </h4>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-[#141914]">SEO Meta Title</label>
                    <span className="text-[11px] text-[#454D43] tabular-nums">
                      {(draft.seoTitle || '').length}/60
                    </span>
                  </div>
                  <input
                    type="text"
                    value={draft.seoTitle || ''}
                    onChange={(e) => setDraft({ ...draft, seoTitle: e.target.value })}
                    placeholder={`${draft.name} — Retail & Bulk Supply | MK Traders`}
                    className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-[#141914] mb-1">
                    Canonical URL (Optional override)
                  </label>
                  <input
                    type="url"
                    value={draft.canonicalUrl || ''}
                    onChange={(e) => setDraft({ ...draft, canonicalUrl: e.target.value })}
                    placeholder={`${siteOrigin}/category/${draft.slug}`}
                    className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                  />
                </div>

                <div className="md:col-span-2">
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-[#141914]">SEO Meta Description</label>
                    <span className="text-[11px] text-[#454D43] tabular-nums">
                      {(draft.seoDescription || '').length}/160
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={draft.seoDescription || ''}
                    onChange={(e) => setDraft({ ...draft, seoDescription: e.target.value })}
                    placeholder="Concise summary for search engines and AI crawlers..."
                    className="w-full p-2.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-xs font-bold text-[#141914] mb-1">
                    OpenGraph Social Image URL (Optional)
                  </label>
                  <input
                    type="text"
                    value={draft.ogImage || ''}
                    onChange={(e) => setDraft({ ...draft, ogImage: e.target.value })}
                    placeholder="Defaults to category hero image if left blank"
                    className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                  />
                </div>
              </div>

              {/* Live Search Snippet Preview */}
              <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#E6E0D4] space-y-1">
                <p className="text-[10.5px] font-bold uppercase tracking-wider text-[#454D43]">
                  Live Search Snippet Preview
                </p>
                <p className="text-[11.5px] text-[#173F32] truncate">
                  {draft.canonicalUrl?.trim() || `${siteOrigin}/category/${draft.slug}`}
                </p>
                <p className="text-sm font-semibold text-[#1a0dab] line-clamp-1">
                  {draft.seoTitle?.trim() || `${draft.name} | MK Traders`}
                </p>
                <p className="text-xs text-[#2E352D] line-clamp-2">
                  {draft.seoDescription?.trim() || draft.tagline}
                </p>
              </div>

              {/* FAQ Entries */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#141914]">
                    Category FAQ Entries ({(draft.faqEntries || []).length})
                  </span>
                  <button
                    type="button"
                    onClick={handleAddFaq}
                    className="h-8 px-2.5 rounded-lg border border-[#173F32] text-[#173F32] hover:bg-[#EDF3EF] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add FAQ</span>
                  </button>
                </div>

                {(draft.faqEntries || []).map((faq, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-lg bg-[#FAF8F4] border border-[#E6E0D4] space-y-2"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={faq.question}
                        onChange={(e) => handleUpdateFaq(idx, 'question', e.target.value)}
                        placeholder="Question (e.g., What bulk pack sizes are available?)"
                        className="flex-1 h-9 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs font-semibold text-[#141914]"
                      />
                      <button
                        type="button"
                        onClick={() => handleRemoveFaq(idx)}
                        aria-label="Remove FAQ"
                        className="w-9 h-9 rounded-lg border border-red-300 bg-white text-red-700 flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <textarea
                      rows={2}
                      value={faq.answer}
                      onChange={(e) => handleUpdateFaq(idx, 'answer', e.target.value)}
                      placeholder="Clear, factual answer..."
                      className="w-full p-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914]"
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="px-5 py-3.5 bg-[#FAF8F4] border-t border-[#DFD7C8] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setEditingSlug(null);
                setDraft(null);
              }}
              className="h-9 px-4 rounded-lg border border-[#CFC6B4] bg-white text-xs font-bold text-[#141914] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-9 px-5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5 text-[#F0D89B]" />
              <span>Save Category</span>
            </button>
          </div>
        </form>
      )}

      <div className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden divide-y divide-[#EFEAE0]">
        {sorted.map((cat, idx) => {
          const productCount = allProducts.filter((p) => p.category === cat.slug).length;
          return (
            <div
              key={cat.slug}
              className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#FAF8F4]/70"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-16 h-16 rounded-lg overflow-hidden bg-[#F3EFE6] border border-[#DDD4C4] shrink-0">
                  <ResilientImage
                    src={cat.heroImage}
                    alt={cat.heroImageAlt}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-[#141914]">{cat.name}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10.5px] font-bold ${
                        cat.isActive
                          ? 'bg-[#EDF3EF] text-[#173F32]'
                          : 'bg-[#F3EFE6] text-[#454D43]'
                      }`}
                    >
                      {cat.isActive ? 'Visible' : 'Hidden'}
                    </span>
                    <span className="text-[11px] font-semibold text-[#2E352D] tabular-nums">
                      {productCount} {productCount === 1 ? 'product' : 'products'}
                    </span>
                    {cat.faqEntries && cat.faqEntries.length > 0 && (
                      <span className="text-[11px] font-semibold text-[#173F32]">
                        · {cat.faqEntries.length} FAQs
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#2E352D] mt-0.5 line-clamp-1">{cat.tagline}</p>
                  <p className="text-[11px] text-[#454D43] mt-0.5 truncate">
                    Subcategories: {cat.subcategories.join(' · ')}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => reorderManagedCategory(cat.slug, 'up')}
                  disabled={idx === 0}
                  aria-label={`Move ${cat.name} up`}
                  className="w-8 h-8 rounded-lg border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] disabled:opacity-35 cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => reorderManagedCategory(cat.slug, 'down')}
                  disabled={idx === sorted.length - 1}
                  aria-label={`Move ${cat.name} down`}
                  className="w-8 h-8 rounded-lg border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] disabled:opacity-35 cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => updateManagedCategory({ ...cat, isActive: !cat.isActive })}
                  className="h-8 px-2.5 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1 cursor-pointer"
                >
                  {cat.isActive ? (
                    <>
                      <EyeOff className="w-3.5 h-3.5" />
                      <span>Hide</span>
                    </>
                  ) : (
                    <>
                      <Eye className="w-3.5 h-3.5 text-[#173F32]" />
                      <span>Show</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => openEditor(cat)}
                  className="h-8 px-3 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Edit</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

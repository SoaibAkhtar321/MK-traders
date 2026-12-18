'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Eye,
  Image as ImageIcon,
  Link2,
  Loader2,
  PackageCheck,
  RefreshCw,
  Save,
  Send,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ResilientImage } from '../ResilientImage';
import {
  getUnitOptionsForCategory,
  isValidSellingUnitForCategory,
  sanitizeCategoryAttributes,
} from '../../config/categoryAttributes';
import {
  IMAGE_SLOT_LABELS,
  MAX_IMAGES_HELPER_TEXT,
  MAX_PRODUCT_IMAGES,
  isSafeHttpOrRelativeImageUrl,
  normalizeSlotsToGalleryImages,
  optimizeImageFileForUpload,
  productImagesToSlots,
  validateProductImageFile,
} from '../../lib/imageOptimization';
import { extractR2ObjectKey } from '../../lib/mediaUrl';
import { deleteImageFromR2, uploadImageToR2 } from '../../services/paymentGateway';
import type {
  CategoryInfo,
  CategorySlug,
  Product,
  ProductGalleryImage,
  ProductVariant,
} from '../../types/store';

export interface PhotoLibraryItem {
  label: string;
  src: string;
}

export interface SimpleProductFormProps {
  mode: 'create' | 'edit';
  initialProduct: Product;
  categories: CategoryInfo[];
  existingProducts: Product[];
  brandName: string;
  adminToken: string | null;
  r2Status: {
    r2BindingConfigured: boolean;
    publicBaseUrlConfigured?: boolean;
  } | null;
  photoLibrary: PhotoLibraryItem[];
  saving: boolean;
  serverError: string | null;
  onSave: (product: Product, targetStatus: 'draft' | 'published') => Promise<void>;
  onCancel: () => void;
  onPreview: (product: Product) => void;
  onNotify: (message: string) => void;
}

type AvailabilityChoice = 'in_stock' | 'out_of_stock' | 'bulk_enquiry';
type StatusChoice = 'draft' | 'published';

interface FieldErrors {
  name?: string;
  category?: string;
  images?: string;
  price?: string;
  unit?: string;
}

const CUSTOM_UNIT_SENTINEL = '__custom__';

const AVAILABILITY_OPTIONS: Array<{
  value: AvailabilityChoice;
  label: string;
  helper: string;
}> = [
  {
    value: 'in_stock',
    label: 'In Stock',
    helper: 'Ready to order and ship right away',
  },
  {
    value: 'out_of_stock',
    label: 'Out of Stock',
    helper: 'Temporarily unavailable to order',
  },
  {
    value: 'bulk_enquiry',
    label: 'Made to Order',
    helper: 'Prepared on request or bulk enquiry',
  },
];

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function stockLabelForAvailability(availability: AvailabilityChoice): string {
  if (availability === 'out_of_stock') return 'Currently Out of Stock';
  if (availability === 'bulk_enquiry') return 'Made to Order — Contact for Dispatch';
  return 'In Stock — Ready to Dispatch';
}

export const SimpleProductForm: React.FC<SimpleProductFormProps> = ({
  mode,
  initialProduct,
  categories,
  existingProducts,
  brandName,
  adminToken,
  r2Status,
  photoLibrary,
  saving,
  serverError,
  onSave,
  onCancel,
  onPreview,
  onNotify,
}) => {
  const initialVariant = initialProduct.variants?.[0];
  const initialUnitRaw = (
    initialVariant?.sellingUnit ||
    initialVariant?.label ||
    getUnitOptionsForCategory(initialProduct.category)[0] ||
    'kg'
  ).trim();
  const initialCategoryUnits = getUnitOptionsForCategory(initialProduct.category);
  const initialIsPresetUnit = initialCategoryUnits.some(
    (u) => u.toLowerCase() === initialUnitRaw.toLowerCase(),
  );

  // 9 owner-facing fields in the exact requested order
  const [name, setName] = useState<string>(initialProduct.name || '');
  const [category, setCategory] = useState<CategorySlug>(initialProduct.category || 'rice');
  const [description, setDescription] = useState<string>(initialProduct.description || '');
  const [slots, setSlots] = useState<
    [ProductGalleryImage | null, ProductGalleryImage | null, ProductGalleryImage | null]
  >(() => productImagesToSlots(initialProduct.images));
  const [priceInput, setPriceInput] = useState<string>(
    initialVariant && Number.isFinite(initialVariant.priceINR) && initialVariant.priceINR > 0
      ? String(initialVariant.priceINR)
      : '',
  );
  const [selectedUnit, setSelectedUnit] = useState<string>(
    initialIsPresetUnit
      ? initialCategoryUnits.find((u) => u.toLowerCase() === initialUnitRaw.toLowerCase()) ||
          initialUnitRaw
      : CUSTOM_UNIT_SENTINEL,
  );
  const [customUnit, setCustomUnit] = useState<string>(initialIsPresetUnit ? '' : initialUnitRaw);
  const [availability, setAvailability] = useState<AvailabilityChoice>(
    initialProduct.availability || 'in_stock',
  );
  const [featured, setFeatured] = useState<boolean>(
    Boolean(initialProduct.bestseller || initialProduct.isPopular),
  );
  const [status, setStatus] = useState<StatusChoice>(
    initialProduct.status === 'draft' ? 'draft' : 'published',
  );

  // Image interaction state
  const [uploadingSlot, setUploadingSlot] = useState<number | null>(null);
  const [slotError, setSlotError] = useState<Record<number, string>>({});
  const [librarySlotIdx, setLibrarySlotIdx] = useState<number | null>(null);
  const [urlInputSlotIdx, setUrlInputSlotIdx] = useState<number | null>(null);
  const [slotUrlDraft, setSlotUrlDraft] = useState<string>('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  // Track unsaved R2 uploads created during this editing session so Remove/Replace/Cancel cleans them up
  const sessionUploadedR2KeysRef = useRef<Set<string>>(new Set());
  const fileInputRefs = useRef<Array<HTMLInputElement | null>>([null, null, null]);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});

  const unitOptions = useMemo(() => getUnitOptionsForCategory(category), [category]);
  const activeUnitValue =
    selectedUnit === CUSTOM_UNIT_SENTINEL ? customUnit.trim() : selectedUnit.trim();

  const uploadedImageCount = useMemo(
    () => slots.filter((s) => Boolean(s && s.src.trim())).length,
    [slots],
  );

  const r2Available = r2Status ? r2Status.r2BindingConfigured : true;

  const cleanupSessionR2Image = (img: ProductGalleryImage | null) => {
    if (!img || !adminToken) return;
    const key = img.objectKey || extractR2ObjectKey(img.src);
    if (key && sessionUploadedR2KeysRef.current.has(key)) {
      sessionUploadedR2KeysRef.current.delete(key);
      void deleteImageFromR2(adminToken, key);
    }
  };

  const cleanupAllSessionUploads = () => {
    if (!adminToken || sessionUploadedR2KeysRef.current.size === 0) return;
    const keys = Array.from(sessionUploadedR2KeysRef.current);
    sessionUploadedR2KeysRef.current.clear();
    for (const key of keys) {
      void deleteImageFromR2(adminToken, key);
    }
  };

  const handleCategoryChange = (nextCategory: CategorySlug) => {
    setCategory(nextCategory);
    setFieldErrors((prev) => ({ ...prev, category: undefined, unit: undefined }));
    const nextUnits = getUnitOptionsForCategory(nextCategory);
    if (selectedUnit !== CUSTOM_UNIT_SENTINEL) {
      const stillValid = nextUnits.some((u) => u.toLowerCase() === selectedUnit.toLowerCase());
      if (!stillValid) {
        setSelectedUnit(nextUnits[0] || 'kg');
      }
    }
  };

  const setSlotImage = (slotIdx: number, nextImage: ProductGalleryImage | null) => {
    setSlots((prev) => {
      const existing = prev[slotIdx];
      if (existing && (!nextImage || existing.src !== nextImage.src)) {
        cleanupSessionR2Image(existing);
      }
      const next: [ProductGalleryImage | null, ProductGalleryImage | null, ProductGalleryImage | null] =
        [prev[0], prev[1], prev[2]];
      next[slotIdx] = nextImage;
      return next;
    });
    setSlotError((prev) => {
      const copy = { ...prev };
      delete copy[slotIdx];
      return copy;
    });
    setFieldErrors((prev) => ({ ...prev, images: undefined }));
  };

  const handleFileSelectedForSlot = async (
    slotIdx: number,
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const file = files[0];
    event.target.value = '';

    if (slotIdx < 0 || slotIdx >= MAX_PRODUCT_IMAGES) {
      onNotify(MAX_IMAGES_HELPER_TEXT);
      return;
    }

    const validation = validateProductImageFile(file);
    if (!validation.ok) {
      setSlotError((prev) => ({ ...prev, [slotIdx]: validation.error }));
      return;
    }

    if (!adminToken) {
      setSlotError((prev) => ({
        ...prev,
        [slotIdx]: 'Please sign in as an administrator before uploading photos.',
      }));
      return;
    }

    setSlotError((prev) => {
      const copy = { ...prev };
      delete copy[slotIdx];
      return copy;
    });
    setUploadingSlot(slotIdx);

    try {
      const optimizedFile = await optimizeImageFileForUpload(file);
      const r2Res = await uploadImageToR2(adminToken, optimizedFile, {
        folder: 'products',
        slug: slugify(name) || initialProduct.slug || 'product',
        productId: initialProduct.id,
      });

      if (!r2Res.ok) {
        const friendlyError =
          r2Res.code === 'R2_NOT_BOUND' || r2Res.status === 503
            ? 'Direct file upload is not enabled on this server yet. Use "Photo Library" or "Image Link" below instead.'
            : r2Res.error || 'Could not upload this photo. Please try again.';
        setSlotError((prev) => ({ ...prev, [slotIdx]: friendlyError }));
        return;
      }

      if (r2Res.objectKey) {
        sessionUploadedR2KeysRef.current.add(r2Res.objectKey);
      }

      const uploadedImage: ProductGalleryImage = {
        src: r2Res.url,
        alt: name.trim() || file.name.replace(/\.[^.]+$/, '') || 'Product image',
        caption: IMAGE_SLOT_LABELS[slotIdx],
        sortOrder: slotIdx,
        isPrimary: slotIdx === 0,
        ...(r2Res.objectKey ? { objectKey: r2Res.objectKey } : {}),
        ...(r2Res.contentType ? { contentType: r2Res.contentType } : {}),
        ...(r2Res.sizeBytes ? { sizeBytes: r2Res.sizeBytes } : {}),
      };

      setSlotImage(slotIdx, uploadedImage);
      onNotify(`Uploaded ${IMAGE_SLOT_LABELS[slotIdx].toLowerCase()}.`);
    } catch {
      setSlotError((prev) => ({
        ...prev,
        [slotIdx]: 'Could not upload this photo. Please check your connection and try again.',
      }));
    } finally {
      setUploadingSlot(null);
    }
  };

  const handleSelectPhotoLibraryImage = (item: PhotoLibraryItem) => {
    if (librarySlotIdx === null) return;
    setSlotImage(librarySlotIdx, {
      src: item.src,
      alt: name.trim() ? `${name.trim()} — ${item.label}` : item.label,
      caption: IMAGE_SLOT_LABELS[librarySlotIdx],
      sortOrder: librarySlotIdx,
      isPrimary: librarySlotIdx === 0,
    });
    setLibrarySlotIdx(null);
  };

  const handleApplySlotUrl = (slotIdx: number) => {
    const trimmed = slotUrlDraft.trim();
    if (!trimmed) {
      setSlotError((prev) => ({ ...prev, [slotIdx]: 'Please paste an image link first.' }));
      return;
    }
    if (!isSafeHttpOrRelativeImageUrl(trimmed)) {
      setSlotError((prev) => ({
        ...prev,
        [slotIdx]: 'Please enter a valid web link starting with https:// (or an approved store path).',
      }));
      return;
    }
    setSlotImage(slotIdx, {
      src: trimmed,
      alt: name.trim() || IMAGE_SLOT_LABELS[slotIdx],
      caption: IMAGE_SLOT_LABELS[slotIdx],
      sortOrder: slotIdx,
      isPrimary: slotIdx === 0,
    });
    setUrlInputSlotIdx(null);
    setSlotUrlDraft('');
  };

  const buildFinalProduct = (targetStatus: StatusChoice): Product => {
    const trimmedName = name.trim();
    const matchedCategory = categories.find((c) => c.slug === category);
    const categoryName = matchedCategory?.name || initialProduct.categoryName || 'Products';
    const subcategory =
      mode === 'edit' && category === initialProduct.category
        ? initialProduct.subcategory
        : matchedCategory?.subcategories?.[0] || initialProduct.subcategory || categoryName;

    const baseSlug =
      mode === 'edit' && initialProduct.slug
        ? initialProduct.slug
        : slugify(trimmedName) || `product-${Date.now()}`;
    const hasDuplicateSlug = existingProducts.some(
      (p) => p.slug === baseSlug && p.id !== initialProduct.id,
    );
    const finalSlug = hasDuplicateSlug ? `${baseSlug}-${String(Date.now()).slice(-4)}` : baseSlug;

    const numericPrice = Math.round(Number(priceInput) * 100) / 100;
    const unitLabel = activeUnitValue || unitOptions[0] || 'kg';
    const primaryInStock = availability !== 'out_of_stock';

    const existingVariants = Array.isArray(initialProduct.variants) ? initialProduct.variants : [];
    const primaryVariantBase: ProductVariant = existingVariants[0] || {
      id: `var-${Date.now()}-1`,
      label: unitLabel,
      sellingUnit: unitLabel,
      weightOrSize: unitLabel,
      priceINR: numericPrice > 0 ? numericPrice : 1,
      sku: `MK-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
      inStock: primaryInStock,
    };

    const updatedPrimaryVariant: ProductVariant = {
      ...primaryVariantBase,
      label: unitLabel,
      sellingUnit: unitLabel,
      weightOrSize: unitLabel,
      priceINR: numericPrice > 0 ? numericPrice : primaryVariantBase.priceINR,
      inStock: primaryInStock,
    };

    // Preserve additional variants if the product already had multiple pack sizes and category wasn't changed
    const preservedExtraVariants =
      mode === 'edit' && category === initialProduct.category ? existingVariants.slice(1) : [];

    const normalizedImages = normalizeSlotsToGalleryImages(slots, trimmedName || 'Product');
    const cleanedCategoryAttributes = sanitizeCategoryAttributes(
      category,
      initialProduct.categoryAttributes,
    );

    const finalDescription =
      description.trim() ||
      `${trimmedName || 'This product'} supplied by ${brandName} with dependable quality and packaging.`;

    return {
      ...initialProduct,
      name: trimmedName,
      slug: finalSlug,
      category,
      categoryName,
      subcategory,
      description: finalDescription,
      shortSubtitle:
        mode === 'edit' && initialProduct.shortSubtitle?.trim()
          ? initialProduct.shortSubtitle.trim()
          : `${categoryName} · ${unitLabel}`,
      images: normalizedImages,
      variants: [updatedPrimaryVariant, ...preservedExtraVariants],
      availability,
      stockStatusLabel: stockLabelForAvailability(availability),
      bestseller: featured,
      isPopular: featured,
      status: targetStatus,
      enableBuyNow: initialProduct.enableBuyNow ?? true,
      enableBulkEnquiry: initialProduct.enableBulkEnquiry ?? true,
      highlights:
        initialProduct.highlights && initialProduct.highlights.length > 0
          ? initialProduct.highlights
          : [`Supplied directly by ${brandName}`],
      specifications:
        initialProduct.specifications && initialProduct.specifications.length > 0
          ? initialProduct.specifications
          : [{ label: 'Supplier', value: brandName }],
      packagingSummary:
        preservedExtraVariants.length > 0
          ? [updatedPrimaryVariant, ...preservedExtraVariants]
              .map((v) => v.label)
              .slice(0, 3)
              .join(', ')
          : unitLabel,
      packagingInfo: initialProduct.packagingInfo || {
        retail: 'Sealed retail packaging suitable for home & courier dispatch.',
        wholesaleExport: 'Reinforced bulk sacks or 5-ply master cartons on request.',
        shelfLifeOrCare: 'Store in a cool, dry place away from direct moisture.',
      },
      shippingInfo: initialProduct.shippingInfo || {
        domestic: 'Pan-India parcel and surface transport dispatch available.',
        international: 'Export shipments quoted on confirmed destination and order volume.',
      },
      categoryAttributes:
        Object.keys(cleanedCategoryAttributes).length > 0 ? cleanedCategoryAttributes : undefined,
      seoTitle:
        mode === 'edit' && initialProduct.seoTitle?.trim()
          ? initialProduct.seoTitle.trim()
          : `${trimmedName} | ${brandName}`,
      seoDescription:
        mode === 'edit' && initialProduct.seoDescription?.trim()
          ? initialProduct.seoDescription.trim()
          : finalDescription.slice(0, 155),
    };
  };

  const validateForm = (targetStatus: StatusChoice): FieldErrors => {
    const errors: FieldErrors = {};

    if (!name.trim()) {
      errors.name = 'Please enter a product name.';
    } else if (name.trim().length > 180) {
      errors.name = 'Product name must be 180 characters or fewer.';
    }

    if (!category) {
      errors.category = 'Please choose a product category.';
    }

    const normalizedImages = normalizeSlotsToGalleryImages(slots, name.trim());
    if (targetStatus === 'published' && normalizedImages.length === 0) {
      errors.images = 'Add at least one genuine product photo before publishing. You can save a draft without photos.';
    } else if (normalizedImages.length > MAX_PRODUCT_IMAGES) {
      errors.images = MAX_IMAGES_HELPER_TEXT;
    }

    const parsedPrice = Number(priceInput);
    if (!priceInput.trim() || !Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      errors.price = 'Please enter a valid price greater than 0.';
    }

    const unitCheck = isValidSellingUnitForCategory(category, activeUnitValue);
    if (!unitCheck.ok) {
      errors.unit =
        selectedUnit === CUSTOM_UNIT_SENTINEL && !customUnit.trim()
          ? 'Please type a custom unit (for example: 2 kg bag, 500 ml bottle, or set of 2).'
          : unitCheck.error;
    }

    return errors;
  };

  const scrollToFirstError = (errors: FieldErrors) => {
    const order: Array<keyof FieldErrors> = ['name', 'category', 'images', 'price', 'unit'];
    for (const key of order) {
      if (errors[key] && sectionRefs.current[key]) {
        sectionRefs.current[key]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        break;
      }
    }
  };

  const handleSubmitWithStatus = async (targetStatus: StatusChoice) => {
    if (saving || uploadingSlot !== null) return;

    const errors = validateForm(targetStatus);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      scrollToFirstError(errors);
      return;
    }

    setFieldErrors({});
    setStatus(targetStatus);
    const finalProduct = buildFinalProduct(targetStatus);

    await onSave(finalProduct, targetStatus);
    // Clear session tracking after successful save (parent closes editor on success)
    sessionUploadedR2KeysRef.current.clear();
  };

  const handleCancelClick = () => {
    cleanupAllSessionUploads();
    onCancel();
  };

  const handlePreviewClick = () => {
    const previewProduct = buildFinalProduct(status);
    onPreview({
      ...previewProduct,
      name: previewProduct.name || 'Untitled Product',
    });
  };

  return (
    <div className="max-w-3xl mx-auto">
      <div className="bg-white rounded-2xl border border-[#DFD7C8] shadow-sm overflow-hidden">
        {/* Clean Header */}
        <div className="px-5 sm:px-7 py-5 bg-[#FAF8F4] border-b border-[#DFD7C8] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-[#141914]">
              {mode === 'create' ? 'Add New Product' : 'Edit Product'}
            </h2>
            <p className="text-sm text-[#2E352D] mt-0.5">
              {mode === 'create'
                ? 'Fill in the details below to list a product in your store.'
                : `Updating "${initialProduct.name}"`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePreviewClick}
              className="h-10 px-3.5 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Eye className="w-4 h-4" />
              <span>Preview</span>
            </button>
            <button
              type="button"
              onClick={handleCancelClick}
              disabled={saving}
              className="h-10 px-3.5 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-[#141914] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <X className="w-4 h-4" />
              <span>Close</span>
            </button>
          </div>
        </div>

        {/* Top Error Banner (server or validation summary) */}
        {(serverError || Object.keys(fieldErrors).length > 0) && (
          <div
            role="alert"
            className="mx-5 sm:mx-7 mt-5 p-4 rounded-xl bg-red-50 border border-red-300 flex items-start gap-3"
          >
            <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
            <div className="text-sm text-red-900">
              <p className="font-bold">
                {serverError ? 'Could not save product' : 'Please check the highlighted fields below'}
              </p>
              {serverError && <p className="mt-0.5 text-xs text-red-800">{serverError}</p>}
            </div>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmitWithStatus(status);
          }}
          noValidate
          className="p-5 sm:p-7 space-y-7"
        >
          {/* 1. Product Name */}
          <div
            ref={(el) => {
              sectionRefs.current.name = el;
            }}
            className="space-y-1.5"
          >
            <label htmlFor="simple-product-name" className="block text-sm font-bold text-[#141914]">
              1. Product Name <span className="text-red-600">*</span>
            </label>
            <p className="text-xs text-[#454D43]">
              Enter a clear name that customers will recognize right away.
            </p>
            <input
              id="simple-product-name"
              type="text"
              required
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (fieldErrors.name) setFieldErrors((prev) => ({ ...prev, name: undefined }));
              }}
              placeholder="e.g., Royal 1121 Steam Basmati Rice or Pure Forest Honey"
              className={`w-full h-12 px-4 rounded-xl bg-[#FAF8F4] border text-base text-[#141914] placeholder:text-[#6B7268] focus:bg-white focus:outline-none transition-colors ${
                fieldErrors.name
                  ? 'border-red-500 focus:border-red-600'
                  : 'border-[#D4CBB9] focus:border-[#173F32]'
              }`}
            />
            {fieldErrors.name && (
              <p className="text-xs font-semibold text-red-700">{fieldErrors.name}</p>
            )}
          </div>

          {/* 2. Product Category */}
          <div
            ref={(el) => {
              sectionRefs.current.category = el;
            }}
            className="space-y-1.5"
          >
            <label
              htmlFor="simple-product-category"
              className="block text-sm font-bold text-[#141914]"
            >
              2. Product Category <span className="text-red-600">*</span>
            </label>
            <p className="text-xs text-[#454D43]">
              Choose the store section where this product belongs.
            </p>
            <select
              id="simple-product-category"
              value={category}
              onChange={(e) => handleCategoryChange(e.target.value as CategorySlug)}
              className={`w-full h-12 px-4 rounded-xl bg-[#FAF8F4] border text-base font-medium text-[#141914] focus:bg-white focus:outline-none cursor-pointer ${
                fieldErrors.category
                  ? 'border-red-500 focus:border-red-600'
                  : 'border-[#D4CBB9] focus:border-[#173F32]'
              }`}
            >
              {categories.map((cat) => (
                <option key={cat.slug} value={cat.slug}>
                  {cat.name}
                </option>
              ))}
            </select>
            {fieldErrors.category && (
              <p className="text-xs font-semibold text-red-700">{fieldErrors.category}</p>
            )}
          </div>

          {/* 3. Product Description */}
          <div className="space-y-1.5">
            <label
              htmlFor="simple-product-description"
              className="block text-sm font-bold text-[#141914]"
            >
              3. Product Description
            </label>
            <p className="text-xs text-[#454D43]">
              Write a few simple sentences about quality, taste, material, size, or how it is used.
            </p>
            <textarea
              id="simple-product-description"
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe what makes this product great—for example, where it comes from, its quality grade, material or flavour, and ideal uses for home or wholesale buyers."
              className="w-full p-4 rounded-xl bg-[#FAF8F4] border border-[#D4CBB9] text-sm leading-relaxed text-[#141914] placeholder:text-[#6B7268] focus:bg-white focus:border-[#173F32] focus:outline-none"
            />
          </div>

          {/* 4. Product Images (Up to 3 clear slots) */}
          <div
            ref={(el) => {
              sectionRefs.current.images = el;
            }}
            className="space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="block text-sm font-bold text-[#141914]">
                  4. Product Images <span className="text-red-600">*</span>
                </span>
                <p className="text-xs text-[#454D43] mt-0.5">
                  {MAX_IMAGES_HELPER_TEXT} The first image is shown as the main photo on your store.
                  Supported formats: JPG, JPEG, PNG, or WebP (max 8 MB each).
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-[#EDF3EF] text-[#173F32] text-xs font-bold tabular-nums">
                {uploadedImageCount} / {MAX_PRODUCT_IMAGES} added
              </span>
            </div>

            {!r2Available && (
              <div className="p-3 rounded-xl bg-[#FAF2E1] border border-[#E6D3A3] text-xs text-[#5A4216]">
                Direct photo upload from your device requires cloud image storage to be connected.
                In the meantime, tap <strong>Photo Library</strong> or <strong>Paste Link</strong>{' '}
                on any slot below.
              </div>
            )}

            {mode === 'edit' && (initialProduct.images?.length || 0) > MAX_PRODUCT_IMAGES && (
              <div className="p-3 rounded-xl bg-[#FAF8F4] border border-[#DFD7C8] text-xs text-[#2E352D]">
                This product previously had {initialProduct.images.length} images. Showing the first{' '}
                {MAX_PRODUCT_IMAGES} images here—saving will keep these {MAX_PRODUCT_IMAGES} photos.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {IMAGE_SLOT_LABELS.map((slotLabel, idx) => {
                const img = slots[idx];
                const isUploading = uploadingSlot === idx;
                const errorMsg = slotError[idx];
                const isUrlOpen = urlInputSlotIdx === idx;

                return (
                  <div
                    key={slotLabel}
                    className={`rounded-xl border p-3.5 flex flex-col justify-between gap-3 bg-[#FAF8F4] transition-colors ${
                      idx === 0 && fieldErrors.images
                        ? 'border-red-500 bg-red-50/40'
                        : img
                        ? 'border-[#173F32]/40 bg-white'
                        : 'border-dashed border-[#C7BCA7]'
                    }`}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-bold text-[#141914]">{slotLabel}</span>
                        {idx === 0 ? (
                          <span className="px-2 py-0.5 rounded bg-[#173F32] text-[#F0D89B] text-[10px] font-bold">
                            Main Photo
                          </span>
                        ) : (
                          <span className="text-[10.5px] font-medium text-[#5A6357]">Optional</span>
                        )}
                      </div>

                      {/* Image Preview Area */}
                      <div className="aspect-square w-full rounded-lg overflow-hidden bg-[#F3EFE6] border border-[#E2DACB] flex items-center justify-center relative">
                        {isUploading ? (
                          <div className="flex flex-col items-center gap-2 text-[#173F32]">
                            <Loader2 className="w-7 h-7 animate-spin" />
                            <span className="text-xs font-semibold">Uploading photo...</span>
                          </div>
                        ) : img ? (
                          <ResilientImage
                            src={img.src}
                            alt={img.alt || slotLabel}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              if (r2Available) {
                                fileInputRefs.current[idx]?.click();
                              } else {
                                setLibrarySlotIdx(idx);
                              }
                            }}
                            className="w-full h-full flex flex-col items-center justify-center gap-2 p-3 text-center hover:bg-[#ECE6D9] transition-colors cursor-pointer"
                          >
                            <div className="w-10 h-10 rounded-full bg-white border border-[#D4CBB9] flex items-center justify-center text-[#173F32]">
                              <Upload className="w-5 h-5" />
                            </div>
                            <span className="text-xs font-bold text-[#173F32]">
                              {r2Available ? 'Tap to Upload Photo' : 'Choose Photo'}
                            </span>
                            <span className="text-[11px] text-[#5A6357]">JPG, PNG, or WebP</span>
                          </button>
                        )}
                      </div>

                      {errorMsg && (
                        <p className="text-[11.5px] font-semibold text-red-700 leading-snug">
                          {errorMsg}
                        </p>
                      )}
                    </div>

                    {/* Hidden File Input for this Slot */}
                    <input
                      ref={(el) => {
                        fileInputRefs.current[idx] = el;
                      }}
                      type="file"
                      accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                      aria-label={`Upload ${slotLabel}`}
                      onChange={(e) => void handleFileSelectedForSlot(idx, e)}
                      className="sr-only"
                    />

                    {/* Slot Controls */}
                    <div className="space-y-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isUploading || saving}
                          onClick={() => fileInputRefs.current[idx]?.click()}
                          className="flex-1 h-9 px-2.5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          {img ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span>Replace</span>
                            </>
                          ) : (
                            <>
                              <Upload className="w-3.5 h-3.5" />
                              <span>Upload</span>
                            </>
                          )}
                        </button>

                        {img && (
                          <button
                            type="button"
                            disabled={isUploading || saving}
                            onClick={() => setSlotImage(idx, null)}
                            aria-label={`Remove ${slotLabel}`}
                            className="h-9 px-2.5 rounded-lg border border-red-300 bg-white hover:bg-red-50 text-red-700 text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <button
                          type="button"
                          disabled={isUploading || saving}
                          onClick={() => setLibrarySlotIdx(idx)}
                          className="text-[#173F32] hover:underline font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <ImageIcon className="w-3 h-3" />
                          <span>Photo Library</span>
                        </button>
                        <button
                          type="button"
                          disabled={isUploading || saving}
                          onClick={() => {
                            if (isUrlOpen) {
                              setUrlInputSlotIdx(null);
                              setSlotUrlDraft('');
                            } else {
                              setUrlInputSlotIdx(idx);
                              setSlotUrlDraft(img?.src || '');
                            }
                          }}
                          className="text-[#2E352D] hover:text-[#173F32] hover:underline font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Link2 className="w-3 h-3" />
                          <span>{isUrlOpen ? 'Hide Link' : 'Paste Link'}</span>
                        </button>
                      </div>

                      {isUrlOpen && (
                        <div className="pt-1 flex items-center gap-1.5">
                          <input
                            type="url"
                            value={slotUrlDraft}
                            onChange={(e) => setSlotUrlDraft(e.target.value)}
                            placeholder="https://..."
                            className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-white border border-[#CFC6B4] text-xs text-[#141914] focus:border-[#173F32] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => handleApplySlotUrl(idx)}
                            className="h-8 px-2.5 rounded-lg bg-[#173F32] text-white text-[11px] font-bold cursor-pointer shrink-0"
                          >
                            Use
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {fieldErrors.images && (
              <p className="text-xs font-semibold text-red-700">{fieldErrors.images}</p>
            )}
          </div>

          {/* 5. Price & 6. Unit */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            {/* 5. Price */}
            <div
              ref={(el) => {
                sectionRefs.current.price = el;
              }}
              className="space-y-1.5"
            >
              <label
                htmlFor="simple-product-price"
                className="block text-sm font-bold text-[#141914]"
              >
                5. Price (₹) <span className="text-red-600">*</span>
              </label>
              <p className="text-xs text-[#454D43]">
                Enter the selling price in Indian Rupees.
              </p>
              <div className="relative">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-base font-bold text-[#2E352D]">
                  ₹
                </span>
                <input
                  id="simple-product-price"
                  type="number"
                  inputMode="decimal"
                  min={1}
                  step="any"
                  required
                  value={priceInput}
                  onChange={(e) => {
                    setPriceInput(e.target.value);
                    if (fieldErrors.price) {
                      setFieldErrors((prev) => ({ ...prev, price: undefined }));
                    }
                  }}
                  placeholder="e.g., 850"
                  className={`w-full h-12 pl-9 pr-4 rounded-xl bg-[#FAF8F4] border text-base font-semibold text-[#141914] tabular-nums placeholder:font-normal placeholder:text-[#6B7268] focus:bg-white focus:outline-none ${
                    fieldErrors.price
                      ? 'border-red-500 focus:border-red-600'
                      : 'border-[#D4CBB9] focus:border-[#173F32]'
                  }`}
                />
              </div>
              {fieldErrors.price && (
                <p className="text-xs font-semibold text-red-700">{fieldErrors.price}</p>
              )}
            </div>

            {/* 6. Unit */}
            <div
              ref={(el) => {
                sectionRefs.current.unit = el;
              }}
              className="space-y-1.5"
            >
              <label
                htmlFor="simple-product-unit"
                className="block text-sm font-bold text-[#141914]"
              >
                6. Unit <span className="text-red-600">*</span>
              </label>
              <p className="text-xs text-[#454D43]">
                How this product is sold (per kg, jar, piece, set, etc.).
              </p>
              <select
                id="simple-product-unit"
                value={selectedUnit}
                onChange={(e) => {
                  setSelectedUnit(e.target.value);
                  if (fieldErrors.unit) {
                    setFieldErrors((prev) => ({ ...prev, unit: undefined }));
                  }
                }}
                className={`w-full h-12 px-4 rounded-xl bg-[#FAF8F4] border text-base font-medium text-[#141914] focus:bg-white focus:outline-none cursor-pointer ${
                  fieldErrors.unit
                    ? 'border-red-500 focus:border-red-600'
                    : 'border-[#D4CBB9] focus:border-[#173F32]'
                }`}
              >
                {unitOptions.map((unit) => (
                  <option key={unit} value={unit}>
                    {unit}
                  </option>
                ))}
                <option value={CUSTOM_UNIT_SENTINEL}>Custom unit...</option>
              </select>

              {selectedUnit === CUSTOM_UNIT_SENTINEL && (
                <input
                  type="text"
                  aria-label="Custom unit"
                  value={customUnit}
                  onChange={(e) => {
                    setCustomUnit(e.target.value);
                    if (fieldErrors.unit) {
                      setFieldErrors((prev) => ({ ...prev, unit: undefined }));
                    }
                  }}
                  placeholder="e.g., 2 kg bag, 500 ml bottle, or set of 2"
                  className={`w-full h-11 px-3.5 mt-2 rounded-xl bg-white border text-sm text-[#141914] placeholder:text-[#6B7268] focus:outline-none ${
                    fieldErrors.unit
                      ? 'border-red-500 focus:border-red-600'
                      : 'border-[#173F32]'
                  }`}
                />
              )}

              {fieldErrors.unit && (
                <p className="text-xs font-semibold text-red-700">{fieldErrors.unit}</p>
              )}
            </div>
          </div>

          {/* 7. Stock / Availability */}
          <div className="space-y-2">
            <span className="block text-sm font-bold text-[#141914]">
              7. Stock / Availability
            </span>
            <p className="text-xs text-[#454D43]">
              Let customers know if this item is currently available.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {AVAILABILITY_OPTIONS.map((option) => {
                const isSelected = availability === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setAvailability(option.value)}
                    className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelected
                        ? 'border-[#173F32] bg-[#EDF3EF] ring-1 ring-[#173F32]'
                        : 'border-[#D4CBB9] bg-[#FAF8F4] hover:border-[#173F32]/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-[#141914]">{option.label}</span>
                      {isSelected && <Check className="w-4 h-4 text-[#173F32] shrink-0" />}
                    </div>
                    <p className="text-xs text-[#454D43] mt-1">{option.helper}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 8. Featured Product */}
          <div className="p-4 rounded-xl bg-[#FAF8F4] border border-[#E2DACB] flex items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-[#F0D89B]/40 border border-[#C4A46A]/50 flex items-center justify-center text-[#7A591E] shrink-0 mt-0.5">
                <Star className="w-4 h-4" />
              </div>
              <div>
                <label
                  htmlFor="simple-product-featured"
                  className="block text-sm font-bold text-[#141914] cursor-pointer"
                >
                  8. Featured Product
                </label>
                <p className="text-xs text-[#454D43] mt-0.5">
                  Highlight this item in featured and bestseller sections on the homepage.
                </p>
              </div>
            </div>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                id="simple-product-featured"
                type="checkbox"
                checked={featured}
                onChange={(e) => setFeatured(e.target.checked)}
                className="sr-only peer"
              />
              <div className="w-12 h-7 bg-[#D4CBB9] peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-[#173F32]/40 rounded-full peer peer-checked:bg-[#173F32] after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:bg-white after:rounded-full after:h-[22px] after:w-[22px] after:transition-all peer-checked:after:translate-x-5" />
            </label>
          </div>

          {/* 9. Product Status */}
          <div className="space-y-2">
            <span className="block text-sm font-bold text-[#141914]">9. Product Status</span>
            <p className="text-xs text-[#454D43]">
              Choose whether customers can see this product right now or keep it saved privately.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setStatus('published')}
                className={`p-4 rounded-xl border text-left transition-all cursor-pointer ${
                  status === 'published'
                    ? 'border-[#173F32] bg-[#EDF3EF] ring-1 ring-[#173F32]'
                    : 'border-[#D4CBB9] bg-[#FAF8F4] hover:border-[#173F32]/60'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-[#141914] inline-flex items-center gap-1.5">
                    <PackageCheck className="w-4 h-4 text-[#173F32]" />
                    Published
                  </span>
                  {status === 'published' && <Check className="w-4 h-4 text-[#173F32]" />}
                </div>
                <p className="text-xs text-[#454D43] mt-1">
                  Visible to customers on the MK Traders store right away.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setStatus('draft')}
                className={`p-4 rounded-xl border text-left transition-all cursor-pointer ${
                  status === 'draft'
                    ? 'border-[#173F32] bg-[#EDF3EF] ring-1 ring-[#173F32]'
                    : 'border-[#D4CBB9] bg-[#FAF8F4] hover:border-[#173F32]/60'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-[#141914] inline-flex items-center gap-1.5">
                    <Save className="w-4 h-4 text-[#7A591E]" />
                    Draft
                  </span>
                  {status === 'draft' && <Check className="w-4 h-4 text-[#173F32]" />}
                </div>
                <p className="text-xs text-[#454D43] mt-1">
                  Saved privately in your admin panel. Photos are optional for drafts; publishing requires at least one real product photo.
                </p>
              </button>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="pt-5 border-t border-[#EFEAE0] flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
            <button
              type="button"
              disabled={saving}
              onClick={handleCancelClick}
              className="h-12 px-5 rounded-xl border border-[#CFC6B4] bg-white hover:border-[#173F32] text-[#141914] text-sm font-bold cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <button
                type="button"
                disabled={saving || uploadingSlot !== null}
                onClick={() => void handleSubmitWithStatus('draft')}
                className="h-12 px-5 rounded-xl border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-sm font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                <span>{saving && status === 'draft' ? 'Saving Draft...' : 'Save as Draft'}</span>
              </button>

              <button
                type="button"
                disabled={saving || uploadingSlot !== null}
                onClick={() => void handleSubmitWithStatus('published')}
                className="h-12 px-6 rounded-xl bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 shadow-sm"
              >
                <Send className="w-4 h-4 text-[#F0D89B]" />
                <span>
                  {saving && status === 'published'
                    ? 'Publishing...'
                    : mode === 'edit' && initialProduct.status === 'published'
                    ? 'Save & Publish'
                    : 'Publish Product'}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>

      {/* Store Photo Library Picker Modal */}
      {librarySlotIdx !== null && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-[#DFD7C8] max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-5 py-4 bg-[#FAF8F4] border-b border-[#DFD7C8] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#141914]">
                  Choose Photo for {IMAGE_SLOT_LABELS[librarySlotIdx]}
                </h3>
                <p className="text-xs text-[#454D43]">
                  Tap any store photo below to place it in this slot.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLibrarySlotIdx(null)}
                aria-label="Close photo library"
                className="w-9 h-9 rounded-lg border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 gap-3">
              {photoLibrary.map((asset) => (
                <button
                  key={asset.src}
                  type="button"
                  onClick={() => handleSelectPhotoLibraryImage(asset)}
                  className="group rounded-xl border border-[#DFD7C8] hover:border-[#173F32] bg-[#FAF8F4] overflow-hidden text-left transition-all cursor-pointer"
                >
                  <div className="aspect-square w-full bg-[#F3EFE6] overflow-hidden">
                    <ResilientImage
                      src={asset.src}
                      alt={asset.label}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                    />
                  </div>
                  <p className="p-2.5 text-xs font-semibold text-[#141914] line-clamp-2">
                    {asset.label}
                  </p>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

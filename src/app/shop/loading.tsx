export default function ShopLoading() {
  return (
    <div className="min-h-[60vh] bg-[#F8F6F1] flex items-center justify-center px-4 py-20">
      <div className="flex flex-col items-center gap-3 text-center">
        <div
          className="w-9 h-9 rounded-full border-2 border-[#DED7C8] border-t-[#173F32] animate-spin"
          aria-hidden="true"
        />
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#173F32]">
          Loading MK Traders Catalog
        </p>
      </div>
    </div>
  );
}

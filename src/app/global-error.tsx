'use client';

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body className="antialiased bg-[#F8F6F1] text-[#141914] min-h-screen flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-[#DED7C8] rounded-lg p-8 text-center">
          <h1 className="text-2xl font-semibold text-[#173F32] mb-2">
            Something went wrong
          </h1>
          <p className="text-sm text-[#2E352D] mb-6">
            An unexpected error interrupted loading MK Traders. Please try again.
          </p>
          <button
            type="button"
            onClick={() => reset()}
            className="px-5 py-2.5 bg-[#173F32] text-white text-xs font-semibold rounded-md hover:bg-[#102B24] cursor-pointer"
          >
            Reload Page
          </button>
        </div>
      </body>
    </html>
  );
}

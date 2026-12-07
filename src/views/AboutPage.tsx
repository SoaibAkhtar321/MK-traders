'use client';

import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import {
  RevealBlock,
  RevealImageMask,
  StaggerContainer,
  StaggerItem,
  TactileButton,
} from '../components/MotionPrimitives';
import { ResilientImage } from '../components/ResilientImage';
import { SeoHead } from '../components/SeoHead';
import { BUSINESS_CONFIG } from '../config/business';
import { useStore } from '../context/StoreContext';
import { ASSETS, CATEGORIES } from '../data/categories';

export function AboutPage() {
  const { openQuoteModal } = useStore();

  return (
    <>
      <SeoHead
        title="About MK Traders – Indian Wholesale & International Trading House"
        description="Learn about MK Traders, an Indian B2B trading supplier dealing in graded Basmati rice, natural honey, Indian spices and masala, and handcrafted solid brass utensils."
        path="/about"
        breadcrumbs={[
          { name: 'Home', path: '/' },
          { name: 'About Us', path: '/about' },
        ]}
      />

      {/* Dark Evergreen Editorial Hero */}
      <section className="bg-[#102B24] text-[#F6F1E7] border-b border-[#C4A46A]/25">
        <div className="mk-container py-16 lg:py-22">
          <nav aria-label="Breadcrumb" className="text-xs text-[#EAF1EC] mb-5 flex items-center gap-2">
            <Link href="/" className="hover:text-[#F0D89B]">Home</Link>
            <span aria-hidden="true">/</span>
            <span className="text-[#F6F1E7]">About MK Traders</span>
          </nav>

          <RevealBlock className="max-w-3xl">
            <p className="eyebrow-label text-[#F0D89B] mb-3">
              About {BUSINESS_CONFIG.brandName}
            </p>
            <h1 className="font-serif text-4xl sm:text-5xl lg:text-[3.4rem] font-semibold text-white leading-[1.08] mb-5">
              An Indian Trading House Focused on Quality Supply &amp; Long-Term Trade Trust.
            </h1>
            <p className="text-base text-[#F8F5EE] leading-relaxed">
              MK Traders supplies six core Indian product divisions—Rice &amp; Grains, Natural Honey, Spices &amp; Masala, Clothing, Copper &amp; Brass Utensils, and Gate Hardware &amp; Fittings—serving domestic retail customers, wholesalers, bulk buyers, and international importers.
            </p>
          </RevealBlock>
        </div>
      </section>

      {/* Business Positioning & Sourcing Capabilities */}
      <section className="py-16 lg:py-24 bg-[#F6F1E7] border-b border-[#DED6C6]">
        <div className="mk-container grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
          <RevealBlock className="lg:col-span-6 space-y-6">
            <p className="eyebrow-label text-[#6B4C1A]">Business Positioning</p>
            <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-[#252821] leading-tight">
              Disciplined Sourcing Across Six Indian Supply Divisions
            </h2>
            <p className="text-sm sm:text-base text-[#262D25] leading-relaxed">
              Reliable wholesale and export trading begins with clear specification alignment. Across our six established Indian product categories, MK Traders prioritizes consistent lot grading, moisture-safe and export-ready packaging, and straightforward buyer communication.
            </p>
            <p className="text-sm sm:text-base text-[#262D25] leading-relaxed">
              Operating from our registered headquarters in Rampur, Uttar Pradesh, our team coordinates pan-India retail parcels, regional wholesale stock replenishment, and port-ready export consignments with GST-compliant documentation.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-5 border-t border-[#DED6C6]">
              <div>
                <h3 className="font-serif text-xl font-semibold text-[#173F32] mb-1.5">
                  Domestic Trade Network
                </h3>
                <p className="text-sm text-[#262D25] leading-relaxed">
                  Fulfilling retail stores, regional wholesalers, hospitality groups, and institutional buyers across India.
                </p>
              </div>
              <div>
                <h3 className="font-serif text-xl font-semibold text-[#173F32] mb-1.5">
                  International Export Desk
                </h3>
                <p className="text-sm text-[#262D25] leading-relaxed">
                  Preparing buyer-aligned export packing, container/LCL quotations, and documentation review for overseas importers.
                </p>
              </div>
            </div>
          </RevealBlock>

          <div className="lg:col-span-6">
            <RevealImageMask className="border border-[#DED6C6]">
              <div className="aspect-[4/3]">
                <ResilientImage
                  src={ASSETS.hero}
                  alt="MK Traders portfolio of aged Indian Basmati rice in a hammered brass bowl, raw honey jar, and whole spices"
                  fallbackLabel="MK Traders Portfolio"
                  className="w-full h-full object-cover"
                />
              </div>
            </RevealImageMask>
          </div>
        </div>
      </section>

      {/* Four Divisions Overview */}
      <section className="py-16 lg:py-22 bg-white border-b border-[#DED6C6]">
        <div className="mk-container">
          <RevealBlock className="mb-10">
            <p className="eyebrow-label text-[#8C4A2F] mb-2">Supply Divisions</p>
            <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-[#252821]">
              Core Product Capabilities
            </h2>
          </RevealBlock>

          <StaggerContainer className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {CATEGORIES.map((cat, idx) => (
              <StaggerItem
                key={cat.slug}
                className="p-7 bg-[#F6F1E7] border border-[#DED6C6] flex flex-col justify-between"
              >
                <div>
                  <span className="eyebrow-label text-[#6B4C1A] block mb-2">
                    0{idx + 1} · {cat.shortName}
                  </span>
                  <h3 className="font-serif text-2xl font-semibold text-[#252821] mb-2.5">
                    {cat.name}
                  </h3>
                  <p className="text-sm text-[#262D25] leading-relaxed mb-5">
                    {cat.introParagraph}
                  </p>
                </div>
                <Link
                  href={`/category/${cat.slug}`}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#173F32] hover:underline"
                >
                  <span>Explore {cat.name}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </StaggerItem>
            ))}
          </StaggerContainer>
        </div>
      </section>

      {/* Editable Company Profile (No Fabricated Credentials) */}
      <section className="py-16 lg:py-22 bg-[#173F32] text-[#F6F1E7]">
        <div className="mk-container grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          <RevealBlock className="lg:col-span-5 space-y-4">
            <p className="eyebrow-label text-[#F0D89B]">Registered Business Profile</p>
            <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-white leading-tight">
              Company Credentials &amp; Trade Registrations
            </h2>
            <p className="text-sm text-[#F8F5EE] leading-relaxed">
              Verified MK Traders statutory registration numbers and registered office details in Rampur, Uttar Pradesh, India.
            </p>
            <div className="pt-3 flex flex-wrap gap-3">
              <TactileButton
                type="button"
                onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
                className="px-6 py-3 bg-[#C4A46A] text-[#102B24] text-xs font-semibold hover:bg-[#DFC690] transition-colors cursor-pointer"
              >
                Request Bulk Quotation
              </TactileButton>
              <Link
                href="/contact"
                className="px-5 py-3 border border-[#F6F1E7]/35 text-white text-xs font-semibold hover:bg-[#102B24] transition-colors"
              >
                Contact Trade Desk
              </Link>
            </div>
          </RevealBlock>

          <RevealBlock delay={0.1} className="lg:col-span-7 bg-[#102B24] border border-[#C4A46A]/30 overflow-x-auto min-w-0">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <tbody className="divide-y divide-[#F6F1E7]/12">
                <tr>
                  <th className="py-3.5 px-4 sm:py-4 sm:px-5 font-medium text-[#F0D89B] w-2/5 align-top">Legal Entity Name</th>
                  <td className="py-3.5 px-4 sm:py-4 sm:px-5 text-[#F8F5EE] break-words">{BUSINESS_CONFIG.legalNamePlaceholder}</td>
                </tr>
                <tr>
                  <th className="py-3.5 px-4 sm:py-4 sm:px-5 font-medium text-[#F0D89B] align-top">Registered Office</th>
                  <td className="py-3.5 px-4 sm:py-4 sm:px-5 text-[#F8F5EE] break-words">{BUSINESS_CONFIG.addressPlaceholder}</td>
                </tr>
                <tr>
                  <th className="py-3.5 px-4 sm:py-4 sm:px-5 font-medium text-[#F0D89B] align-top">GSTIN</th>
                  <td className="py-3.5 px-4 sm:py-4 sm:px-5 text-[#F8F5EE] font-mono break-all">{BUSINESS_CONFIG.credentialsPlaceholders.gstin}</td>
                </tr>
                <tr>
                  <th className="py-3.5 px-4 sm:py-4 sm:px-5 font-medium text-[#F0D89B] align-top">Import Export Code (IEC)</th>
                  <td className="py-3.5 px-4 sm:py-4 sm:px-5 text-[#F8F5EE] font-mono break-all">{BUSINESS_CONFIG.credentialsPlaceholders.iec}</td>
                </tr>
                <tr>
                  <th className="py-3.5 px-4 sm:py-4 sm:px-5 font-medium text-[#F0D89B] align-top">Udyam Registration (MSME)</th>
                  <td className="py-3.5 px-4 sm:py-4 sm:px-5 text-[#F8F5EE] font-mono break-all">{BUSINESS_CONFIG.credentialsPlaceholders.msme}</td>
                </tr>
                {!BUSINESS_CONFIG.credentialsPlaceholders.fssai.includes('[Insert') && (
                  <tr>
                    <th className="py-3.5 px-4 sm:py-4 sm:px-5 font-medium text-[#F0D89B] align-top">FSSAI Registration</th>
                    <td className="py-3.5 px-4 sm:py-4 sm:px-5 text-[#F8F5EE] font-mono break-all">{BUSINESS_CONFIG.credentialsPlaceholders.fssai}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </RevealBlock>
        </div>
      </section>
    </>
  );
}

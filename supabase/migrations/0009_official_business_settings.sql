-- =============================================================================
-- MK Traders — Migration 0009
-- Seed Verified Official Business Details (GSTIN, IEC, Udyam, Address, Contact)
-- =============================================================================

insert into public.business_settings (
  id,
  brand_name,
  phone_number,
  whatsapp_number,
  sales_email,
  export_email,
  address,
  business_hours,
  tax_config,
  updated_at
)
values (
  'default',
  'MK Traders',
  '+91 80573 84418',
  '+91 80573 84418',
  'mktrader8057@gmail.com',
  'mktrader8057@gmail.com',
  'House No. 286, Village Lalpur Kalan, Tehsil Tanda, District Rampur, Uttar Pradesh – 244927, India',
  'Monday – Saturday, 09:30 AM – 06:30 PM IST',
  jsonb_build_object(
    'gstPercent', 5,
    'legalName', 'M.K. Traders (Proprietor: Khalid Hasan)',
    'gstin', '09AEOPH3299C2Z8',
    'iec', 'AEOPH3299C',
    'udyam', 'UDYAM-UP-63-0020123'
  ),
  now()
)
on conflict (id) do update set
  brand_name = excluded.brand_name,
  phone_number = excluded.phone_number,
  whatsapp_number = excluded.whatsapp_number,
  sales_email = excluded.sales_email,
  export_email = excluded.export_email,
  address = excluded.address,
  business_hours = excluded.business_hours,
  tax_config = coalesce(public.business_settings.tax_config, '{}'::jsonb) || excluded.tax_config,
  updated_at = now();

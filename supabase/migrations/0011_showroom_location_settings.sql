-- =============================================================================
-- MK Traders — Migration 0011
-- Add Showroom Location Coordinates & Label to public.business_settings
-- =============================================================================

alter table public.business_settings
  add column if not exists showroom_label text not null default 'MK Traders Showroom',
  add column if not exists showroom_latitude double precision not null default 28.9055750,
  add column if not exists showroom_longitude double precision not null default 79.0057781;

update public.business_settings
set
  showroom_label = coalesce(nullif(trim(showroom_label), ''), 'MK Traders Showroom'),
  showroom_latitude = coalesce(showroom_latitude, 28.9055750),
  showroom_longitude = coalesce(showroom_longitude, 79.0057781),
  updated_at = now()
where id = 'default';

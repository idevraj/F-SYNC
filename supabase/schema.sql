-- ============================================================================
-- F-SYNC — Supabase Database & Storage Setup (Free-Tier Optimized)
-- Run this entire script in the Supabase Dashboard -> SQL Editor.
-- ============================================================================

-- 1. Enable UUID helper if not already enabled
create extension if not exists pgcrypto;

-- 2. Create the transfers table
create table if not exists public.transfers (
  id uuid primary key default gen_random_uuid(),
  code varchar(4) not null unique check (code ~ '^[0-9]{4}$'),
  file_name text not null,
  file_size bigint not null check (file_size > 0 and file_size <= 52428800), -- 50 MB max (Free Tier safe)
  mime_type text not null default 'application/octet-stream',
  storage_path text not null,
  delete_token text not null,
  uploaded boolean not null default false,
  download_count integer not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '10 minutes')
);

create index if not exists transfers_expires_at_idx
  on public.transfers (expires_at);

create index if not exists transfers_code_uploaded_idx
  on public.transfers (code, uploaded);

-- 3. Lock down RLS so anonymous browser clients CANNOT list or enumerate codes.
--    All reads/writes happen server-side via Next.js API routes using the Service Role key.
alter table public.transfers enable row level security;

-- 4. Create private Storage bucket for temporary file transfers (50 MB object limit)
insert into storage.buckets (id, name, public, file_size_limit)
values ('fsync-files', 'fsync-files', false, 52428800)
on conflict (id) do update
  set public = false,
      file_size_limit = 52428800;

-- ============================================================================
-- 5. OPTIONAL (Recommended): 1-Minute Auto-Cleanup via pg_cron + pg_net
--    Supabase Free Tier includes pg_cron & pg_net.
--    This invokes your Vercel /api/cron/cleanup endpoint every 1 minute
--    so expired files are purged from Storage + Postgres even with zero traffic.
--
--    Replace YOUR_VERCEL_DOMAIN and YOUR_CRON_SECRET below, then run:
-- ============================================================================
-- create extension if not exists pg_cron;
-- create extension if not exists pg_net;
--
-- select cron.schedule(
--   'fsync-cleanup-every-minute',
--   '* * * * *',
--   $$
--   select
--     net.http_get(
--       url := 'https://YOUR_VERCEL_DOMAIN.vercel.app/api/cron/cleanup',
--       headers := jsonb_build_object(
--         'Authorization', 'Bearer YOUR_CRON_SECRET'
--       )
--     );
--   $$
-- );

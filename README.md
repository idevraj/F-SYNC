# F-SYNC — Ephemeral 4-Digit File Transfer

F-SYNC lets you send files from one device to another using only a **4-digit code** with a **10-minute self-destruct timer**. After 10 minutes, files are automatically removed from both Supabase Storage and Postgres so your project stays well within the **Supabase Free Tier**.

## Architecture (Free-Tier & Vercel Ready)

- **Direct Signed Uploads**: Files upload directly from the browser to Supabase Storage via `createSignedUploadUrl`, bypassing Vercel's 4.5 MB serverless body limit (supports up to **50 MB** per file on Supabase Free Tier).
- **Locked-Down RLS**: `public.transfers` has Row Level Security enabled with no public policies — anonymous users cannot enumerate active 4-digit codes.
- **3-Layer 10-Minute Auto-Cleanup**:
  1. **Opportunistic cleanup** runs on transfer creation and code lookups.
  2. **1-minute `pg_cron` + `pg_net` job** (included in `supabase/schema.sql`) triggers `/api/cron/cleanup` every minute even when nobody visits the app.
  3. **Vercel Cron** (`vercel.json`) runs a daily safety sweep (`/api/cron/cleanup`) on Vercel Hobby.

## Setup

### 1. Supabase Setup
1. Create a free project at [supabase.com](https://supabase.com).
2. Open **SQL Editor** and run the contents of [`supabase/schema.sql`](supabase/schema.sql).
3. Copy your **Project URL** and **`service_role` key** from **Project Settings → API**.

### 2. Local Development
1. Copy `.env.example` to `.env.local`:
   ```bash
   cp .env.example .env.local
   ```
2. Fill in `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `CRON_SECRET`.
3. Run the dev server:
   ```bash
   npm run dev
   ```

### 3. Deploy to Vercel
1. Push this repository to GitHub/GitLab/Bitbucket and import it into [Vercel](https://vercel.com).
2. Add the 3 environment variables (`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`) in **Vercel → Project Settings → Environment Variables**.
3. Deploy! Once deployed, copy your Vercel URL into the `pg_cron` snippet at the bottom of `supabase/schema.sql` and run it in Supabase SQL Editor for 1-minute autonomous database/storage cleanup.

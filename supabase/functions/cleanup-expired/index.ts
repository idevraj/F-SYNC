// Optional Supabase Edge Function for autonomous expired-transfer cleanup.
// Deploy with: supabase functions deploy cleanup-expired
// Schedule via pg_cron in Supabase Dashboard -> SQL Editor if preferred over Vercel Cron.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const BUCKET = "fsync-files";

Deno.serve(async (req: Request) => {
  const cronSecret = Deno.env.get("CRON_SECRET");
  if (cronSecret) {
    const authHeader = req.headers.get("Authorization");
    if (authHeader !== `Bearer ${cronSecret}`) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });

  const nowIso = new Date().toISOString();
  const { data: expired, error: fetchError } = await supabase
    .from("transfers")
    .select("id, storage_path")
    .lte("expires_at", nowIso)
    .limit(100);

  if (fetchError) {
    return new Response(JSON.stringify({ error: fetchError.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (!expired || expired.length === 0) {
    return new Response(JSON.stringify({ deleted: 0 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const paths = expired
    .flatMap((row) => {
      const sp = row.storage_path || "";
      if (!sp || sp.startsWith("p2p:") || sp.startsWith("r2:")) return [];
      if (!sp.startsWith("manifest:")) return [sp];
      try {
        const parsed = JSON.parse(sp.slice("manifest:".length));
        return Array.isArray(parsed)
          ? parsed.map((item) => String(item?.storagePath || "")).filter(Boolean)
          : [];
      } catch {
        return [];
      }
    })
    .filter(Boolean);
  if (paths.length > 0) {
    await supabase.storage.from(BUCKET).remove(paths);
  }

  const ids = expired.map((row) => row.id);
  const { error: deleteError } = await supabase
    .from("transfers")
    .delete()
    .in("id", ids);

  if (deleteError) {
    return new Response(JSON.stringify({ error: deleteError.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ deleted: ids.length }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});

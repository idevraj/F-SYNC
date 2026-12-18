import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let browserClient: SupabaseClient | null = null;
let realtimeWarmAttempted = false;

export function getSupabaseBrowser(): SupabaseClient {
  if (browserClient) return browserClient;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY for live stream signaling."
    );
  }

  browserClient = createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    realtime: {
      params: {
        eventsPerSecond: 40,
      },
    },
  });

  return browserClient;
}

/**
 * Opens the Supabase Realtime WebSocket in the background before the user
 * locks a session or finishes entering a 4-digit code.
 */
export function warmSupabaseRealtime(): void {
  if (typeof window === "undefined" || realtimeWarmAttempted) return;
  realtimeWarmAttempted = true;
  try {
    const client = getSupabaseBrowser();
    client.realtime.connect();
  } catch {
    // Allow normal flow to surface configuration errors if missing env vars
  }
}

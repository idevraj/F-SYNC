import { NextResponse } from "next/server";
import { SupabaseConfigError } from "./supabase-admin";

export function handleApiError(error: unknown, fallbackMessage: string) {
  if (error instanceof SupabaseConfigError) {
    return NextResponse.json(
      {
        error:
          "Supabase is not configured yet. Add NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in your environment variables.",
      },
      { status: 503 }
    );
  }

  console.error("[F-SYNC API Error]", error);
  return NextResponse.json({ error: fallbackMessage }, { status: 500 });
}

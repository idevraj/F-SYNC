import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/api-response";
import { cleanupExpiredTransfers, sweepOrphanedStorageObjects } from "@/lib/cleanup";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    if (cronSecret) {
      const authHeader = request.headers.get("authorization");
      if (authHeader !== `Bearer ${cronSecret}`) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
    }

    const supabase = getSupabaseAdmin();
    let totalDeleted = 0;

    for (let batch = 0; batch < 10; batch++) {
      const deleted = await cleanupExpiredTransfers(supabase, 500);
      totalDeleted += deleted;
      if (deleted < 500) break;
    }

    const orphansRemoved = await sweepOrphanedStorageObjects(supabase, 15);

    return NextResponse.json({
      ok: true,
      deleted: totalDeleted,
      orphansRemoved,
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    return handleApiError(error, "Cleanup cron failed.");
  }
}

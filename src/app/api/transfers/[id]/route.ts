import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/api-response";
import { deleteTransferRecord } from "@/lib/cleanup";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

interface DeleteBody {
  deleteToken?: unknown;
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    if (!id) {
      return NextResponse.json({ error: "Missing transfer id." }, { status: 400 });
    }

    const body = (await request.json().catch(() => null)) as DeleteBody | null;
    const token =
      (typeof body?.deleteToken === "string" && body.deleteToken) ||
      request.headers.get("x-delete-token") ||
      "";

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from("transfers")
      .select("id, storage_path, delete_token, expires_at")
      .eq("id", id)
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (!data) {
      return NextResponse.json({ deleted: true });
    }

    const isExpired = new Date(data.expires_at).getTime() <= Date.now();
    const isAuthorized = Boolean(token && token === data.delete_token);

    if (!isExpired && !isAuthorized) {
      return NextResponse.json({ error: "Unauthorized delete request." }, { status: 403 });
    }

    const deleted = await deleteTransferRecord(supabase, data.id, data.storage_path);
    if (!deleted) {
      return NextResponse.json(
        { error: "Could not remove file from storage; cleanup will retry." },
        { status: 500 }
      );
    }
    return NextResponse.json({ deleted: true });
  } catch (error) {
    return handleApiError(error, "Could not delete transfer.");
  }
}

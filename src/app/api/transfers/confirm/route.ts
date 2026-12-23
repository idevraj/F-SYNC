import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/api-response";
import { clampExpiryMinutes } from "@/lib/constants";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

interface ConfirmBody {
  id?: unknown;
  deleteToken?: unknown;
  expiryMinutes?: unknown;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as ConfirmBody | null;
    if (
      !body ||
      typeof body.id !== "string" ||
      typeof body.deleteToken !== "string" ||
      !body.id ||
      !body.deleteToken
    ) {
      return NextResponse.json({ error: "Missing transfer confirmation details." }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const expiryMinutes = clampExpiryMinutes(body.expiryMinutes);
    const freshExpiry = new Date(Date.now() + expiryMinutes * 60_000).toISOString();

    const { data, error } = await supabase
      .from("transfers")
      .update({
        uploaded: true,
        expires_at: freshExpiry,
      })
      .eq("id", body.id)
      .eq("delete_token", body.deleteToken)
      .select("id, code, file_name, file_size, mime_type, expires_at")
      .single();

    if (error || !data) {
      return NextResponse.json(
        { error: "Transfer session not found or already expired." },
        { status: 404 }
      );
    }

    return NextResponse.json({
      id: data.id,
      code: data.code,
      fileName: data.file_name,
      fileSize: data.file_size,
      mimeType: data.mime_type,
      expiresAt: data.expires_at,
    });
  } catch (error) {
    return handleApiError(error, "Could not confirm file upload.");
  }
}

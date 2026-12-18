import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/api-response";
import { EXPIRY_MS } from "@/lib/constants";
import {
  abortR2MultipartUpload,
  completeR2MultipartUpload,
} from "@/lib/r2-client";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  isR2TransferRow,
  parseR2Storage,
  serializeR2Storage,
} from "@/lib/transfer-manifest";

interface CompleteMultipartEntry {
  r2Key: string;
  uploadId: string;
  parts: Array<{ partNumber: number; etag: string }>;
}

interface AbortMultipartEntry {
  r2Key: string;
  uploadId: string;
}

interface R2CompleteBody {
  id?: unknown;
  deleteToken?: unknown;
  action?: unknown;
  multiparts?: unknown;
  aborts?: unknown;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as R2CompleteBody | null;
    if (
      !body ||
      typeof body.id !== "string" ||
      typeof body.deleteToken !== "string" ||
      !body.id ||
      !body.deleteToken
    ) {
      return NextResponse.json({ error: "Missing R2 transfer details." }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data: row, error: fetchError } = await supabase
      .from("transfers")
      .select("id, code, file_name, mime_type, storage_path, delete_token, expires_at")
      .eq("id", body.id)
      .eq("delete_token", body.deleteToken)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!row || !isR2TransferRow(row)) {
      return NextResponse.json(
        { error: "Transfer session not found or already expired." },
        { status: 404 }
      );
    }

    if (body.action === "abort-multipart" && Array.isArray(body.aborts)) {
      await Promise.all(
        (body.aborts as AbortMultipartEntry[])
          .filter((a) => a && typeof a.r2Key === "string" && typeof a.uploadId === "string")
          .map((a) => abortR2MultipartUpload(a.r2Key, a.uploadId).catch(() => {}))
      );
      return NextResponse.json({ aborted: true });
    }

    if (Array.isArray(body.multiparts) && body.multiparts.length > 0) {
      await Promise.all(
        (body.multiparts as CompleteMultipartEntry[]).map((mp) =>
          completeR2MultipartUpload(mp.r2Key, mp.uploadId, mp.parts)
        )
      );
    }

    const parsed = parseR2Storage(row.storage_path, row.file_name);
    const updatedStorage = serializeR2Storage(
      parsed.batchId,
      parsed.files.map((f) => ({
        fileName: f.name,
        fileSize: f.size,
        mimeType: f.mimeType,
        r2Key: f.r2Key,
      })),
      true
    );

    const freshExpiry = new Date(Date.now() + EXPIRY_MS).toISOString();
    const { data: updated, error: updateError } = await supabase
      .from("transfers")
      .update({
        storage_path: updatedStorage,
        expires_at: freshExpiry,
      })
      .eq("id", row.id)
      .eq("delete_token", body.deleteToken)
      .select("id, code, expires_at")
      .single();

    if (updateError || !updated) {
      throw updateError ?? new Error("Failed to mark R2 transfer ready.");
    }

    return NextResponse.json({
      id: updated.id,
      code: updated.code,
      ready: true,
      expiresAt: updated.expires_at,
    });
  } catch (error) {
    return handleApiError(error, "Could not finalize R2 upload.");
  }
}

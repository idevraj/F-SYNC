import { NextResponse, after } from "next/server";
import { handleApiError } from "@/lib/api-response";
import { cleanupExpiredTransfers, deleteTransferRecord } from "@/lib/cleanup";
import { STORAGE_BUCKET } from "@/lib/constants";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { createR2PresignedGetUrl } from "@/lib/r2-client";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  isLegacyP2PRow,
  isR2TransferRow,
  parseR2Storage,
  parseTransferFiles,
} from "@/lib/transfer-manifest";

interface LookupBody {
  code?: unknown;
}

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const limit = checkRateLimit(`lookup:${ip}`, 15, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many code attempts. Wait ${limit.retryAfterSec}s before trying again.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } }
      );
    }

    const body = (await request.json().catch(() => null)) as LookupBody | null;
    const code = typeof body?.code === "string" ? body.code.trim() : "";

    if (!/^\d{4}$/.test(code)) {
      return NextResponse.json({ error: "Enter a valid 4-digit numeric code." }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase
      .from("transfers")
      .select("id, code, file_name, file_size, mime_type, storage_path, expires_at, download_count")
      .eq("code", code)
      .eq("uploaded", true)
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (!data) {
      after(async () => {
        await cleanupExpiredTransfers(supabase).catch(() => {});
      });
      return NextResponse.json(
        { error: "Invalid / Expired Code" },
        { status: 404 }
      );
    }

    if (new Date(data.expires_at).getTime() <= Date.now()) {
      after(async () => {
        await deleteTransferRecord(supabase, data.id, data.storage_path).catch(() => {});
        await cleanupExpiredTransfers(supabase).catch(() => {});
      });
      return NextResponse.json(
        { error: "Invalid / Expired Code" },
        { status: 410 }
      );
    }

    after(async () => {
      await cleanupExpiredTransfers(supabase).catch(() => {});
    });

    if (isLegacyP2PRow(data)) {
      return NextResponse.json(
        { error: "Invalid / Expired Code" },
        { status: 410 }
      );
    }

    if (isR2TransferRow(data)) {
      const r2Meta = parseR2Storage(data.storage_path, data.file_name);
      const remainingSec = Math.max(
        60,
        Math.ceil((new Date(data.expires_at).getTime() - Date.now()) / 1000) + 60
      );

      const filesWithUrls = await Promise.all(
        r2Meta.files.map(async (f, index) => ({
          index,
          name: f.name,
          size: f.size,
          mimeType: f.mimeType,
          downloadUrl:
            r2Meta.ready && f.r2Key
              ? await createR2PresignedGetUrl(f.r2Key, f.name, remainingSec).catch(
                  () => undefined
                )
              : undefined,
        }))
      );

      return NextResponse.json({
        mode: "r2",
        code: data.code,
        expiresAt: r2Meta.ready ? data.expires_at : null,
        totalSize: r2Meta.totalSize,
        ready: r2Meta.ready,
        files: filesWithUrls,
      });
    }

    const parsedFiles = parseTransferFiles(data);
    // Pre-sign download links right upon verified code unlock to eliminate click-to-download API latency
    const remainingSec = Math.max(
      60,
      Math.ceil((new Date(data.expires_at).getTime() - Date.now()) / 1000) + 60
    );
    const signedResults = await Promise.all(
      parsedFiles.map((file) =>
        supabase.storage
          .from(STORAGE_BUCKET)
          .createSignedUrl(file.storagePath, remainingSec, {
            download: file.name,
          })
          .catch(() => ({ data: null, error: null }))
      )
    );

    return NextResponse.json({
      mode: "cloud",
      code: data.code,
      fileName: data.file_name,
      fileSize: data.file_size,
      mimeType: data.mime_type,
      expiresAt: data.expires_at,
      downloadCount: data.download_count,
      files: parsedFiles.map((f, index) => ({
        index,
        fileName: f.name,
        fileSize: f.size,
        mimeType: f.mimeType,
        downloadUrl: signedResults[index]?.data?.signedUrl ?? undefined,
      })),
    });
  } catch (error) {
    return handleApiError(error, "Could not look up 4-digit code.");
  }
}

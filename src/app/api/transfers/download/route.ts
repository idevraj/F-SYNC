import { NextResponse, after } from "next/server";
import { handleApiError } from "@/lib/api-response";
import { deleteTransferRecord } from "@/lib/cleanup";
import { STORAGE_BUCKET } from "@/lib/constants";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { parseTransferFiles } from "@/lib/transfer-manifest";

interface DownloadBody {
  code?: unknown;
  trackOnly?: unknown;
}

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const limit = checkRateLimit(`download:${ip}`, 30, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Download rate limit reached. Try again in ${limit.retryAfterSec}s.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } }
      );
    }

    const body = (await request.json().catch(() => null)) as DownloadBody | null;
    const code = typeof body?.code === "string" ? body.code.trim() : "";

    if (!/^\d{4}$/.test(code)) {
      return NextResponse.json({ error: "Enter a valid 4-digit numeric code." }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from("transfers")
      .select("id, file_name, file_size, mime_type, storage_path, expires_at, download_count")
      .eq("code", code)
      .eq("uploaded", true)
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (!data) {
      return NextResponse.json(
        { error: "File not found or already deleted." },
        { status: 404 }
      );
    }

    if (new Date(data.expires_at).getTime() <= Date.now()) {
      await deleteTransferRecord(supabase, data.id, data.storage_path);
      return NextResponse.json(
        { error: "This transfer has expired and was automatically deleted." },
        { status: 410 }
      );
    }

    const nextCount = (data.download_count ?? 0) + 1;
    after(async () => {
      await supabase
        .from("transfers")
        .update({ download_count: nextCount })
        .eq("id", data.id);
    });

    if (body?.trackOnly === true) {
      return NextResponse.json({
        downloadCount: nextCount,
        expiresAt: data.expires_at,
      });
    }

    const parsedFiles = parseTransferFiles(data);

    const signedResults = await Promise.all(
      parsedFiles.map((file) =>
        supabase.storage.from(STORAGE_BUCKET).createSignedUrl(file.storagePath, 120, {
          download: file.name,
        })
      )
    );

    const downloadFiles = [];
    for (let i = 0; i < parsedFiles.length; i++) {
      const signed = signedResults[i];
      if (signed.error || !signed.data?.signedUrl) {
        throw signed.error ?? new Error("Failed to generate signed download link.");
      }
      downloadFiles.push({
        index: i,
        fileName: parsedFiles[i].name,
        fileSize: parsedFiles[i].size,
        mimeType: parsedFiles[i].mimeType,
        downloadUrl: signed.data.signedUrl,
      });
    }

    return NextResponse.json({
      downloadUrl: downloadFiles[0].downloadUrl,
      fileName: data.file_name,
      fileSize: data.file_size,
      expiresAt: data.expires_at,
      downloadCount: nextCount,
      files: downloadFiles,
    });
  } catch (error) {
    return handleApiError(error, "Could not prepare file download.");
  }
}

import crypto from "node:crypto";
import { NextResponse, after } from "next/server";
import { handleApiError } from "@/lib/api-response";
import { cleanupExpiredTransfers, sanitizeFileName } from "@/lib/cleanup";
import { EXPIRY_MS, MAX_FILE_SIZE_BYTES, STORAGE_BUCKET, formatBytes } from "@/lib/constants";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

interface InitBody {
  fileName?: unknown;
  fileSize?: unknown;
  mimeType?: unknown;
}

function generateFourDigitCode(): string {
  return crypto.randomInt(0, 10000).toString().padStart(4, "0");
}

function toAsciiStorageKey(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9._-]/g, "_");
  return clean.slice(0, 120) || "file";
}

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const limit = checkRateLimit(`init:${ip}`, 20, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Too many uploads started. Try again in ${limit.retryAfterSec}s.` },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } }
      );
    }

    const body = (await request.json().catch(() => null)) as InitBody | null;
    if (!body || typeof body.fileName !== "string" || typeof body.fileSize !== "number") {
      return NextResponse.json({ error: "Invalid upload metadata." }, { status: 400 });
    }

    const fileName = sanitizeFileName(body.fileName);
    const fileSize = Math.floor(body.fileSize);
    const mimeType =
      typeof body.mimeType === "string" && body.mimeType.trim()
        ? body.mimeType.trim().slice(0, 120)
        : "application/octet-stream";

    if (!Number.isFinite(fileSize) || fileSize <= 0) {
      return NextResponse.json({ error: "File cannot be empty." }, { status: 400 });
    }

    if (fileSize > MAX_FILE_SIZE_BYTES) {
      return NextResponse.json(
        { error: `File exceeds the ${formatBytes(MAX_FILE_SIZE_BYTES)} free-tier limit.` },
        { status: 413 }
      );
    }

    const supabase = getSupabaseAdmin();
    const deleteToken = crypto.randomBytes(24).toString("hex");
    const expiresAt = new Date(Date.now() + EXPIRY_MS).toISOString();
    const storagePath = `${crypto.randomUUID()}/${toAsciiStorageKey(fileName)}`;

    const insertRow = async () => {
      let cleanedOnCollision = false;
      for (let attempt = 0; attempt < 25; attempt++) {
        const code = generateFourDigitCode();
        const { data, error } = await supabase
          .from("transfers")
          .insert({
            code,
            file_name: fileName,
            file_size: fileSize,
            mime_type: mimeType,
            storage_path: storagePath,
            delete_token: deleteToken,
            uploaded: false,
            expires_at: expiresAt,
          })
          .select("id, code, storage_path, expires_at")
          .single();

        if (!error && data) {
          return data;
        }

        if (error?.code !== "23505") {
          throw error;
        }

        if (!cleanedOnCollision) {
          cleanedOnCollision = true;
          await cleanupExpiredTransfers(supabase);
        }
      }
      return null;
    };

    // Run DB insert and signed upload URL generation in parallel to cut startup latency
    const [inserted, signedResult] = await Promise.all([
      insertRow(),
      supabase.storage.from(STORAGE_BUCKET).createSignedUploadUrl(storagePath),
    ]);

    if (!inserted) {
      return NextResponse.json(
        { error: "All 4-digit transfer slots are temporarily busy. Please retry in a moment." },
        { status: 503 }
      );
    }

    const { data: signedData, error: signError } = signedResult;
    if (signError || !signedData) {
      await supabase.from("transfers").delete().eq("id", inserted.id);
      throw signError ?? new Error("Failed to create signed upload URL.");
    }

    // Run expired cleanup asynchronously after responding
    after(async () => {
      await cleanupExpiredTransfers(supabase).catch(() => {});
    });

    return NextResponse.json({
      id: inserted.id,
      code: inserted.code,
      signedUrl: signedData.signedUrl,
      token: signedData.token,
      path: signedData.path,
      deleteToken,
      expiresAt: inserted.expires_at,
    });
  } catch (error) {
    return handleApiError(error, "Could not initialize file transfer.");
  }
}

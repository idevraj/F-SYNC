import crypto from "node:crypto";
import { NextResponse, after } from "next/server";
import { handleApiError } from "@/lib/api-response";
import { cleanupExpiredTransfers, sanitizeFileName } from "@/lib/cleanup";
import {
  MAX_FILE_SIZE_BYTES,
  STORAGE_BUCKET,
  clampExpiryMinutes,
  formatBytes,
} from "@/lib/constants";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  MAX_R2_TRANSFER_BYTES,
  chooseR2PartSize,
  createR2PresignedPutUrl,
  initR2MultipartUpload,
} from "@/lib/r2-client";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  MAX_FILES_PER_TRANSFER,
  type ManifestFileEntry,
  serializeR2Storage,
  serializeTransferStorage,
} from "@/lib/transfer-manifest";

interface RawFileInput {
  fileName?: unknown;
  fileSize?: unknown;
  mimeType?: unknown;
}

interface InitBody extends RawFileInput {
  mode?: unknown;
  files?: unknown;
  expiryMinutes?: unknown;
}

function generateFourDigitCode(): string {
  return crypto.randomInt(0, 10000).toString().padStart(4, "0");
}

function toAsciiStorageKey(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9._-]/g, "_");
  return clean.slice(0, 110) || "file";
}

function parseInputFiles(body: InitBody | null): Array<{
  fileName: string;
  fileSize: number;
  mimeType: string;
}> | null {
  if (!body) return null;

  const rawList: RawFileInput[] = Array.isArray(body.files)
    ? (body.files as RawFileInput[])
    : typeof body.fileName === "string" && typeof body.fileSize === "number"
      ? [{ fileName: body.fileName, fileSize: body.fileSize, mimeType: body.mimeType }]
      : [];

  if (rawList.length === 0) return null;

  const normalized: Array<{ fileName: string; fileSize: number; mimeType: string }> = [];
  for (const item of rawList) {
    if (!item || typeof item.fileName !== "string" || typeof item.fileSize !== "number") {
      return null;
    }
    const fileName = sanitizeFileName(item.fileName);
    const fileSize = Math.floor(item.fileSize);
    const mimeType =
      typeof item.mimeType === "string" && item.mimeType.trim()
        ? item.mimeType.trim().slice(0, 120)
        : "application/octet-stream";

    normalized.push({ fileName, fileSize, mimeType });
  }

  return normalized;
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
    const isR2 = body?.mode === "r2";
    const files = parseInputFiles(body);

    if (!files || files.length === 0) {
      return NextResponse.json({ error: "Invalid upload metadata." }, { status: 400 });
    }

    if (files.length > MAX_FILES_PER_TRANSFER) {
      return NextResponse.json(
        { error: `You can share up to ${MAX_FILES_PER_TRANSFER} files under one code.` },
        { status: 400 }
      );
    }

    let totalSize = 0;
    for (const f of files) {
      if (!Number.isFinite(f.fileSize) || f.fileSize <= 0) {
        return NextResponse.json(
          { error: `File "${f.fileName}" cannot be empty.` },
          { status: 400 }
        );
      }
      totalSize += f.fileSize;
    }

    if (isR2 && totalSize > MAX_R2_TRANSFER_BYTES) {
      return NextResponse.json(
        { error: `Total size exceeds the ${formatBytes(MAX_R2_TRANSFER_BYTES)} limit.` },
        { status: 413 }
      );
    }

    if (!isR2 && totalSize > MAX_FILE_SIZE_BYTES) {
      return NextResponse.json(
        { error: `Total size exceeds the ${formatBytes(MAX_FILE_SIZE_BYTES)} free-tier limit.` },
        { status: 413 }
      );
    }

    const supabase = getSupabaseAdmin();
    const deleteToken = crypto.randomBytes(24).toString("hex");
    const expiryMinutes = clampExpiryMinutes(body?.expiryMinutes);
    // R2 uses a 2h upload-grace window during active upload; 10m timer starts only after r2-complete
    const r2UploadGraceMs = 2 * 60 * 60 * 1000;
    const expiresAt = new Date(
      Date.now() + (isR2 ? r2UploadGraceMs : expiryMinutes * 60_000)
    ).toISOString();
    const batchId = crypto.randomUUID();

    const entries: ManifestFileEntry[] = files.map((f, idx) => ({
      name: f.fileName,
      size: f.fileSize,
      mimeType: f.mimeType,
      storagePath: `${batchId}/${idx}-${toAsciiStorageKey(f.fileName)}`,
    }));

    const summaryName =
      entries.length === 1
        ? entries[0].name
        : `${entries.length} files (${entries[0].name})`;

    const insertRow = async (
      fileSizeValue: number,
      mimeTypeValue: string,
      storagePathValue: string,
      uploadedFlag: boolean
    ) => {
      let cleanedOnCollision = false;
      for (let attempt = 0; attempt < 25; attempt++) {
        const code = generateFourDigitCode();
        const { data, error } = await supabase
          .from("transfers")
          .insert({
            code,
            file_name: summaryName,
            file_size: fileSizeValue,
            mime_type: mimeTypeValue,
            storage_path: storagePathValue,
            delete_token: deleteToken,
            uploaded: uploadedFlag,
            expires_at: expiresAt,
          })
          .select("id, code, expires_at")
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

    if (isR2) {
      const r2Entries = entries.map((e) => ({
        fileName: e.name,
        fileSize: e.size,
        mimeType: e.mimeType,
        r2Key: e.storagePath,
      }));

      const [inserted, presignedUploads] = await Promise.all([
        insertRow(
          1,
          "application/x-fsync-r2",
          serializeR2Storage(batchId, r2Entries, false),
          true
        ),
        Promise.all(
          r2Entries.map(async (entry, index) => {
            const partSize = chooseR2PartSize(entry.fileSize);
            if (!partSize) {
              const uploadUrl = await createR2PresignedPutUrl(
                entry.r2Key,
                entry.mimeType
              );
              return {
                index,
                fileName: entry.fileName,
                fileSize: entry.fileSize,
                mimeType: entry.mimeType,
                r2Key: entry.r2Key,
                multipart: false,
                uploadUrl,
              };
            }
            const partCount = Math.ceil(entry.fileSize / partSize);
            const { uploadId, partUrls } = await initR2MultipartUpload(
              entry.r2Key,
              entry.mimeType,
              partCount
            );
            return {
              index,
              fileName: entry.fileName,
              fileSize: entry.fileSize,
              mimeType: entry.mimeType,
              r2Key: entry.r2Key,
              multipart: true,
              uploadId,
              partSize,
              partUrls,
            };
          })
        ),
      ]);

      if (!inserted) {
        return NextResponse.json(
          { error: "All 4-digit transfer slots are temporarily busy. Please retry in a moment." },
          { status: 503 }
        );
      }

      after(async () => {
        await cleanupExpiredTransfers(supabase).catch(() => {});
      });

      return NextResponse.json({
        id: inserted.id,
        code: inserted.code,
        mode: "r2",
        deleteToken,
        expiresAt: null,
        files: presignedUploads,
      });
    }

    const summaryMime =
      entries.length === 1 ? entries[0].mimeType : "application/x-fsync-bundle";
    const storageField = serializeTransferStorage(entries);

    const [inserted, signedResults] = await Promise.all([
      insertRow(totalSize, summaryMime, storageField, false),
      Promise.all(
        entries.map((entry) =>
          supabase.storage.from(STORAGE_BUCKET).createSignedUploadUrl(entry.storagePath)
        )
      ),
    ]);

    if (!inserted) {
      return NextResponse.json(
        { error: "All 4-digit transfer slots are temporarily busy. Please retry in a moment." },
        { status: 503 }
      );
    }

    const signedFiles = [];
    for (let i = 0; i < entries.length; i++) {
      const res = signedResults[i];
      if (res.error || !res.data) {
        await supabase.from("transfers").delete().eq("id", inserted.id);
        throw res.error ?? new Error("Failed to create signed upload URL.");
      }
      signedFiles.push({
        index: i,
        fileName: entries[i].name,
        fileSize: entries[i].size,
        mimeType: entries[i].mimeType,
        signedUrl: res.data.signedUrl,
        token: res.data.token,
        path: res.data.path,
      });
    }

    after(async () => {
      await cleanupExpiredTransfers(supabase).catch(() => {});
    });

    return NextResponse.json({
      id: inserted.id,
      code: inserted.code,
      mode: "cloud",
      signedUrl: signedFiles[0].signedUrl,
      token: signedFiles[0].token,
      path: signedFiles[0].path,
      files: signedFiles,
      deleteToken,
      expiresAt: inserted.expires_at,
    });
  } catch (error) {
    return handleApiError(error, "Could not initialize file transfer.");
  }
}

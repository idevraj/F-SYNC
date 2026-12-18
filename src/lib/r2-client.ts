import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export const MAX_R2_TRANSFER_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB Free-Tier guard
export const R2_SINGLE_PUT_MAX_BYTES = Math.floor(4.5 * 1024 * 1024 * 1024); // 4.5 GiB max single PUT
export const R2_MULTIPART_THRESHOLD_BYTES = 10 * 1024 * 1024; // 10 MiB+ uses parallel multipart chunks

export function chooseR2PartSize(fileSize: number): number | null {
  if (fileSize <= R2_MULTIPART_THRESHOLD_BYTES) return null;
  if (fileSize <= 128 * 1024 * 1024) return 5 * 1024 * 1024; // 5 MiB parts (R2 min) for max parallelism
  if (fileSize <= 1024 * 1024 * 1024) return 8 * 1024 * 1024; // 8 MiB parts up to 1 GiB
  return 16 * 1024 * 1024; // 16 MiB parts up to 10 GB
}

let cachedClient: S3Client | null = null;

export class R2ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "R2ConfigError";
  }
}

function getR2Config() {
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = process.env.R2_BUCKET_NAME?.trim();

  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    throw new R2ConfigError(
      "Cloudflare R2 environment variables are missing. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_BUCKET_NAME."
    );
  }

  return { accountId, accessKeyId, secretAccessKey, bucket };
}

function getR2Client(): { client: S3Client; bucket: string } {
  const cfg = getR2Config();
  if (!cachedClient) {
    cachedClient = new S3Client({
      region: "auto",
      endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });
  }
  return { client: cachedClient, bucket: cfg.bucket };
}

export async function createR2PresignedPutUrl(
  key: string,
  contentType: string,
  expiresInSec = 900
): Promise<string> {
  const { client, bucket } = getR2Client();
  const cmd = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    ContentType: contentType || "application/octet-stream",
  });
  return getSignedUrl(client, cmd, { expiresIn: expiresInSec });
}

export async function initR2MultipartUpload(
  key: string,
  contentType: string,
  partCount: number,
  expiresInSec = 3600
): Promise<{ uploadId: string; partUrls: string[] }> {
  const { client, bucket } = getR2Client();
  const createRes = await client.send(
    new CreateMultipartUploadCommand({
      Bucket: bucket,
      Key: key,
      ContentType: contentType || "application/octet-stream",
    })
  );

  if (!createRes.UploadId) {
    throw new Error("Could not initialize R2 multipart upload.");
  }

  const uploadId = createRes.UploadId;
  const partUrls = await Promise.all(
    Array.from({ length: partCount }, (_, idx) =>
      getSignedUrl(
        client,
        new UploadPartCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
          PartNumber: idx + 1,
        }),
        { expiresIn: expiresInSec }
      )
    )
  );

  return { uploadId, partUrls };
}

export async function completeR2MultipartUpload(
  key: string,
  uploadId: string,
  parts: Array<{ partNumber: number; etag: string }>
): Promise<void> {
  const { client, bucket } = getR2Client();
  await client.send(
    new CompleteMultipartUploadCommand({
      Bucket: bucket,
      Key: key,
      UploadId: uploadId,
      MultipartUpload: {
        Parts: parts
          .slice()
          .sort((a, b) => a.partNumber - b.partNumber)
          .map((p) => ({
            PartNumber: p.partNumber,
            ETag: p.etag,
          })),
      },
    })
  );
}

export async function abortR2MultipartUpload(
  key: string,
  uploadId: string
): Promise<void> {
  const { client, bucket } = getR2Client();
  await client.send(
    new AbortMultipartUploadCommand({
      Bucket: bucket,
      Key: key,
      UploadId: uploadId,
    })
  );
}

function buildContentDisposition(fileName: string): string {
  const asciiFallback = fileName.replace(/["\\\r\n]/g, "_").replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(fileName);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export async function createR2PresignedGetUrl(
  key: string,
  fileName: string,
  expiresInSec = 660
): Promise<string> {
  const { client, bucket } = getR2Client();
  const cmd = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
    ResponseContentDisposition: buildContentDisposition(fileName),
  });
  return getSignedUrl(client, cmd, { expiresIn: expiresInSec });
}

export async function deleteR2Objects(keys: string[]): Promise<boolean> {
  const cleanKeys = keys.filter(Boolean);
  if (cleanKeys.length === 0) return true;

  try {
    const { client, bucket } = getR2Client();
    for (let i = 0; i < cleanKeys.length; i += 1000) {
      const batch = cleanKeys.slice(i, i + 1000);
      const res = await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: batch.map((Key) => ({ Key })),
            Quiet: true,
          },
        })
      );
      if (res.Errors && res.Errors.length > 0) {
        console.error("[F-SYNC R2 Cleanup] Partial delete errors:", res.Errors);
        return false;
      }
    }
    return true;
  } catch (err) {
    console.error("[F-SYNC R2 Cleanup] Delete failed:", err);
    return false;
  }
}

export const MAX_FILES_PER_TRANSFER = 20;
const MANIFEST_PREFIX = "manifest:";
export const P2P_PREFIX = "p2p:";
export const R2_PREFIX = "r2:";

export interface ManifestFileEntry {
  name: string;
  size: number;
  mimeType: string;
  storagePath: string;
}

export interface TransferRowLike {
  file_name: string;
  file_size: number;
  mime_type: string;
  storage_path: string;
}

export function isR2TransferRow(
  row: Pick<TransferRowLike, "mime_type" | "storage_path">
): boolean {
  return (
    row.mime_type === "application/x-fsync-r2" ||
    row.storage_path.startsWith(R2_PREFIX)
  );
}

export function isLegacyP2PRow(
  row: Pick<TransferRowLike, "mime_type" | "storage_path">
): boolean {
  return (
    row.mime_type === "application/x-fsync-p2p" ||
    row.storage_path.startsWith(P2P_PREFIX)
  );
}

export interface R2ManifestFileEntry {
  name: string;
  size: number;
  mimeType: string;
  r2Key: string;
}

export function serializeR2Storage(
  batchId: string,
  entries: Array<{ fileName: string; fileSize: number; mimeType: string; r2Key: string }>,
  ready: boolean
): string {
  const files: R2ManifestFileEntry[] = entries.map((e) => ({
    name: e.fileName.slice(0, 140),
    size: e.fileSize,
    mimeType: e.mimeType || "application/octet-stream",
    r2Key: e.r2Key,
  }));
  const totalSize = entries.reduce((sum, e) => sum + e.fileSize, 0);
  return `${R2_PREFIX}${JSON.stringify({ id: batchId, totalSize, ready, files })}`;
}

export function parseR2Storage(
  storagePathField: string,
  fallbackName: string
): { batchId: string; totalSize: number; ready: boolean; files: R2ManifestFileEntry[] } {
  if (storagePathField.startsWith(R2_PREFIX)) {
    const raw = storagePathField.slice(R2_PREFIX.length);
    try {
      const parsed = JSON.parse(raw) as {
        id?: unknown;
        totalSize?: unknown;
        ready?: unknown;
        files?: unknown;
      };
      const files: R2ManifestFileEntry[] = Array.isArray(parsed.files)
        ? parsed.files.map((item) => {
            const entry = (item ?? {}) as Partial<R2ManifestFileEntry>;
            return {
              name: typeof entry.name === "string" && entry.name ? entry.name : "file",
              size: typeof entry.size === "number" && entry.size >= 0 ? entry.size : 0,
              mimeType:
                typeof entry.mimeType === "string" && entry.mimeType
                  ? entry.mimeType
                  : "application/octet-stream",
              r2Key: typeof entry.r2Key === "string" ? entry.r2Key : "",
            };
          })
        : [];
      const totalSize =
        typeof parsed.totalSize === "number" && parsed.totalSize > 0
          ? parsed.totalSize
          : files.reduce((s, f) => s + f.size, 0);
      return {
        batchId: typeof parsed.id === "string" ? parsed.id : "",
        totalSize,
        ready: parsed.ready === true,
        files,
      };
    } catch {
      // Fall through cleanly
    }
  }

  return {
    batchId: "",
    totalSize: 0,
    ready: false,
    files: fallbackName
      ? [{ name: fallbackName, size: 0, mimeType: "application/octet-stream", r2Key: "" }]
      : [],
  };
}

export function extractR2Keys(storagePathField: string): string[] {
  if (!storagePathField || !storagePathField.startsWith(R2_PREFIX)) return [];
  const parsed = parseR2Storage(storagePathField, "");
  return parsed.files.map((f) => f.r2Key).filter(Boolean);
}

export function serializeTransferStorage(entries: ManifestFileEntry[]): string {
  if (entries.length === 1) {
    return entries[0].storagePath;
  }
  return `${MANIFEST_PREFIX}${JSON.stringify(entries)}`;
}

export function extractStoragePaths(storagePathField: string): string[] {
  if (
    !storagePathField ||
    storagePathField.startsWith(R2_PREFIX) ||
    storagePathField.startsWith(P2P_PREFIX)
  ) {
    return [];
  }
  if (!storagePathField.startsWith(MANIFEST_PREFIX)) {
    return [storagePathField];
  }

  try {
    const parsed = JSON.parse(storagePathField.slice(MANIFEST_PREFIX.length)) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) =>
        item && typeof item === "object" && "storagePath" in item
          ? String((item as { storagePath: unknown }).storagePath || "")
          : ""
      )
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function parseTransferFiles(row: TransferRowLike): ManifestFileEntry[] {
  if (row.storage_path.startsWith(MANIFEST_PREFIX)) {
    try {
      const parsed = JSON.parse(row.storage_path.slice(MANIFEST_PREFIX.length)) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((item) => {
          const entry = item as Partial<ManifestFileEntry>;
          return {
            name: typeof entry.name === "string" ? entry.name : "file",
            size: typeof entry.size === "number" ? entry.size : 0,
            mimeType:
              typeof entry.mimeType === "string" && entry.mimeType
                ? entry.mimeType
                : "application/octet-stream",
            storagePath: typeof entry.storagePath === "string" ? entry.storagePath : "",
          };
        });
      }
    } catch {
      // Fall through to single-file fallback
    }
  }

  return [
    {
      name: row.file_name,
      size: row.file_size,
      mimeType: row.mime_type || "application/octet-stream",
      storagePath: row.storage_path,
    },
  ];
}

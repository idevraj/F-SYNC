export const MAX_FILES_PER_TRANSFER = 20;
const MANIFEST_PREFIX = "manifest:";
export const P2P_PREFIX = "p2p:";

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

export function isP2PTransferRow(row: Pick<TransferRowLike, "mime_type" | "storage_path">): boolean {
  return (
    row.mime_type === "application/x-fsync-p2p" ||
    row.storage_path.startsWith(P2P_PREFIX)
  );
}

export interface P2PManifestEntry {
  name: string;
  size: number;
  mimeType: string;
}

export function serializeP2PStorage(
  batchId: string,
  entries: Array<{ fileName: string; fileSize: number; mimeType: string }>
): string {
  const files: P2PManifestEntry[] = entries.map((e) => ({
    name: e.fileName.slice(0, 140),
    size: e.fileSize,
    mimeType: e.mimeType || "application/octet-stream",
  }));
  const totalSize = entries.reduce((sum, e) => sum + e.fileSize, 0);
  return `${P2P_PREFIX}${JSON.stringify({ id: batchId, totalSize, files })}`;
}

export function parseP2PStorage(
  storagePathField: string,
  fallbackName: string
): { totalSize: number; files: P2PManifestEntry[] } {
  if (storagePathField.startsWith(P2P_PREFIX)) {
    const raw = storagePathField.slice(P2P_PREFIX.length);
    if (raw.startsWith("{")) {
      try {
        const parsed = JSON.parse(raw) as {
          totalSize?: unknown;
          files?: unknown;
        };
        if (Array.isArray(parsed.files) && parsed.files.length > 0) {
          const files: P2PManifestEntry[] = parsed.files.map((item) => {
            const entry = (item ?? {}) as Partial<P2PManifestEntry>;
            return {
              name: typeof entry.name === "string" && entry.name ? entry.name : "file",
              size: typeof entry.size === "number" && entry.size >= 0 ? entry.size : 0,
              mimeType:
                typeof entry.mimeType === "string" && entry.mimeType
                  ? entry.mimeType
                  : "application/octet-stream",
            };
          });
          const totalSize =
            typeof parsed.totalSize === "number" && parsed.totalSize > 0
              ? parsed.totalSize
              : files.reduce((s, f) => s + f.size, 0);
          return { totalSize, files };
        }
      } catch {
        // Ignore malformed legacy payload and fall through
      }
    }
  }

  return {
    totalSize: 0,
    files: fallbackName
      ? [{ name: fallbackName, size: 0, mimeType: "application/octet-stream" }]
      : [],
  };
}

export function serializeTransferStorage(entries: ManifestFileEntry[]): string {
  if (entries.length === 1) {
    return entries[0].storagePath;
  }
  return `${MANIFEST_PREFIX}${JSON.stringify(entries)}`;
}

export function extractStoragePaths(storagePathField: string): string[] {
  if (!storagePathField || storagePathField.startsWith(P2P_PREFIX)) return [];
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

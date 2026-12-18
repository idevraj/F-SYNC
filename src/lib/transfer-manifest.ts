export const MAX_FILES_PER_TRANSFER = 20;
const MANIFEST_PREFIX = "manifest:";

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

export function serializeTransferStorage(entries: ManifestFileEntry[]): string {
  if (entries.length === 1) {
    return entries[0].storagePath;
  }
  return `${MANIFEST_PREFIX}${JSON.stringify(entries)}`;
}

export function extractStoragePaths(storagePathField: string): string[] {
  if (!storagePathField) return [];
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

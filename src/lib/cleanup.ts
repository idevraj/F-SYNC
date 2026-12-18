import type { SupabaseClient } from "@supabase/supabase-js";
import { STORAGE_BUCKET } from "./constants";
import { extractStoragePaths } from "./transfer-manifest";

interface ExpiredRow {
  id: string;
  storage_path: string;
}

/**
 * Deletes expired transfers from both Supabase Storage and the Postgres table
 * so the database and storage bucket stay clean under the Supabase Free Tier.
 * Never deletes a DB row if Storage removal fails, preventing orphaned blobs.
 */
export async function cleanupExpiredTransfers(
  supabase: SupabaseClient,
  batchSize = 100
): Promise<number> {
  const nowIso = new Date().toISOString();

  const { data: expired, error: selectError } = await supabase
    .from("transfers")
    .select("id, storage_path")
    .lte("expires_at", nowIso)
    .limit(batchSize);

  if (selectError || !expired || expired.length === 0) {
    return 0;
  }

  const rows = expired as ExpiredRow[];
  const allPaths = rows.flatMap((row) => extractStoragePaths(row.storage_path));

  let removableIds: string[] = [];

  if (allPaths.length === 0) {
    removableIds = rows.map((r) => r.id);
  } else {
    const { error: batchRemoveError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .remove(allPaths);

    if (!batchRemoveError) {
      removableIds = rows.map((r) => r.id);
    } else {
      for (const row of rows) {
        const rowPaths = extractStoragePaths(row.storage_path);
        if (rowPaths.length === 0) {
          removableIds.push(row.id);
          continue;
        }
        const { error: singleError } = await supabase.storage
          .from(STORAGE_BUCKET)
          .remove(rowPaths);
        if (!singleError) {
          removableIds.push(row.id);
        } else {
          console.error("[F-SYNC Cleanup] Storage remove failed:", rowPaths, singleError);
        }
      }
    }
  }

  if (removableIds.length === 0) {
    return 0;
  }

  const { error: deleteError } = await supabase
    .from("transfers")
    .delete()
    .in("id", removableIds);

  if (deleteError) {
    console.error("[F-SYNC Cleanup] DB delete failed:", deleteError);
    return 0;
  }

  return removableIds.length;
}

/**
 * Sweeps any orphaned Storage objects older than maxAgeMinutes that no longer
 * have a matching row in public.transfers (defense-in-depth for Free Tier).
 */
export async function sweepOrphanedStorageObjects(
  supabase: SupabaseClient,
  maxAgeMinutes = 15
): Promise<number> {
  const { data: folders, error: listError } = await supabase.storage
    .from(STORAGE_BUCKET)
    .list("", { limit: 100 });

  if (listError || !folders || folders.length === 0) {
    return 0;
  }

  const { data: activeRows, error: dbError } = await supabase
    .from("transfers")
    .select("storage_path");

  if (dbError) {
    return 0;
  }

  const activePaths = new Set(
    (activeRows ?? []).flatMap((r) => extractStoragePaths(r.storage_path))
  );
  const cutoffMs = Date.now() - maxAgeMinutes * 60 * 1000;
  const orphanPaths: string[] = [];

  for (const item of folders) {
    if (item.id === null) {
      const { data: nested } = await supabase.storage
        .from(STORAGE_BUCKET)
        .list(item.name, { limit: 100 });
      for (const file of nested ?? []) {
        const fullPath = `${item.name}/${file.name}`;
        const createdMs = file.created_at ? new Date(file.created_at).getTime() : 0;
        if (!activePaths.has(fullPath) && createdMs > 0 && createdMs < cutoffMs) {
          orphanPaths.push(fullPath);
        }
      }
    } else {
      const createdMs = item.created_at ? new Date(item.created_at).getTime() : 0;
      if (!activePaths.has(item.name) && createdMs > 0 && createdMs < cutoffMs) {
        orphanPaths.push(item.name);
      }
    }
  }

  if (orphanPaths.length === 0) {
    return 0;
  }

  const { error: removeError } = await supabase.storage
    .from(STORAGE_BUCKET)
    .remove(orphanPaths);

  return removeError ? 0 : orphanPaths.length;
}

export async function deleteTransferRecord(
  supabase: SupabaseClient,
  id: string,
  storagePathField: string
): Promise<boolean> {
  const paths = extractStoragePaths(storagePathField);
  if (paths.length > 0) {
    const { error: storageError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .remove(paths);

    if (storageError) {
      console.error("[F-SYNC Delete] Storage remove failed:", paths, storageError);
      return false;
    }
  }

  const { error } = await supabase.from("transfers").delete().eq("id", id);
  return !error;
}

export function sanitizeFileName(rawName: string): string {
  const base = rawName.split(/[\\/]/).pop() ?? "file";
  const cleaned = base
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "file";
  return cleaned.slice(0, 180);
}

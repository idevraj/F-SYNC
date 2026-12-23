export const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB (Supabase Free Tier limit)
export const EXPIRY_MINUTES = 10;
export const MIN_EXPIRY_MINUTES = 1;
export const MAX_EXPIRY_MINUTES = 24 * 60; // 24 hours max
export const EXPIRY_MS = EXPIRY_MINUTES * 60 * 1000;
export const SMALL_EXPIRY_OPTIONS = [
  { minutes: 10, label: "10m" },
  { minutes: 30, label: "30m" },
  { minutes: 60, label: "1h" },
  { minutes: 360, label: "6h" },
  { minutes: 720, label: "12h" },
  { minutes: 1440, label: "24h" },
] as const;
export const STORAGE_BUCKET = "fsync-files";
export const CODE_LENGTH = 4;

export function clampExpiryMinutes(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return EXPIRY_MINUTES;
  return Math.min(MAX_EXPIRY_MINUTES, Math.max(MIN_EXPIRY_MINUTES, Math.round(raw)));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "0 B/s";
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function formatEta(seconds: number | null | undefined): string {
  if (!Number.isFinite(seconds) || seconds == null || seconds <= 0) return "";
  const total = Math.max(1, Math.ceil(seconds));
  if (total < 60) return `${total}s`;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

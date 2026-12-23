"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Clock,
  CloudUpload,
  File as FileIcon,
  HardDrive,
  Loader2,
  PlaneTakeoff,
  RotateCcw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import {
  EXPIRY_MINUTES,
  MAX_FILE_SIZE_BYTES,
  SMALL_EXPIRY_OPTIONS,
  formatBytes,
  formatSpeed,
} from "@/lib/constants";
import { MAX_FILES_PER_TRANSFER } from "@/lib/transfer-manifest";
import { createSpeedTracker } from "@/lib/transfer-progress";
import { CountdownRing } from "./CountdownRing";
import { ShareCodeActions } from "./ShareCodeActions";
import { type ReelDirection, SlotDigitBubble } from "./SlotDigitBubble";
import { TransferProgressBar, type TransferStats } from "./TransferProgressBar";

const MAX_LARGE_FILE_BYTES = 500 * 1024 * 1024; // 500 MB Large File cap

interface ActiveFileMeta {
  name: string;
  size: number;
}

interface ActiveTransfer {
  id: string;
  code: string;
  fileName: string;
  fileSize: number;
  files?: ActiveFileMeta[];
  expiresAt: string;
  durationMs?: number;
  deleteToken: string;
  uploadSummary?: {
    avgSpeedBps: number;
    durationMs: number;
  };
}

type UploadItemStatus = "queued" | "uploading" | "done";

const STORAGE_KEY = "fsync_active_transfer";

function pickRandomDirections(): [ReelDirection, ReelDirection, ReelDirection, ReelDirection] {
  const dirs: ReelDirection[] = Array.from({ length: 4 }, () =>
    Math.random() >= 0.5 ? "down" : "up"
  );
  if (dirs.every((d) => d === dirs[0])) {
    const flipIdx = Math.floor(Math.random() * 4);
    dirs[flipIdx] = dirs[0] === "down" ? "up" : "down";
  }
  return dirs as [ReelDirection, ReelDirection, ReelDirection, ReelDirection];
}

function uploadSingleFileToSignedUrl(
  signedUrl: string,
  file: File,
  onFileBytesLoaded: (loadedBytes: number) => void,
  onStreamFlushed?: () => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", signedUrl);
    xhr.setRequestHeader("x-upsert", "false");

    const progressCap = Math.max(1, Math.floor(file.size * 0.96));

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      const ratio = Math.min(1, event.loaded / event.total);
      onFileBytesLoaded(Math.min(progressCap, Math.floor(ratio * file.size)));
    };

    xhr.upload.onload = () => {
      onFileBytesLoaded(progressCap);
      onStreamFlushed?.();
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onFileBytesLoaded(file.size);
        resolve();
      } else {
        reject(new Error(`Storage upload failed for "${file.name}" (${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      reject(new Error(`Network error while uploading "${file.name}".`));
    };

    const formData = new FormData();
    formData.append("cacheControl", "3600");
    formData.append("", file);
    xhr.send(formData);
  });
}

interface SendPanelProps {
  onSwitchToLargeWithFiles?: (files: File[]) => void;
}

export function SendPanel({ onSwitchToLargeWithFiles }: SendPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [oversizedSuggestion, setOversizedSuggestion] = useState<{
    files: File[];
    totalBytes: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [finalizingUpload, setFinalizingUpload] = useState(false);
  const [uploadStatuses, setUploadStatuses] = useState<UploadItemStatus[]>([]);
  const [currentUploadIndex, setCurrentUploadIndex] = useState(0);
  const [uploadStats, setUploadStats] = useState<TransferStats>({
    percent: 0,
    loadedBytes: 0,
    totalBytes: 0,
    speedBps: 0,
  });
  const [error, setError] = useState<string | null>(null);
  const [activeTransfer, setActiveTransfer] = useState<ActiveTransfer | null>(null);
  const [reelDirections, setReelDirections] = useState<
    [ReelDirection, ReelDirection, ReelDirection, ReelDirection]
  >(["down", "up", "down", "up"]);
  const [skipRollAnimation, setSkipRollAnimation] = useState(false);
  const [lockedReels, setLockedReels] = useState(0);
  const [expiryMinutes, setExpiryMinutes] = useState<number>(EXPIRY_MINUTES);
  const [expiredNotice, setExpiredNotice] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    void fetch("/api/warmup").catch(() => {});
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as ActiveTransfer;
      if (parsed?.expiresAt && new Date(parsed.expiresAt).getTime() > Date.now()) {
        setSkipRollAnimation(true);
        setLockedReels(4);
        setActiveTransfer(parsed);
      } else {
        sessionStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Ignore malformed session storage
    }
  }, []);

  const addFiles = (incoming: FileList | File[] | null) => {
    setError(null);
    setExpiredNotice(false);
    setOversizedSuggestion(null);
    if (!incoming) return;

    const list = Array.from(incoming);
    if (list.length === 0) return;

    for (const f of list) {
      if (f.size <= 0) {
        setError(`"${f.name}" is empty (0 bytes) and cannot be transferred.`);
        return;
      }
    }

    const merged = [...selectedFiles];
    for (const f of list) {
      const duplicate = merged.some(
        (existing) =>
          existing.name === f.name &&
          existing.size === f.size &&
          existing.lastModified === f.lastModified
      );
      if (!duplicate) {
        merged.push(f);
      }
    }

    if (merged.length > MAX_FILES_PER_TRANSFER) {
      setError(`Maximum ${MAX_FILES_PER_TRANSFER} files can be shared under one code.`);
      return;
    }

    const totalBytes = merged.reduce((sum, f) => sum + f.size, 0);
    if (totalBytes > MAX_LARGE_FILE_BYTES) {
      setError(
        `${formatBytes(totalBytes)} exceeds the ${formatBytes(MAX_LARGE_FILE_BYTES)} maximum file transfer limit.`
      );
      return;
    }
    if (totalBytes > MAX_FILE_SIZE_BYTES) {
      setOversizedSuggestion({ files: merged, totalBytes });
      return;
    }

    setSelectedFiles(merged);
    void fetch("/api/warmup").catch(() => {});
  };

  const removeFileAt = (idx: number) => {
    setError(null);
    setSelectedFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (uploading) return;
    addFiles(event.dataTransfer.files);
  };

  const totalSelectedBytes = selectedFiles.reduce((sum, f) => sum + f.size, 0);

  const handleUpload = async () => {
    if (selectedFiles.length === 0 || uploading) return;

    setReelDirections(pickRandomDirections());
    setSkipRollAnimation(false);
    setLockedReels(0);
    setUploading(true);
    setFinalizingUpload(false);
    setCurrentUploadIndex(0);
    setUploadStatuses(selectedFiles.map(() => "queued"));
    setUploadStats({
      percent: 0,
      loadedBytes: 0,
      totalBytes: totalSelectedBytes,
      speedBps: 0,
    });
    setError(null);
    setExpiredNotice(false);

    try {
      const initRes = await fetch("/api/transfers/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expiryMinutes,
          files: selectedFiles.map((f) => ({
            fileName: f.name,
            fileSize: f.size,
            mimeType: f.type || "application/octet-stream",
          })),
        }),
      });

      const initData = await initRes.json();
      if (!initRes.ok) {
        throw new Error(initData.error || "Failed to initialize transfer.");
      }

      const signedFiles = initData.files as Array<{
        index: number;
        signedUrl: string;
      }>;

      const tracker = createSpeedTracker(totalSelectedBytes);
      let completedBytes = 0;
      let lastStatsEmit = 0;

      // Upload files one by one sequentially under the same 4-digit code
      for (let i = 0; i < selectedFiles.length; i++) {
        const file = selectedFiles[i];
        const signed = signedFiles[i];
        const isLastFile = i === selectedFiles.length - 1;
        setCurrentUploadIndex(i);
        setUploadStatuses((prev) =>
          prev.map((status, idx) => (idx === i ? "uploading" : status))
        );

        await uploadSingleFileToSignedUrl(
          signed.signedUrl,
          file,
          (fileLoaded) => {
            const batchLoaded = completedBytes + fileLoaded;
            const isFinal = isLastFile && fileLoaded >= file.size;
            const now = performance.now();
            if (!isFinal && now - lastStatsEmit < 65) return;
            lastStatsEmit = now;
            setUploadStats(tracker.sample(batchLoaded, isFinal));
          },
          () => {
            if (isLastFile) {
              setFinalizingUpload(true);
            }
          }
        );

        completedBytes += file.size;
        setUploadStatuses((prev) =>
          prev.map((status, idx) => (idx === i ? "done" : status))
        );
      }

      setFinalizingUpload(true);
      const confirmRes = await fetch("/api/transfers/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: initData.id,
          deleteToken: initData.deleteToken,
          expiryMinutes,
        }),
      });

      const confirmData = await confirmRes.json();
      if (!confirmRes.ok) {
        throw new Error(confirmData.error || "Failed to activate 4-digit code.");
      }

      setUploadStats(tracker.sample(totalSelectedBytes, true));
      const transfer: ActiveTransfer = {
        id: confirmData.id,
        code: confirmData.code,
        fileName: confirmData.fileName,
        fileSize: confirmData.fileSize,
        files: selectedFiles.map((f) => ({ name: f.name, size: f.size })),
        expiresAt: confirmData.expiresAt,
        durationMs: expiryMinutes * 60_000,
        deleteToken: initData.deleteToken,
        uploadSummary: {
          avgSpeedBps: tracker.getAverageSpeedBps(totalSelectedBytes),
          durationMs: tracker.getElapsedMs(),
        },
      };

      setActiveTransfer(transfer);
      setSelectedFiles([]);
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(transfer));
      } catch {
        // Ignore storage quota issues
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed. Please try again.");
    } finally {
      setUploading(false);
      setFinalizingUpload(false);
    }
  };

  const purgeTransfer = useCallback(async (transfer: ActiveTransfer) => {
    try {
      await fetch(`/api/transfers/${encodeURIComponent(transfer.id)}`, {
        method: "DELETE",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deleteToken: transfer.deleteToken }),
      });
    } catch {
      // Server cron/lazy cleanup still handles it if offline
    }
  }, []);

  const handleDeleteNow = async () => {
    if (!activeTransfer || deleting) return;
    setDeleting(true);
    await purgeTransfer(activeTransfer);
    sessionStorage.removeItem(STORAGE_KEY);
    setActiveTransfer(null);
    setDeleting(false);
    setExpiredNotice(false);
  };

  const handleAutoExpire = useCallback(async () => {
    if (!activeTransfer) return;
    await purgeTransfer(activeTransfer);
    sessionStorage.removeItem(STORAGE_KEY);
    setActiveTransfer(null);
    setExpiredNotice(true);
  }, [activeTransfer, purgeTransfer]);

  const handleReelLocked = useCallback(() => {
    setLockedReels((prev) => Math.min(4, prev + 1));
  }, []);

  if (uploading && selectedFiles.length > 0 && !activeTransfer) {
    const activeFile = selectedFiles[currentUploadIndex] ?? selectedFiles[0];
    const progressLabel = finalizingUpload
      ? "Finalizing & locking 4-digit code..."
      : selectedFiles.length > 1
        ? `F-SYNC Airline (${currentUploadIndex + 1}/${selectedFiles.length}) is taking off...`
        : "F-SYNC Airline is taking off...";

    return (
      <div className="smooth-stage-enter space-y-5">
        <div className="smooth-item-1 glass-subcard rounded-2xl p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400/25 via-orange-500/20 to-violet-500/25 border border-white/15">
              <FileIcon className="h-5 w-5 text-amber-200" />
            </div>
            <div className="min-w-0">
              <p className="truncate font-semibold text-white text-sm sm:text-base">
                {activeFile.name}
              </p>
              <p className="text-xs font-medium text-white/55">
                {selectedFiles.length > 1
                  ? `File ${currentUploadIndex + 1} of ${selectedFiles.length} • ${formatBytes(totalSelectedBytes)}`
                  : `${formatBytes(activeFile.size)} • F-SYNC Airline is taking off`}
              </p>
            </div>
          </div>

          <span className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-amber-400/15 border border-amber-300/25 px-3 py-1 text-[11px] font-bold tracking-wider text-amber-200 uppercase">
            <PlaneTakeoff className="h-3 w-3 animate-pulse" />
            Takeoff
          </span>
        </div>

        <div className="smooth-item-2 text-center space-y-3 py-1">
          <p className="text-xs font-bold tracking-[0.22em] text-amber-200/80 uppercase">
            Generating 4-Digit Code
          </p>

          <div className="flex items-center justify-center gap-2.5 sm:gap-4">
            {[0, 1, 2, 3].map((idx) => (
              <SlotDigitBubble
                key={`rolling-${idx}`}
                index={idx}
                targetDigit={null}
                direction={reelDirections[idx]}
              />
            ))}
          </div>
        </div>

        {selectedFiles.length > 1 && (
          <div className="glass-subcard rounded-2xl p-3 max-h-28 overflow-y-auto space-y-1.5">
            {selectedFiles.map((file, idx) => {
              const st = uploadStatuses[idx] ?? "queued";
              return (
                <div
                  key={`${file.name}-${idx}`}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <span className="truncate text-white/80 font-medium">{file.name}</span>
                  <span
                    className={`shrink-0 font-mono text-[10px] font-bold uppercase ${
                      st === "done"
                        ? "text-emerald-300"
                        : st === "uploading"
                          ? "text-amber-200"
                          : "text-white/40"
                    }`}
                  >
                    {st === "done" ? "Done" : st === "uploading" ? "Sending" : "Queued"}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <div className="smooth-item-3">
          <TransferProgressBar
            label={progressLabel}
            stats={uploadStats}
            variant="upload"
          />
        </div>
      </div>
    );
  }

  if (activeTransfer) {
    const digits = activeTransfer.code.split("");
    const allLocked = skipRollAnimation || lockedReels >= 4;
    const bundleFiles = activeTransfer.files ?? [
      { name: activeTransfer.fileName, size: activeTransfer.fileSize },
    ];
    const headerTitle =
      bundleFiles.length > 1
        ? `${bundleFiles.length} files shared`
        : activeTransfer.fileName;

    return (
      <div className="smooth-stage-enter space-y-5">
        <div className="smooth-item-1 glass-subcard rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400/25 via-orange-500/20 to-violet-500/25 border border-white/15">
                <FileIcon className="h-5 w-5 text-amber-200" />
              </div>
              <div className="min-w-0">
                <p className="truncate font-semibold text-white text-sm sm:text-base">
                  {headerTitle}
                </p>
                <p className="text-xs font-medium text-white/55">
                  {formatBytes(activeTransfer.fileSize)}
                  {activeTransfer.uploadSummary &&
                    ` • ${formatSpeed(activeTransfer.uploadSummary.avgSpeedBps)} (${(
                      activeTransfer.uploadSummary.durationMs / 1000
                    ).toFixed(1)}s)`}
                  {" • "}
                  {allLocked ? "Ready to receive" : "Locking 4-digit PIN..."}
                </p>
              </div>
            </div>

            <span
              className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold tracking-wider uppercase transition-colors ${
                allLocked
                  ? "bg-emerald-400/15 border-emerald-300/25 text-emerald-200"
                  : "bg-amber-400/15 border-amber-300/25 text-amber-200"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full animate-pulse ${
                  allLocked ? "bg-emerald-300" : "bg-amber-300"
                }`}
              />
              {allLocked ? "Live" : "Locking"}
            </span>
          </div>

          {bundleFiles.length > 1 && (
            <div className="border-t border-white/10 pt-2.5 max-h-24 overflow-y-auto space-y-1">
              {bundleFiles.map((bf, i) => (
                <div
                  key={`${bf.name}-${i}`}
                  className="flex items-center justify-between gap-2 text-[11px] text-white/70"
                >
                  <span className="truncate">{bf.name}</span>
                  <span className="shrink-0 font-mono text-white/45">
                    {formatBytes(bf.size)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="smooth-item-2 text-center space-y-4 py-1">
          <p className="text-xs font-bold tracking-[0.22em] text-amber-200/80 uppercase">
            {allLocked ? "Share This 4-Digit Code" : "Locking 4-Digit Code..."}
          </p>

          <div className="flex items-center justify-center gap-2.5 sm:gap-4">
            {digits.map((digit, index) => (
              <SlotDigitBubble
                key={`active-${activeTransfer.id}-${index}`}
                index={index}
                targetDigit={digit}
                direction={reelDirections[index]}
                skipAnimation={skipRollAnimation}
                onLocked={handleReelLocked}
              />
            ))}
          </div>

          <ShareCodeActions code={activeTransfer.code} tier="small" />
        </div>

        <div className="smooth-item-3 glass-subcard rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
          <CountdownRing
            expiresAt={activeTransfer.expiresAt}
            durationMs={activeTransfer.durationMs}
            onExpire={handleAutoExpire}
          />

          <div className="flex items-center gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleDeleteNow}
              disabled={deleting}
              className="flex-1 sm:flex-initial min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-rose-400/30 bg-rose-500/15 px-4 py-2.5 text-xs font-bold tracking-wide text-rose-200 transition hover:bg-rose-500/25 active:scale-[0.98] disabled:opacity-50"
            >
              {deleting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              <span>Delete Now</span>
            </button>

            <button
              type="button"
              onClick={() => {
                sessionStorage.removeItem(STORAGE_KEY);
                setActiveTransfer(null);
              }}
              className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/8 px-3.5 py-2.5 text-xs font-bold text-white/80 transition hover:bg-white/14 hover:text-white active:scale-[0.98]"
              title="Send another file"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>New</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {expiredNotice && (
        <div className="smooth-stage-enter mb-5 rounded-2xl border border-amber-300/25 bg-amber-400/10 px-4 py-3 text-xs sm:text-sm font-medium text-amber-100">
          Your previous transfer expired and was automatically purged from the database.
        </div>
      )}

      {error && (
        <div className="smooth-stage-enter mb-5 rounded-2xl border border-rose-400/35 bg-rose-500/15 px-4 py-3 text-xs sm:text-sm font-medium text-rose-100">
          {error}
        </div>
      )}

      {/* Suggestion strip when selected file(s) exceed 50 MB */}
      <div
        aria-hidden={!oversizedSuggestion}
        className={`grid transition-[grid-template-rows,opacity,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          oversizedSuggestion
            ? "grid-rows-[1fr] opacity-100 mb-5"
            : "grid-rows-[0fr] opacity-0 mb-0 pointer-events-none"
        }`}
      >
        <div className="min-h-0 overflow-hidden">
          {oversizedSuggestion && (
            <div className="rounded-2xl border border-cyan-300/40 bg-gradient-to-r from-cyan-950/60 via-sky-950/50 to-indigo-950/60 p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                <HardDrive className="h-4.5 w-4.5 shrink-0 text-cyan-300 mt-0.5 sm:mt-0" />
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-bold leading-snug text-white">
                    {formatBytes(oversizedSuggestion.totalBytes)} exceeds the 50 MB small-file limit
                  </p>
                  <p className="text-[11px] leading-snug font-medium text-cyan-200/80">
                    Share up to 500 MB in Large File Transfer.
                  </p>
                </div>
              </div>

              {onSwitchToLargeWithFiles && (
                <button
                  type="button"
                  onClick={() => {
                    const files = oversizedSuggestion.files;
                    setOversizedSuggestion(null);
                    setSelectedFiles([]);
                    onSwitchToLargeWithFiles(files);
                  }}
                  className="shrink-0 inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-300 to-sky-400 px-3.5 py-2 text-xs font-extrabold text-slate-950 shadow-md transition hover:brightness-110 active:scale-[0.97]"
                >
                  <span>Use Large Files (500 MB)</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div
        role="button"
        tabIndex={0}
        onClick={() => !uploading && fileInputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && !uploading) {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!uploading) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`group relative cursor-pointer rounded-2xl sm:rounded-3xl border-2 border-dashed p-5 sm:p-9 text-center transition-all duration-300 active:scale-[0.99] ${
          isDragging
            ? "border-amber-300/80 bg-amber-400/12 scale-[1.01]"
            : "border-white/20 bg-white/[0.03] hover:border-amber-200/45 hover:bg-white/[0.06]"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
          disabled={uploading}
        />

        <div className="mx-auto mb-3 sm:mb-4 flex h-12 w-12 sm:h-16 sm:w-16 items-center justify-center rounded-2xl border border-white/20 bg-gradient-to-br from-amber-400/25 via-orange-500/20 to-violet-500/25 shadow-lg shadow-black/30 transition-transform duration-300 group-hover:scale-105">
          <CloudUpload className="h-6 w-6 sm:h-7 sm:w-7 text-amber-200" />
        </div>

        <p className="font-display text-base sm:text-xl font-extrabold tracking-tight text-white">
          {selectedFiles.length > 0 ? "Add more files" : "Drop files here"}
        </p>
        <p className="mt-1 text-xs sm:text-sm font-medium text-white/50">
          Single or multiple • Max {formatBytes(MAX_FILE_SIZE_BYTES)}
        </p>
      </div>

      {/* Smoothly expanding selected-files list so Send button glides cleanly */}
      <div
        aria-hidden={selectedFiles.length === 0}
        className={`grid transition-[grid-template-rows,opacity,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          selectedFiles.length > 0
            ? "grid-rows-[1fr] opacity-100 mt-4"
            : "grid-rows-[0fr] opacity-0 mt-0 pointer-events-none"
        }`}
      >
        <div className="overflow-hidden">
          {selectedFiles.length > 0 && (
            <div className="glass-subcard rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-[11px] font-bold tracking-wider text-white/60 uppercase px-1">
                <span>
                  {selectedFiles.length} {selectedFiles.length === 1 ? "file" : "files"} •{" "}
                  <span className="text-amber-200 font-mono">
                    {formatBytes(totalSelectedBytes)}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedFiles([])}
                  className="text-rose-300/80 hover:text-rose-200 transition"
                >
                  Clear all
                </button>
              </div>

              <div className="max-h-36 overflow-y-auto space-y-1.5 pr-0.5">
                {selectedFiles.map((file, idx) => (
                  <div
                    key={`${file.name}-${file.size}-${idx}`}
                    className="flex items-center justify-between gap-2.5 rounded-xl bg-white/[0.04] border border-white/8 px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileIcon className="h-4 w-4 shrink-0 text-amber-200" />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-white">{file.name}</p>
                        <p className="text-[10px] font-medium text-white/50">
                          {formatBytes(file.size)}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => removeFileAt(idx)}
                      className="rounded-lg p-1 text-white/50 transition hover:bg-white/10 hover:text-white"
                      aria-label={`Remove ${file.name}`}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Expiry Timer Selector (10m default, up to 24h) */}
      <div className="mt-4 glass-subcard rounded-2xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold tracking-wider text-white/65 uppercase px-1">
          <Clock className="h-3.5 w-3.5 text-amber-300 shrink-0" />
          <span>Auto-Delete Timer</span>
        </span>

        <div className="flex flex-wrap items-center gap-1.5">
          {SMALL_EXPIRY_OPTIONS.map((opt) => {
            const active = expiryMinutes === opt.minutes;
            return (
              <button
                key={opt.minutes}
                type="button"
                disabled={uploading}
                onClick={() => setExpiryMinutes(opt.minutes)}
                className={`min-h-[30px] rounded-xl px-2.5 py-1 font-mono text-[11px] font-bold transition active:scale-[0.96] disabled:opacity-50 ${
                  active
                    ? "border border-amber-300/60 bg-amber-400/20 text-amber-100 shadow-sm"
                    : "border border-white/12 bg-white/[0.04] text-white/65 hover:bg-white/10 hover:text-white"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <button
        type="button"
        disabled={selectedFiles.length === 0 || uploading}
        onClick={handleUpload}
        className="mt-4 w-full min-h-[48px] relative overflow-hidden rounded-2xl bg-gradient-to-r from-amber-300 via-orange-400 to-fuchsia-500 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-xl shadow-orange-950/40 transition-all duration-200 hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <span className="relative z-10 flex items-center justify-center gap-2">
          <Send className="h-5 w-5" />
          <span>
            {selectedFiles.length > 1 ? `Send (${selectedFiles.length} files)` : "Send"}
          </span>
        </span>
      </button>
    </div>
  );
}

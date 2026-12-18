"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  CloudUpload,
  Copy,
  File as FileIcon,
  Loader2,
  PlaneTakeoff,
  RotateCcw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { MAX_FILE_SIZE_BYTES, formatBytes } from "@/lib/constants";
import { createSpeedTracker } from "@/lib/transfer-progress";
import { CountdownRing } from "./CountdownRing";
import { type ReelDirection, SlotDigitBubble } from "./SlotDigitBubble";
import { TransferProgressBar, type TransferStats } from "./TransferProgressBar";

interface ActiveTransfer {
  id: string;
  code: string;
  fileName: string;
  fileSize: number;
  expiresAt: string;
  deleteToken: string;
}

const STORAGE_KEY = "fsync_active_transfer";

function pickRandomDirections(): [ReelDirection, ReelDirection, ReelDirection, ReelDirection] {
  const dirs: ReelDirection[] = Array.from({ length: 4 }, () =>
    Math.random() >= 0.5 ? "down" : "up"
  );
  // Guarantee at least one opposite direction so up-to-down and down-to-up mix visibly
  if (dirs.every((d) => d === dirs[0])) {
    const flipIdx = Math.floor(Math.random() * 4);
    dirs[flipIdx] = dirs[0] === "down" ? "up" : "down";
  }
  return dirs as [ReelDirection, ReelDirection, ReelDirection, ReelDirection];
}

function uploadToSignedUrlWithProgress(
  signedUrl: string,
  file: File,
  onProgress: (stats: TransferStats) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", signedUrl);
    xhr.setRequestHeader("x-upsert", "false");

    const tracker = createSpeedTracker(file.size);

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      onProgress(tracker.sample(event.loaded, false));
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(tracker.sample(file.size, true));
        resolve();
      } else {
        reject(new Error(`Storage upload failed (${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      reject(new Error("Network error while uploading file to Supabase Storage."));
    };

    const formData = new FormData();
    formData.append("cacheControl", "3600");
    formData.append("", file);
    xhr.send(formData);
  });
}

export function SendPanel() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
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
  const [copied, setCopied] = useState(false);
  const [expiredNotice, setExpiredNotice] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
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

  const handleFilePick = (file: File | null) => {
    setError(null);
    setExpiredNotice(false);
    if (!file) return;

    if (file.size <= 0) {
      setError("Empty files (0 bytes) cannot be transferred.");
      return;
    }

    if (file.size > MAX_FILE_SIZE_BYTES) {
      setError(
        `File is ${formatBytes(file.size)}. Maximum free-tier size is ${formatBytes(MAX_FILE_SIZE_BYTES)}.`
      );
      return;
    }

    setSelectedFile(file);
    void fetch("/api/warmup").catch(() => {});
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0] ?? null;
    handleFilePick(file);
  };

  const handleUpload = async () => {
    if (!selectedFile || uploading) return;

    setReelDirections(pickRandomDirections());
    setSkipRollAnimation(false);
    setLockedReels(0);
    setUploading(true);
    setUploadStats({
      percent: 0,
      loadedBytes: 0,
      totalBytes: selectedFile.size,
      speedBps: 0,
    });
    setError(null);
    setExpiredNotice(false);

    try {
      const initRes = await fetch("/api/transfers/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: selectedFile.name,
          fileSize: selectedFile.size,
          mimeType: selectedFile.type || "application/octet-stream",
        }),
      });

      const initData = await initRes.json();
      if (!initRes.ok) {
        throw new Error(initData.error || "Failed to initialize transfer.");
      }

      await uploadToSignedUrlWithProgress(
        initData.signedUrl,
        selectedFile,
        setUploadStats
      );

      const confirmRes = await fetch("/api/transfers/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: initData.id,
          deleteToken: initData.deleteToken,
        }),
      });

      const confirmData = await confirmRes.json();
      if (!confirmRes.ok) {
        throw new Error(confirmData.error || "Failed to activate 4-digit code.");
      }

      const transfer: ActiveTransfer = {
        id: confirmData.id,
        code: confirmData.code,
        fileName: confirmData.fileName,
        fileSize: confirmData.fileSize,
        expiresAt: confirmData.expiresAt,
        deleteToken: initData.deleteToken,
      };

      setActiveTransfer(transfer);
      setSelectedFile(null);
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(transfer));
      } catch {
        // Ignore storage quota issues
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed. Please try again.");
    } finally {
      setUploading(false);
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

  const handleCopyCode = async () => {
    if (!activeTransfer) return;
    try {
      await navigator.clipboard.writeText(activeTransfer.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const handleReelLocked = useCallback(() => {
    setLockedReels((prev) => Math.min(4, prev + 1));
  }, []);

  if (uploading && selectedFile && !activeTransfer) {
    return (
      <div className="smooth-stage-enter space-y-6">
        <div className="smooth-item-1 glass-subcard rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400/25 via-orange-500/20 to-violet-500/25 border border-white/15">
              <FileIcon className="h-5 w-5 text-amber-200" />
            </div>
            <div className="min-w-0">
              <p className="truncate font-semibold text-white text-sm sm:text-base">
                {selectedFile.name}
              </p>
              <p className="text-xs font-medium text-white/55">
                {formatBytes(selectedFile.size)} • F-SYNC Airline is taking off
              </p>
            </div>
          </div>

          <span className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-amber-400/15 border border-amber-300/25 px-3 py-1 text-[11px] font-bold tracking-wider text-amber-200 uppercase">
            <PlaneTakeoff className="h-3 w-3 animate-pulse" />
            Takeoff
          </span>
        </div>

        <div className="smooth-item-2 text-center space-y-4 py-1">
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

        <div className="smooth-item-3">
          <TransferProgressBar
            label="F-SYNC Airline is taking off..."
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
    return (
      <div className="smooth-stage-enter space-y-6">
        <div className="smooth-item-1 glass-subcard rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400/25 via-orange-500/20 to-violet-500/25 border border-white/15">
              <FileIcon className="h-5 w-5 text-amber-200" />
            </div>
            <div className="min-w-0">
              <p className="truncate font-semibold text-white text-sm sm:text-base">
                {activeTransfer.fileName}
              </p>
              <p className="text-xs font-medium text-white/55">
                {formatBytes(activeTransfer.fileSize)} •{" "}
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

        <div className="smooth-item-2 text-center space-y-4 py-2">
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

          <div className="flex justify-center pt-1">
            <button
              type="button"
              onClick={handleCopyCode}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-xs font-bold tracking-wide text-white transition hover:bg-white/15 active:scale-[0.98]"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-300" />
                  <span className="text-emerald-200">Code Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-amber-200" />
                  <span>Copy 4-Digit Code</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div className="smooth-item-3 glass-subcard rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
          <CountdownRing
            expiresAt={activeTransfer.expiresAt}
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
          Your previous 10-minute transfer expired and was automatically purged from the database.
        </div>
      )}

      {error && (
        <div className="smooth-stage-enter mb-5 rounded-2xl border border-rose-400/35 bg-rose-500/15 px-4 py-3 text-xs sm:text-sm font-medium text-rose-100">
          {error}
        </div>
      )}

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
        className={`group relative cursor-pointer rounded-2xl sm:rounded-3xl border-2 border-dashed p-5 sm:p-10 text-center transition-all duration-300 active:scale-[0.99] ${
          isDragging
            ? "border-amber-300/80 bg-amber-400/12 scale-[1.01]"
            : "border-white/20 bg-white/[0.03] hover:border-amber-200/45 hover:bg-white/[0.06]"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          onChange={(e) => handleFilePick(e.target.files?.[0] ?? null)}
          disabled={uploading}
        />

        <div className="mx-auto mb-3 sm:mb-4 flex h-12 w-12 sm:h-16 sm:w-16 items-center justify-center rounded-2xl border border-white/20 bg-gradient-to-br from-amber-400/25 via-orange-500/20 to-violet-500/25 shadow-lg shadow-black/30 transition-transform duration-300 group-hover:scale-105">
          <CloudUpload className="h-6 w-6 sm:h-7 sm:w-7 text-amber-200" />
        </div>

        <p className="font-display text-base sm:text-xl font-extrabold tracking-tight text-white">
          Drop file here
        </p>
        <p className="mt-1 text-xs sm:text-sm font-medium text-white/50">
          Max {formatBytes(MAX_FILE_SIZE_BYTES)}
        </p>
      </div>

      {/* Smoothly expanding selected-file preview so Send button never jumps */}
      <div
        aria-hidden={!selectedFile}
        className={`grid transition-[grid-template-rows,opacity,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          selectedFile ? "grid-rows-[1fr] opacity-100 mt-5" : "grid-rows-[0fr] opacity-0 mt-0 pointer-events-none"
        }`}
      >
        <div className="overflow-hidden">
          {selectedFile && (
            <div className="glass-subcard rounded-2xl p-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/10 border border-white/15">
                  <FileIcon className="h-4.5 w-4.5 text-amber-200" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-white">{selectedFile.name}</p>
                  <p className="text-xs font-medium text-white/55">
                    {formatBytes(selectedFile.size)}
                  </p>
                </div>
              </div>

              {!uploading && (
                <button
                  type="button"
                  onClick={() => setSelectedFile(null)}
                  className="rounded-lg p-1.5 text-white/55 transition hover:bg-white/10 hover:text-white"
                  aria-label="Remove file"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Smoothly expanding upload bar */}
      <div
        aria-hidden={!uploading}
        className={`grid transition-[grid-template-rows,opacity,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          uploading ? "grid-rows-[1fr] opacity-100 mt-5" : "grid-rows-[0fr] opacity-0 mt-0 pointer-events-none"
        }`}
      >
        <div className="overflow-hidden">
          {uploading && (
            <TransferProgressBar
              label="F-SYNC Airline is taking off..."
              stats={uploadStats}
              variant="upload"
            />
          )}
        </div>
      </div>

      <button
        type="button"
        disabled={!selectedFile || uploading}
        onClick={handleUpload}
        className="mt-5 w-full min-h-[48px] relative overflow-hidden rounded-2xl bg-gradient-to-r from-amber-300 via-orange-400 to-fuchsia-500 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-xl shadow-orange-950/40 transition-all duration-200 hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <span className="relative z-10 flex items-center justify-center gap-2">
          {uploading ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Sending...</span>
            </>
          ) : (
            <>
              <Send className="h-5 w-5" />
              <span>Send</span>
            </>
          )}
        </span>
      </button>
    </div>
  );
}

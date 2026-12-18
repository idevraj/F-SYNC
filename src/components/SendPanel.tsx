"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  CloudUpload,
  Copy,
  File as FileIcon,
  Loader2,
  RotateCcw,
  ShieldCheck,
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
      <div className="space-y-6">
        <div className="glass-subcard rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400/30 via-orange-400/20 to-violet-400/25 border border-slate-900/10">
              <FileIcon className="h-5 w-5 text-amber-800" />
            </div>
            <div className="min-w-0">
              <p className="truncate font-semibold text-slate-900 text-sm sm:text-base">
                {selectedFile.name}
              </p>
              <p className="text-xs font-medium text-slate-600">
                {formatBytes(selectedFile.size)} • Uploading to Supabase
              </p>
            </div>
          </div>

          <span className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-600/25 px-3 py-1 text-[11px] font-bold tracking-wider text-amber-900 uppercase">
            <Loader2 className="h-3 w-3 animate-spin" />
            Rolling
          </span>
        </div>

        <div className="text-center space-y-4 py-1">
          <p className="text-xs font-bold tracking-[0.22em] text-amber-800 uppercase">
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

        <TransferProgressBar
          label="Encrypting & beaming file..."
          stats={uploadStats}
          variant="upload"
        />
      </div>
    );
  }

  if (activeTransfer) {
    const digits = activeTransfer.code.split("");
    const allLocked = skipRollAnimation || lockedReels >= 4;
    return (
      <div className="space-y-6">
        <div className="glass-subcard rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400/30 via-orange-400/20 to-violet-400/25 border border-slate-900/10">
              <FileIcon className="h-5 w-5 text-amber-800" />
            </div>
            <div className="min-w-0">
              <p className="truncate font-semibold text-slate-900 text-sm sm:text-base">
                {activeTransfer.fileName}
              </p>
              <p className="text-xs font-medium text-slate-600">
                {formatBytes(activeTransfer.fileSize)} •{" "}
                {allLocked ? "Ready to receive" : "Locking 4-digit PIN..."}
              </p>
            </div>
          </div>

          <span
            className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold tracking-wider uppercase transition-colors ${
              allLocked
                ? "bg-emerald-500/15 border-emerald-600/25 text-emerald-800"
                : "bg-amber-500/15 border-amber-600/25 text-amber-900"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full animate-pulse ${
                allLocked ? "bg-emerald-600" : "bg-amber-600"
              }`}
            />
            {allLocked ? "Live" : "Locking"}
          </span>
        </div>

        <div className="text-center space-y-4 py-2">
          <p className="text-xs font-bold tracking-[0.22em] text-amber-800 uppercase">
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
              disabled={!allLocked}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-slate-900/12 bg-white/75 px-4 py-2 text-xs font-bold tracking-wide text-slate-900 shadow-sm transition hover:bg-white active:scale-[0.98] disabled:opacity-45"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-700" />
                  <span className="text-emerald-800">Code Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-amber-700" />
                  <span>Copy 4-Digit Code</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div className="glass-subcard rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
          <CountdownRing
            expiresAt={activeTransfer.expiresAt}
            onExpire={handleAutoExpire}
          />

          <div className="flex items-center gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleDeleteNow}
              disabled={deleting}
              className="flex-1 sm:flex-initial min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-rose-600/25 bg-rose-500/12 px-4 py-2.5 text-xs font-bold tracking-wide text-rose-800 transition hover:bg-rose-500/20 active:scale-[0.98] disabled:opacity-50"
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
              className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-900/12 bg-white/65 px-3.5 py-2.5 text-xs font-bold text-slate-700 transition hover:bg-white hover:text-slate-950 active:scale-[0.98]"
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
    <div className="space-y-5">
      {expiredNotice && (
        <div className="rounded-2xl border border-amber-600/25 bg-amber-500/12 px-4 py-3 text-xs sm:text-sm font-medium text-amber-950">
          Your previous 10-minute transfer expired and was automatically purged from the database.
        </div>
      )}

      {error && (
        <div className="rounded-2xl border border-rose-600/25 bg-rose-500/12 px-4 py-3 text-xs sm:text-sm font-medium text-rose-900">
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
            ? "border-amber-500/80 bg-amber-400/15 scale-[1.01]"
            : "border-slate-900/18 bg-white/40 hover:border-amber-500/60 hover:bg-white/60"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          onChange={(e) => handleFilePick(e.target.files?.[0] ?? null)}
          disabled={uploading}
        />

        <div className="mx-auto mb-3 sm:mb-4 flex h-12 w-12 sm:h-16 sm:w-16 items-center justify-center rounded-2xl border border-white/80 bg-gradient-to-br from-amber-400/35 via-orange-400/25 to-violet-400/25 shadow-md shadow-amber-900/10 transition-transform duration-300 group-hover:scale-105">
          <CloudUpload className="h-6 w-6 sm:h-7 sm:w-7 text-amber-800" />
        </div>

        <p className="font-display text-base sm:text-xl font-extrabold tracking-tight text-slate-900">
          Tap or drop your file
        </p>
        <p className="mt-1 sm:mt-1.5 text-xs sm:text-sm font-medium text-slate-600">
          <span className="text-amber-800 font-semibold underline decoration-amber-600/40 underline-offset-4">Browse device</span> • Up to {formatBytes(MAX_FILE_SIZE_BYTES)}
        </p>
      </div>

      {selectedFile && (
        <div className="glass-subcard rounded-2xl p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 border border-amber-600/20">
              <FileIcon className="h-4.5 w-4.5 text-amber-800" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-slate-900">{selectedFile.name}</p>
              <p className="text-xs font-medium text-slate-600">
                {formatBytes(selectedFile.size)}
              </p>
            </div>
          </div>

          {!uploading && (
            <button
              type="button"
              onClick={() => setSelectedFile(null)}
              className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-900/10 hover:text-slate-900"
              aria-label="Remove file"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      {uploading && (
        <TransferProgressBar
          label="Uploading securely to Supabase..."
          stats={uploadStats}
          variant="upload"
        />
      )}

      <button
        type="button"
        disabled={!selectedFile || uploading}
        onClick={handleUpload}
        className="w-full min-h-[48px] relative overflow-hidden rounded-2xl bg-gradient-to-r from-amber-400 via-orange-400 to-fuchsia-500 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-lg shadow-orange-500/25 transition-all duration-200 hover:brightness-105 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
      >
        <span className="relative z-10 flex items-center justify-center gap-2">
          {uploading ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Encrypting & Generating Code...</span>
            </>
          ) : (
            <>
              <ShieldCheck className="h-5 w-5" />
              <span>Generate 4-Digit Code</span>
            </>
          )}
        </span>
      </button>
    </div>
  );
}

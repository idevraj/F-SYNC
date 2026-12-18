"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  CloudUpload,
  Copy,
  File as FileIcon,
  Loader2,
  Lock,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { formatBytes } from "@/lib/constants";
import {
  type CompletedMultipartResult,
  type R2UploadTarget,
  createR2LiveChannel,
  uploadFileToR2Presigned,
  warmR2Stack,
} from "@/lib/r2-transfer";
import { MAX_FILES_PER_TRANSFER } from "@/lib/transfer-manifest";
import { createSpeedTracker } from "@/lib/transfer-progress";
import { CountdownRing } from "./CountdownRing";
import { ElapsedTimer } from "./ElapsedTimer";
import { HeartbeatStatusBar } from "./HeartbeatStatusBar";
import { type ReelDirection, SlotDigitBubble } from "./SlotDigitBubble";
import { TransferProgressBar, type TransferStats } from "./TransferProgressBar";

const MAX_R2_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB

type SendPhase = "uploading" | "finalizing" | "ready" | "error";
type FileItemStatus = "queued" | "sending" | "done";

interface LockedSessionMeta {
  id: string;
  code: string;
  deleteToken: string;
  expiresAt: string;
  files: File[];
  totalSize: number;
}

interface LargeFileSendPanelProps {
  initialFiles?: File[];
  onConsumeInitialFiles?: () => void;
}

function pickRandomDirections(): [ReelDirection, ReelDirection, ReelDirection, ReelDirection] {
  const dirs: ReelDirection[] = Array.from({ length: 4 }, () =>
    Math.random() >= 0.5 ? "down" : "up"
  );
  if (dirs.every((d) => d === dirs[0])) {
    dirs[Math.floor(Math.random() * 4)] = dirs[0] === "down" ? "up" : "down";
  }
  return dirs as [ReelDirection, ReelDirection, ReelDirection, ReelDirection];
}

export function LargeFileSendPanel({
  initialFiles,
  onConsumeInitialFiles,
}: LargeFileSendPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const liveChannelRef = useRef<ReturnType<typeof createR2LiveChannel> | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const activeMultipartsRef = useRef<Array<{ r2Key: string; uploadId: string }>>([]);

  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expiredNotice, setExpiredNotice] = useState(false);

  const [lockedSession, setLockedSession] = useState<LockedSessionMeta | null>(null);
  const [phase, setPhase] = useState<SendPhase>("uploading");
  const [peerConnected, setPeerConnected] = useState(false);
  const [heartbeatMs, setHeartbeatMs] = useState<number | null>(null);

  const [reelDirections, setReelDirections] = useState<
    [ReelDirection, ReelDirection, ReelDirection, ReelDirection]
  >(["down", "up", "down", "up"]);
  const [copied, setCopied] = useState(false);

  const [fileStatuses, setFileStatuses] = useState<FileItemStatus[]>([]);
  const [currentFileIdx, setCurrentFileIdx] = useState(0);
  const [transferStats, setTransferStats] = useState<TransferStats | null>(null);
  const [transferStartedAt, setTransferStartedAt] = useState<number | null>(null);
  const [transferStoppedAt, setTransferStoppedAt] = useState<number | null>(null);

  const totalSelectedBytes = selectedFiles.reduce((sum, f) => sum + f.size, 0);

  useEffect(() => {
    warmR2Stack();
    void fetch("/api/warmup").catch(() => {});
  }, []);

  useEffect(() => {
    if (initialFiles && initialFiles.length > 0 && !lockedSession) {
      setSelectedFiles(initialFiles);
      onConsumeInitialFiles?.();
      warmR2Stack();
      void fetch("/api/warmup").catch(() => {});
    }
  }, [initialFiles, lockedSession, onConsumeInitialFiles]);

  const cleanupRemoteSession = useCallback(
    (id: string, deleteToken: string) => {
      const aborts = activeMultipartsRef.current;
      if (aborts.length > 0) {
        activeMultipartsRef.current = [];
        void fetch("/api/transfers/r2-complete", {
          method: "POST",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id,
            deleteToken,
            action: "abort-multipart",
            aborts,
          }),
        }).catch(() => {});
      }

      void fetch(`/api/transfers/${encodeURIComponent(id)}`, {
        method: "DELETE",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deleteToken }),
      }).catch(() => {});
    },
    []
  );

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
      liveChannelRef.current?.destroy();
    };
  }, []);

  const addFiles = (incoming: FileList | File[] | null) => {
    setError(null);
    setExpiredNotice(false);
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
      const dup = merged.some(
        (e) => e.name === f.name && e.size === f.size && e.lastModified === f.lastModified
      );
      if (!dup) merged.push(f);
    }

    if (merged.length > MAX_FILES_PER_TRANSFER) {
      setError(`Maximum ${MAX_FILES_PER_TRANSFER} files can be shared under one code.`);
      return;
    }

    const total = merged.reduce((s, f) => s + f.size, 0);
    if (total > MAX_R2_BYTES) {
      setError(`Total size exceeds the ${formatBytes(MAX_R2_BYTES)} R2 free-tier limit.`);
      return;
    }

    setSelectedFiles(merged);
    warmR2Stack();
    void fetch("/api/warmup").catch(() => {});
  };

  const handleReadyAndUpload = async () => {
    if (selectedFiles.length === 0 || preparing) return;

    setPreparing(true);
    setError(null);
    setExpiredNotice(false);
    setReelDirections(pickRandomDirections());

    const filesSnapshot = [...selectedFiles];
    const totalSize = filesSnapshot.reduce((s, f) => s + f.size, 0);

    try {
      const res = await fetch("/api/transfers/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "r2",
          files: filesSnapshot.map((f) => ({
            fileName: f.name,
            fileSize: f.size,
            mimeType: f.type || "application/octet-stream",
          })),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Could not initialize R2 transfer.");
      }

      const targets = (data.files ?? []) as R2UploadTarget[];
      activeMultipartsRef.current = targets
        .filter((t) => t.multipart && t.uploadId)
        .map((t) => ({ r2Key: t.r2Key, uploadId: t.uploadId! }));

      const session: LockedSessionMeta = {
        id: data.id,
        code: data.code,
        deleteToken: data.deleteToken,
        expiresAt: data.expiresAt,
        files: filesSnapshot,
        totalSize,
      };

      setLockedSession(session);
      setPhase("uploading");
      setPeerConnected(false);
      setHeartbeatMs(null);
      setFileStatuses(filesSnapshot.map(() => "queued"));
      setCurrentFileIdx(0);
      setTransferStartedAt(Date.now());
      setTransferStoppedAt(null);
      setTransferStats({
        percent: 0,
        loadedBytes: 0,
        totalBytes: totalSize,
        speedBps: 0,
      });
      setPreparing(false);

      liveChannelRef.current?.destroy();
      liveChannelRef.current = createR2LiveChannel(data.code, "sender", {
        onPeerPresence: (connected) => {
          setPeerConnected(connected);
          if (!connected) setHeartbeatMs(null);
        },
        onHeartbeat: (ms) => setHeartbeatMs(ms),
      });

      const controller = new AbortController();
      uploadAbortRef.current = controller;

      const tracker = createSpeedTracker(totalSize);
      const completedMultiparts: CompletedMultipartResult[] = [];
      let completedBytes = 0;
      let lastUiEmit = 0;
      let lastBroadcastEmit = 0;

      for (let i = 0; i < filesSnapshot.length; i++) {
        const file = filesSnapshot[i];
        const target = targets[i];
        const isLast = i === filesSnapshot.length - 1;

        setCurrentFileIdx(i);
        setFileStatuses((prev) =>
          prev.map((st, idx) => (idx === i ? "sending" : st))
        );

        const mpResult = await uploadFileToR2Presigned(
          target,
          file,
          (fileLoaded) => {
            const batchLoaded = completedBytes + fileLoaded;
            const now = performance.now();
            if (!isLast && now - lastUiEmit < 70 && fileLoaded < file.size) return;
            if (isLast && now - lastUiEmit < 70 && fileLoaded < file.size) return;
            lastUiEmit = now;

            const cappedLoaded =
              isLast && fileLoaded >= file.size
                ? Math.max(0, totalSize - 1)
                : batchLoaded;
            const stats = tracker.sample(cappedLoaded, false);
            setTransferStats(stats);

            if (now - lastBroadcastEmit >= 250) {
              lastBroadcastEmit = now;
              liveChannelRef.current?.sendUploadProgress({
                ...stats,
                fileIndex: i,
              });
            }
          },
          controller.signal
        );

        if (mpResult) {
          completedMultiparts.push(mpResult);
        }

        completedBytes += file.size;
        setFileStatuses((prev) =>
          prev.map((st, idx) => (idx === i ? "done" : st))
        );
      }

      setPhase("finalizing");
      const completeRes = await fetch("/api/transfers/r2-complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: data.id,
          deleteToken: data.deleteToken,
          multiparts: completedMultiparts,
        }),
      });
      const completeData = await completeRes.json();
      if (!completeRes.ok) {
        throw new Error(completeData.error || "Could not finalize R2 upload.");
      }

      activeMultipartsRef.current = [];
      setLockedSession((prev) =>
        prev ? { ...prev, expiresAt: completeData.expiresAt || prev.expiresAt } : prev
      );
      setTransferStats(tracker.sample(totalSize, true));
      setTransferStoppedAt(Date.now());
      setPhase("ready");
      liveChannelRef.current?.sendUploadReady();
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      setPhase("error");
      setTransferStoppedAt(Date.now());
      setError(err instanceof Error ? err.message : "Upload to R2 failed.");
    } finally {
      setPreparing(false);
    }
  };

  const handleDeleteOrCancel = () => {
    uploadAbortRef.current?.abort();
    liveChannelRef.current?.destroy();
    liveChannelRef.current = null;
    if (lockedSession) {
      cleanupRemoteSession(lockedSession.id, lockedSession.deleteToken);
    }
    setLockedSession(null);
    setSelectedFiles([]);
    setTransferStats(null);
    setTransferStartedAt(null);
    setTransferStoppedAt(null);
    setHeartbeatMs(null);
    setPeerConnected(false);
    setError(null);
  };

  const handleAutoExpire = useCallback(() => {
    uploadAbortRef.current?.abort();
    liveChannelRef.current?.destroy();
    liveChannelRef.current = null;
    if (lockedSession) {
      cleanupRemoteSession(lockedSession.id, lockedSession.deleteToken);
    }
    setLockedSession(null);
    setSelectedFiles([]);
    setTransferStats(null);
    setTransferStartedAt(null);
    setTransferStoppedAt(null);
    setHeartbeatMs(null);
    setPeerConnected(false);
    setExpiredNotice(true);
  }, [lockedSession, cleanupRemoteSession]);

  const handleCopyCode = async () => {
    if (!lockedSession) return;
    try {
      await navigator.clipboard.writeText(lockedSession.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  if (lockedSession) {
    const digits = lockedSession.code.split("");
    const isUploading = phase === "uploading" || phase === "finalizing";
    const isReady = phase === "ready";
    const isError = phase === "error";

    const statusLabel = isError
      ? error || "Upload interrupted"
      : peerConnected
        ? isUploading
          ? "Receiver connected • Uploading live..."
          : "Receiver connected • Ready to download"
        : isUploading
          ? "Uploading to R2 • Share 4-digit code"
          : "Ready in Cloud • Waiting for receiver";

    const heartbeatState = isError
      ? "offline"
      : peerConnected
        ? isUploading
          ? "active"
          : "connected"
        : isReady
          ? "completed"
          : "waiting";

    return (
      <div className="smooth-stage-enter space-y-4">
        <HeartbeatStatusBar
          statusLabel={statusLabel}
          state={heartbeatState}
          latencyMs={heartbeatMs}
          rightBadge={
            <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/8 px-2.5 py-1 text-[10px] font-mono font-bold uppercase text-white/75">
              <Lock className="h-3 w-3 text-amber-200" />
              {isReady ? "Live" : "Locked"}
            </span>
          }
        />

        {/* Locked Files Summary */}
        <div className="glass-subcard rounded-2xl p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-white/75">
            <span className="truncate">
              {lockedSession.files.length === 1
                ? lockedSession.files[0].name
                : `${lockedSession.files.length} files locked`}
            </span>
            <span className="shrink-0 font-mono text-amber-200">
              {formatBytes(lockedSession.totalSize)}
            </span>
          </div>

          {lockedSession.files.length > 1 && (
            <div className="max-h-24 overflow-y-auto space-y-1 border-t border-white/10 pt-2">
              {lockedSession.files.map((f, idx) => {
                const st = fileStatuses[idx] ?? "queued";
                return (
                  <div
                    key={`${f.name}-${idx}`}
                    className="flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="truncate text-white/75">{f.name}</span>
                    <span className="shrink-0 font-mono text-[10px] flex items-center gap-2">
                      <span className="text-white/45">{formatBytes(f.size)}</span>
                      <span
                        className={`font-bold uppercase ${
                          st === "done"
                            ? "text-emerald-300"
                            : st === "sending"
                              ? "text-amber-200"
                              : "text-white/40"
                        }`}
                      >
                        {st === "done" ? "Done" : st === "sending" ? "Sending" : "Queued"}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 4-Digit Code Display */}
        <div className="text-center space-y-3 py-1">
          <div className="flex items-center justify-center gap-2.5 sm:gap-4">
            {digits.map((digit, index) => (
              <SlotDigitBubble
                key={`r2-${lockedSession.id}-${index}`}
                index={index}
                targetDigit={digit}
                direction={reelDirections[index]}
              />
            ))}
          </div>

          <button
            type="button"
            onClick={handleCopyCode}
            className="inline-flex min-h-[38px] items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-1.5 text-xs font-bold tracking-wide text-white transition hover:bg-white/15 active:scale-[0.98]"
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

        {/* Upload Telemetry Bar */}
        {transferStats && (
          <TransferProgressBar
            label={
              isReady
                ? "Uploaded & ready for download!"
                : phase === "finalizing"
                  ? "Finalizing & activating 4-digit code..."
                  : lockedSession.files.length > 1
                    ? `Uploading ${currentFileIdx + 1}/${lockedSession.files.length}: ${lockedSession.files[currentFileIdx]?.name ?? ""}`
                    : "F-SYNC Airline is taking off..."
            }
            stats={transferStats}
            variant="upload"
          />
        )}

        {/* Bottom Timer & Actions Row */}
        <div className="glass-subcard rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
          {isReady ? (
            <CountdownRing
              expiresAt={lockedSession.expiresAt}
              compact
              onExpire={handleAutoExpire}
            />
          ) : (
            transferStartedAt && (
              <ElapsedTimer
                running={isUploading}
                startedAt={transferStartedAt}
                stoppedAt={transferStoppedAt}
                label="Upload Time"
              />
            )
          )}

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={handleDeleteOrCancel}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-rose-400/30 bg-rose-500/15 px-3.5 py-2 text-xs font-bold text-rose-200 transition hover:bg-rose-500/25 active:scale-[0.98]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{isReady ? "Delete Now" : "Cancel"}</span>
            </button>

            {isReady && (
              <button
                type="button"
                onClick={() => {
                  liveChannelRef.current?.destroy();
                  liveChannelRef.current = null;
                  setLockedSession(null);
                  setSelectedFiles([]);
                  setTransferStats(null);
                  setTransferStartedAt(null);
                  setTransferStoppedAt(null);
                  setHeartbeatMs(null);
                  setPeerConnected(false);
                }}
                className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/8 px-3.5 py-2 text-xs font-bold text-white/80 transition hover:bg-white/14 hover:text-white active:scale-[0.98]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>New</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {expiredNotice && (
        <div className="smooth-stage-enter mb-4 rounded-2xl border border-amber-300/25 bg-amber-400/10 px-4 py-3 text-xs sm:text-sm font-medium text-amber-100">
          Your previous 10-minute large transfer expired and was purged automatically.
        </div>
      )}

      {error && (
        <div className="smooth-stage-enter mb-4 rounded-2xl border border-rose-400/35 bg-rose-500/15 px-4 py-3 text-xs sm:text-sm font-medium text-rose-100">
          {error}
        </div>
      )}

      <div
        role="button"
        tabIndex={0}
        onClick={() => !preparing && fileInputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && !preparing) {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!preparing) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (!preparing) addFiles(e.dataTransfer.files);
        }}
        className={`group relative cursor-pointer rounded-2xl sm:rounded-3xl border-2 border-dashed p-5 sm:p-8 text-center transition-all duration-300 active:scale-[0.99] ${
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
          disabled={preparing}
        />

        <div className="mx-auto mb-3 flex h-12 w-12 sm:h-14 sm:w-14 items-center justify-center rounded-2xl border border-white/20 bg-gradient-to-br from-amber-400/25 via-orange-500/20 to-violet-500/25 shadow-lg shadow-black/30 transition-transform duration-300 group-hover:scale-105">
          <CloudUpload className="h-6 w-6 text-amber-200" />
        </div>

        <p className="font-display text-base sm:text-xl font-extrabold tracking-tight text-white">
          {selectedFiles.length > 0 ? "Add more large files" : "Drop large files here"}
        </p>
        <p className="mt-1 text-xs sm:text-sm font-medium text-white/50">
          Share 10 GB+ files • Works on 4G/5G & Wi-Fi
        </p>
      </div>

      {/* Smoothly expanding selected-files list */}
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

              <div className="max-h-32 overflow-y-auto space-y-1.5">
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
                      onClick={() =>
                        setSelectedFiles((prev) => prev.filter((_, i) => i !== idx))
                      }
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

      <button
        type="button"
        disabled={selectedFiles.length === 0 || preparing}
        onClick={() => void handleReadyAndUpload()}
        className="mt-5 w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-amber-300 via-orange-400 to-fuchsia-500 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-xl shadow-orange-950/40 transition-all duration-200 hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <span className="flex items-center justify-center gap-2">
          {preparing ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Preparing...</span>
            </>
          ) : (
            <>
              <Lock className="h-4.5 w-4.5" />
              <span>
                {selectedFiles.length > 1 ? `Send (${selectedFiles.length} files)` : "Send"}
              </span>
            </>
          )}
        </span>
      </button>
    </div>
  );
}

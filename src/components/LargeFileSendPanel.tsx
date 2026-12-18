"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CloudUpload,
  Copy,
  File as FileIcon,
  Loader2,
  Lock,
  RotateCcw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { formatBytes } from "@/lib/constants";
import { MAX_FILES_PER_TRANSFER } from "@/lib/transfer-manifest";
import { createSpeedTracker } from "@/lib/transfer-progress";
import {
  type P2PSenderStatus,
  createP2PSenderSession,
  warmP2PStack,
} from "@/lib/webrtc-p2p";
import { CountdownRing } from "./CountdownRing";
import { ElapsedTimer } from "./ElapsedTimer";
import { HeartbeatStatusBar } from "./HeartbeatStatusBar";
import { type ReelDirection, SlotDigitBubble } from "./SlotDigitBubble";
import { TransferProgressBar, type TransferStats } from "./TransferProgressBar";

interface LockedSessionMeta {
  id: string;
  code: string;
  deleteToken: string;
  expiresAt: string;
  files: File[];
  totalSize: number;
}

type FileItemStatus = "queued" | "sending" | "done";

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
  const p2pSessionRef = useRef<ReturnType<typeof createP2PSenderSession> | null>(null);

  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [lockedSession, setLockedSession] = useState<LockedSessionMeta | null>(null);
  const [connStatus, setConnStatus] = useState<P2PSenderStatus>("waiting");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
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

  // Pre-warm Supabase Realtime & ICE stack as soon as Large Files panel mounts
  useEffect(() => {
    warmP2PStack();
    void fetch("/api/warmup").catch(() => {});
  }, []);

  // Accept files handed over from the Small Files >50 MB suggestion strip
  useEffect(() => {
    if (initialFiles && initialFiles.length > 0 && !lockedSession) {
      setSelectedFiles(initialFiles);
      onConsumeInitialFiles?.();
      warmP2PStack();
      void fetch("/api/warmup").catch(() => {});
    }
  }, [initialFiles, lockedSession, onConsumeInitialFiles]);

  const cleanupRemoteReservation = useCallback((id: string, deleteToken: string) => {
    void fetch(`/api/transfers/${encodeURIComponent(id)}`, {
      method: "DELETE",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deleteToken }),
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const onBeforeUnload = () => {
      p2pSessionRef.current?.notifyClosing();
      if (lockedSession) {
        cleanupRemoteReservation(lockedSession.id, lockedSession.deleteToken);
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [lockedSession, cleanupRemoteReservation]);

  useEffect(() => {
    return () => {
      p2pSessionRef.current?.destroy();
    };
  }, []);

  const addFiles = (incoming: FileList | File[] | null) => {
    setError(null);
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

    setSelectedFiles(merged);
    warmP2PStack();
    void fetch("/api/warmup").catch(() => {});
  };

  const handleReady = async () => {
    if (selectedFiles.length === 0 || preparing) return;

    setPreparing(true);
    setError(null);
    setReelDirections(pickRandomDirections());

    try {
      const res = await fetch("/api/transfers/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "p2p",
          files: selectedFiles.map((f) => ({
            fileName: f.name,
            fileSize: f.size,
            mimeType: f.type || "application/octet-stream",
          })),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Could not initialize transfer.");
      }

      const filesSnapshot = [...selectedFiles];
      const totalSize = filesSnapshot.reduce((s, f) => s + f.size, 0);

      setLockedSession({
        id: data.id,
        code: data.code,
        deleteToken: data.deleteToken,
        expiresAt: data.expiresAt,
        files: filesSnapshot,
        totalSize,
      });
      setConnStatus("waiting");
      setStatusMessage(null);
      setHeartbeatMs(null);
      setFileStatuses(filesSnapshot.map(() => "queued"));
      setTransferStats(null);
      setTransferStartedAt(null);
      setTransferStoppedAt(null);

      const tracker = createSpeedTracker(totalSize);
      let lastTrackedFileIdx = -1;
      let lastTrackedDone = false;

      p2pSessionRef.current?.destroy();
      p2pSessionRef.current = createP2PSenderSession(data.code, filesSnapshot, {
        onStatusChange: (status, msg) => {
          setConnStatus(status);
          setStatusMessage(msg ?? null);
          if (status === "error" && msg) {
            setError(msg);
          } else if (status === "connected" || status === "sending") {
            setError(null);
          }
          if (status === "completed") {
            setTransferStoppedAt(Date.now());
            cleanupRemoteReservation(data.id, data.deleteToken);
          } else if (status === "peer-offline") {
            setHeartbeatMs(null);
            setTransferStoppedAt((prev) => prev ?? Date.now());
          }
        },
        onHeartbeat: (ms) => setHeartbeatMs(ms),
        onProgress: (batchSent, fileIndex, _fileSent, fileDone) => {
          if (fileIndex !== lastTrackedFileIdx || fileDone !== lastTrackedDone) {
            lastTrackedFileIdx = fileIndex;
            lastTrackedDone = fileDone;
            setCurrentFileIdx(fileIndex);
            setFileStatuses((prev) =>
              prev.map((st, idx) =>
                idx < fileIndex
                  ? "done"
                  : idx === fileIndex
                    ? fileDone
                      ? "done"
                      : "sending"
                    : st
              )
            );
          }
          setTransferStats(
            tracker.sample(
              batchSent,
              fileDone && fileIndex === filesSnapshot.length - 1
            )
          );
        },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to prepare transfer.");
    } finally {
      setPreparing(false);
    }
  };

  const handleStartSend = async () => {
    if (!p2pSessionRef.current || !lockedSession || connStatus !== "connected") return;
    setError(null);
    setTransferStartedAt(Date.now());
    setTransferStoppedAt(null);
    setTransferStats({
      percent: 0,
      loadedBytes: 0,
      totalBytes: lockedSession.totalSize,
      speedBps: 0,
    });

    try {
      await p2pSessionRef.current.startSending();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Transfer interrupted.");
    }
  };

  const handleCancelOrNew = () => {
    p2pSessionRef.current?.destroy();
    p2pSessionRef.current = null;
    if (lockedSession) {
      cleanupRemoteReservation(lockedSession.id, lockedSession.deleteToken);
    }
    setLockedSession(null);
    setSelectedFiles([]);
    setTransferStats(null);
    setTransferStartedAt(null);
    setTransferStoppedAt(null);
    setHeartbeatMs(null);
    setError(null);
  };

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
    const isTransferActive = connStatus === "sending";
    const isCompleted = connStatus === "completed";
    const isOffline = connStatus === "peer-offline";
    const isConnected = connStatus === "connected";

    const statusLabel =
      connStatus === "waiting"
        ? "Waiting to connect..."
        : isConnected
          ? "User connected"
          : isTransferActive
            ? "Sending live..."
            : isCompleted
              ? "Transfer complete!"
              : isOffline
                ? statusMessage || "Downloader is offline"
                : statusMessage || "Connection error";

    const heartbeatState =
      isOffline || connStatus === "error"
        ? "offline"
        : isCompleted
          ? "completed"
          : isTransferActive
            ? "active"
            : isConnected
              ? "connected"
              : "waiting";

    return (
      <div className="smooth-stage-enter space-y-4">
        {!isCompleted && (
          <div className="flex items-center gap-2.5 rounded-2xl border border-amber-400/35 bg-amber-500/12 px-3.5 py-2.5 text-xs font-semibold text-amber-100">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
            <span>Keep this browser and page open until transfer completes.</span>
          </div>
        )}

        {error && (
          <div className="rounded-2xl border border-rose-400/35 bg-rose-500/15 px-3.5 py-2.5 text-xs font-medium text-rose-100">
            {error}
          </div>
        )}

        <HeartbeatStatusBar
          statusLabel={statusLabel}
          state={heartbeatState}
          latencyMs={heartbeatMs}
          rightBadge={
            <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/8 px-2.5 py-1 text-[10px] font-mono font-bold uppercase text-white/75">
              <Lock className="h-3 w-3 text-amber-200" />
              Locked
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
                        {st === "done" ? "Done" : st === "sending" ? "Sending" : "Ready"}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 4-Digit Code Display */}
        {!isTransferActive && !isCompleted && (
          <div className="text-center space-y-3 py-1">
            <div className="flex items-center justify-center gap-2.5 sm:gap-4">
              {digits.map((digit, index) => (
                <SlotDigitBubble
                  key={`lf-${lockedSession.id}-${index}`}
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
        )}

        {/* Active Transfer Progress */}
        {transferStats && (
          <TransferProgressBar
            label={
              isCompleted
                ? "Transfer complete!"
                : lockedSession.files.length > 1
                  ? `Sending ${currentFileIdx + 1}/${lockedSession.files.length}: ${lockedSession.files[currentFileIdx]?.name ?? ""}`
                  : "F-SYNC Airline is taking off..."
            }
            stats={transferStats}
            variant="upload"
          />
        )}

        {/* Bottom Timer & Actions Row */}
        <div className="glass-subcard rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
          {transferStartedAt ? (
            <ElapsedTimer
              running={isTransferActive}
              startedAt={transferStartedAt}
              stoppedAt={transferStoppedAt}
              label="Transfer Time"
            />
          ) : (
            <CountdownRing
              expiresAt={lockedSession.expiresAt}
              compact
              onExpire={() => {
                if (connStatus === "waiting" || connStatus === "peer-offline") {
                  handleCancelOrNew();
                  setError("10-minute pairing window expired.");
                }
              }}
            />
          )}

          <div className="flex items-center gap-2 ml-auto">
            {!isTransferActive && !isCompleted && (
              <button
                type="button"
                disabled={!isConnected}
                onClick={() => void handleStartSend()}
                className="min-h-[42px] inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-300 via-orange-400 to-fuchsia-500 px-5 py-2 text-xs sm:text-sm font-display font-extrabold text-slate-950 shadow-lg shadow-orange-950/30 transition hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send className="h-4 w-4" />
                <span>Send</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleCancelOrNew}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-rose-400/30 bg-rose-500/15 px-3.5 py-2 text-xs font-bold text-rose-200 transition hover:bg-rose-500/25 active:scale-[0.98]"
            >
              {isCompleted ? (
                <>
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>New</span>
                </>
              ) : (
                <>
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Cancel</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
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
          Share 10 GB+ files directly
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
        onClick={() => void handleReady()}
        className="mt-5 w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-amber-300 via-orange-400 to-fuchsia-500 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-xl shadow-orange-950/40 transition-all duration-200 hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <span className="flex items-center justify-center gap-2">
          {preparing ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Locking...</span>
            </>
          ) : (
            <>
              <Lock className="h-4.5 w-4.5" />
              <span>
                {selectedFiles.length > 1 ? `Ready (${selectedFiles.length} files)` : "Ready"}
              </span>
            </>
          )}
        </span>
      </button>
    </div>
  );
}

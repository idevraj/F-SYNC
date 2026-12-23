"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDownToLine,
  CheckCircle2,
  ClipboardPaste,
  File as FileIcon,
  FolderOutput,
  KeyRound,
  Loader2,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { formatBytes } from "@/lib/constants";
import {
  type R2FileMeta,
  type SaveTarget,
  createR2LiveChannel,
  downloadFileFromR2Streamed,
  promptDiskSaveTarget,
  supportsDiskStreaming,
  warmR2Stack,
} from "@/lib/r2-transfer";
import { createSpeedTracker } from "@/lib/transfer-progress";
import { CountdownRing } from "./CountdownRing";
import { ElapsedTimer } from "./ElapsedTimer";
import { HeartbeatStatusBar } from "./HeartbeatStatusBar";
import { TransferProgressBar, type TransferStats } from "./TransferProgressBar";

type FileReceiveStatus = "waiting" | "saving" | "saved";

interface LargeFileReceivePanelProps {
  initialCode?: string | null;
  onConsumeInitialCode?: () => void;
  onSwitchToSmall?: (code?: string) => void;
}

export function LargeFileReceivePanel({
  initialCode,
  onConsumeInitialCode,
  onSwitchToSmall,
}: LargeFileReceivePanelProps) {
  const [digits, setDigits] = useState<string[]>(["", "", "", ""]);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const lookupAbortRef = useRef<AbortController | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const liveChannelRef = useRef<ReturnType<typeof createR2LiveChannel> | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const warmedRef = useRef(false);
  const autoSwitchedRef = useRef(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [wrongTierHint, setWrongTierHint] = useState(false);

  const [activeCode, setActiveCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [uploadReady, setUploadReady] = useState(false);
  const [senderOnline, setSenderOnline] = useState(false);
  const [heartbeatMs, setHeartbeatMs] = useState<number | null>(null);

  const [manifestFiles, setManifestFiles] = useState<R2FileMeta[]>([]);
  const [totalSize, setTotalSize] = useState(0);
  const [fileStatuses, setFileStatuses] = useState<FileReceiveStatus[]>([]);
  const [currentFileIdx, setCurrentFileIdx] = useState(0);
  const [saveTarget, setSaveTarget] = useState<SaveTarget | null>(null);

  const [downloading, setDownloading] = useState(false);
  const [downloadDone, setDownloadDone] = useState(false);
  const [transferStats, setTransferStats] = useState<TransferStats | null>(null);
  const [transferStartedAt, setTransferStartedAt] = useState<number | null>(null);
  const [transferStoppedAt, setTransferStoppedAt] = useState<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const warmConnection = useCallback(() => {
    warmR2Stack();
    if (warmedRef.current) return;
    warmedRef.current = true;
    void fetch("/api/warmup").catch(() => {});
  }, []);

  useEffect(() => {
    warmConnection();
    return () => {
      stopPolling();
      downloadAbortRef.current?.abort();
      liveChannelRef.current?.destroy();
    };
  }, [warmConnection, stopPolling]);

  const refreshReadyUrls = useCallback(async (code: string) => {
    try {
      const res = await fetch("/api/transfers/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (res.status === 404 || res.status === 410) {
        stopPolling();
        liveChannelRef.current?.destroy();
        liveChannelRef.current = null;
        setActiveCode(null);
        setManifestFiles([]);
        setUploadReady(false);
        setCodeError("Invalid / Expired Code");
        return true;
      }
      if (!res.ok) return false;
      const data = await res.json();
      if (data.mode === "r2" && data.ready === true) {
        setManifestFiles(Array.isArray(data.files) ? (data.files as R2FileMeta[]) : []);
        setExpiresAt(data.expiresAt ?? null);
        setUploadReady(true);
        setTransferStats(null);
        stopPolling();
        return true;
      }
    } catch {
      // Ignore transient poll errors
    }
    return false;
  }, [stopPolling]);

  const attachSession = useCallback(
    (
      code: string,
      files: R2FileMeta[],
      total: number,
      ready: boolean,
      expiry: string | null
    ) => {
      liveChannelRef.current?.destroy();
      stopPolling();

      setActiveCode(code);
      setManifestFiles(files);
      setTotalSize(total);
      setExpiresAt(expiry);
      setUploadReady(ready);
      setFileStatuses(files.map(() => "waiting"));
      setDownloading(false);
      setDownloadDone(false);
      setTransferStats(null);
      setTransferStartedAt(null);
      setTransferStoppedAt(null);
      setHeartbeatMs(null);
      setSenderOnline(false);

      liveChannelRef.current = createR2LiveChannel(code, "receiver", {
        onPeerPresence: (connected) => {
          setSenderOnline(connected);
          if (!connected) setHeartbeatMs(null);
        },
        onHeartbeat: (ms) => setHeartbeatMs(ms),
        onUploadProgress: (stats) => {
          setTransferStats({
            percent: stats.percent,
            loadedBytes: stats.loadedBytes,
            totalBytes: stats.totalBytes,
            speedBps: stats.speedBps,
            etaSeconds: stats.etaSeconds,
          });
          setCurrentFileIdx(stats.fileIndex);
        },
        onUploadReady: () => {
          void refreshReadyUrls(code);
        },
        onPeerOffline: () => {
          setSenderOnline(false);
          setHeartbeatMs(null);
        },
      });

      if (!ready) {
        pollTimerRef.current = setInterval(() => {
          void refreshReadyUrls(code);
        }, 3000);
      }
    },
    [refreshReadyUrls, stopPolling]
  );

  const lookupCode = useCallback(
    async (fullCode: string) => {
      if (!/^\d{4}$/.test(fullCode)) return;

      lookupAbortRef.current?.abort();
      const controller = new AbortController();
      lookupAbortRef.current = controller;

      setLoading(true);
      setError(null);
      setCodeError(null);
      setWrongTierHint(false);
      setPasteNotice(null);

      try {
        const res = await fetch("/api/transfers/lookup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: fullCode }),
          signal: controller.signal,
        });

        const data = await res.json();
        if (!res.ok) {
          if (res.status === 404 || res.status === 410 || res.status === 400) {
            setCodeError(data.error || "Invalid / Expired Code");
            return;
          }
          throw new Error(data.error || "Transfer unavailable.");
        }

        if (data.mode !== "r2") {
          if (autoSwitchedRef.current && onSwitchToSmall) {
            autoSwitchedRef.current = false;
            onSwitchToSmall(fullCode);
            return;
          }
          setWrongTierHint(true);
          setCodeError("Small File Code");
          return;
        }

        const files = Array.isArray(data.files) ? (data.files as R2FileMeta[]) : [];
        const total =
          typeof data.totalSize === "number"
            ? data.totalSize
            : files.reduce((s, f) => s + f.size, 0);

        attachSession(
          data.code,
          files,
          total,
          data.ready === true,
          typeof data.expiresAt === "string" ? data.expiresAt : null
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Failed to verify code.");
      } finally {
        if (lookupAbortRef.current === controller) {
          setLoading(false);
        }
      }
    },
    [attachSession, onSwitchToSmall]
  );

  const handleDownload = async () => {
    if (!activeCode || !uploadReady || downloading || manifestFiles.length === 0) return;

    setDownloading(true);
    setDownloadDone(false);
    setError(null);
    setFileStatuses(manifestFiles.map(() => "waiting"));
    setCurrentFileIdx(0);
    setTransferStartedAt(Date.now());
    setTransferStoppedAt(null);
    setTransferStats({
      percent: 0,
      loadedBytes: 0,
      totalBytes: totalSize,
      speedBps: 0,
    });

    const controller = new AbortController();
    downloadAbortRef.current = controller;

    try {
      let filesToDownload = manifestFiles;
      if (filesToDownload.some((f) => !f.downloadUrl)) {
        const res = await fetch("/api/transfers/lookup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: activeCode }),
          signal: controller.signal,
        });
        const fresh = await res.json();
        if (!res.ok) {
          throw new Error(fresh.error || "Download link expired.");
        }
        filesToDownload = (fresh.files ?? []) as R2FileMeta[];
        setManifestFiles(filesToDownload);
      }

      const tracker = createSpeedTracker(totalSize);
      let completedBytes = 0;
      let lastUiEmit = 0;

      for (let i = 0; i < filesToDownload.length; i++) {
        const item = filesToDownload[i];
        if (!item.downloadUrl) {
          throw new Error(`Missing download link for "${item.name}".`);
        }

        setCurrentFileIdx(i);
        setFileStatuses((prev) =>
          prev.map((st, idx) => (idx === i ? "saving" : st))
        );

        await downloadFileFromR2Streamed(
          item.downloadUrl,
          item.name,
          item.size,
          item.mimeType,
          (loaded) => {
            const batchLoaded = completedBytes + loaded;
            const isFinal = i === filesToDownload.length - 1 && loaded >= item.size;
            const now = performance.now();
            if (!isFinal && now - lastUiEmit < 70) return;
            lastUiEmit = now;
            setTransferStats(tracker.sample(batchLoaded, isFinal));
          },
          controller.signal,
          saveTarget
        );

        completedBytes += item.size;
        setFileStatuses((prev) =>
          prev.map((st, idx) => (idx === i ? "saved" : st))
        );

        if (i < filesToDownload.length - 1) {
          await new Promise((r) => setTimeout(r, 150));
        }
      }

      setTransferStats(tracker.sample(totalSize, true));
      setTransferStoppedAt(Date.now());
      setDownloadDone(true);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Download failed.");
      setTransferStoppedAt(Date.now());
    } finally {
      setDownloading(false);
    }
  };

  useEffect(() => {
    if (!initialCode || !/^\d{4}$/.test(initialCode)) return;
    autoSwitchedRef.current = true;
    setDigits(initialCode.split(""));
    onConsumeInitialCode?.();
    void lookupCode(initialCode);
  }, [initialCode, onConsumeInitialCode, lookupCode]);

  const retryFromCodeError = useCallback((initialDigit = "") => {
    autoSwitchedRef.current = false;
    setCodeError(null);
    setWrongTierHint(false);
    setError(null);
    setPasteNotice(null);
    if (initialDigit) {
      setDigits([initialDigit, "", "", ""]);
      requestAnimationFrame(() => inputRefs.current[1]?.focus());
    } else {
      setDigits(["", "", "", ""]);
      requestAnimationFrame(() => inputRefs.current[0]?.focus());
    }
  }, []);

  useEffect(() => {
    if (!codeError || activeCode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        retryFromCodeError(e.key);
      } else if (e.key === "Backspace" || e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        retryFromCodeError();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [codeError, activeCode, retryFromCodeError]);

  const applyPastedText = useCallback(
    (rawText: string) => {
      const cleaned = rawText.replace(/\D/g, "").slice(0, 4);
      if (!cleaned) {
        setPasteNotice("No 4-digit code found in clipboard.");
        setTimeout(() => setPasteNotice(null), 2200);
        inputRefs.current[0]?.focus();
        return;
      }
      const next = ["", "", "", ""];
      cleaned.split("").forEach((ch, idx) => {
        next[idx] = ch;
      });
      setDigits(next);
      setError(null);
      setCodeError(null);
      setWrongTierHint(false);
      setPasteNotice(null);
      if (cleaned.length === 4) {
        inputRefs.current[3]?.focus();
        void lookupCode(cleaned);
      } else {
        inputRefs.current[cleaned.length]?.focus();
      }
    },
    [lookupCode]
  );

  const handlePasteButtonClick = async () => {
    warmConnection();
    setCodeError(null);
    setError(null);
    try {
      const text = await navigator.clipboard.readText();
      applyPastedText(text);
    } catch {
      setPasteNotice("Press Ctrl+V or long-press box 1 to paste.");
      setTimeout(() => setPasteNotice(null), 2600);
      inputRefs.current[0]?.focus();
    }
  };

  const handleDigitChange = (index: number, raw: string) => {
    warmConnection();
    autoSwitchedRef.current = false;
    const clean = raw.replace(/\D/g, "");
    setError(null);
    setCodeError(null);
    setWrongTierHint(false);
    setPasteNotice(null);

    if (!clean) {
      const next = [...digits];
      next[index] = "";
      setDigits(next);
      return;
    }

    if (clean.length > 1) {
      applyPastedText(clean);
      return;
    }

    const next = [...digits];
    next[index] = clean;
    setDigits(next);

    if (index < 3) {
      inputRefs.current[index + 1]?.focus();
    }
    if (next.every((d) => d !== "")) {
      void lookupCode(next.join(""));
    }
  };

  const handleKeyDown = (index: number, event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Backspace" && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowLeft" && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowRight" && index < 3) {
      inputRefs.current[index + 1]?.focus();
    } else if (event.key === "Enter" && digits.every((d) => d !== "")) {
      void lookupCode(digits.join(""));
    }
  };

  const handleChooseDiskDestination = async () => {
    if (manifestFiles.length === 0) return;
    try {
      const target = await promptDiskSaveTarget(manifestFiles);
      if (target) {
        setSaveTarget(target);
      }
    } catch {
      // User cancelled picker — stays on browser download fallback
    }
  };

  const resetReceive = () => {
    downloadAbortRef.current?.abort();
    liveChannelRef.current?.destroy();
    liveChannelRef.current = null;
    stopPolling();
    setActiveCode(null);
    setManifestFiles([]);
    setTotalSize(0);
    setFileStatuses([]);
    setSaveTarget(null);
    setExpiresAt(null);
    setUploadReady(false);
    setSenderOnline(false);
    setDownloading(false);
    setDownloadDone(false);
    setTransferStats(null);
    setTransferStartedAt(null);
    setTransferStoppedAt(null);
    setHeartbeatMs(null);
    setError(null);
    setCodeError(null);
    setWrongTierHint(false);
    setDigits(["", "", "", ""]);
    setTimeout(() => inputRefs.current[0]?.focus(), 50);
  };

  if (activeCode) {
    const statusLabel = error
      ? error
      : downloadDone
        ? "Download complete!"
        : downloading
          ? "Downloading from R2..."
          : uploadReady
            ? senderOnline
              ? "Uploader online • Ready to download"
              : "Ready in Cloud • Tap Download"
            : senderOnline
              ? "Uploader sending to cloud..."
              : "Waiting for uploader to finish...";

    const heartbeatState = error
      ? "offline"
      : downloadDone
        ? "completed"
        : downloading || (!uploadReady && senderOnline)
          ? "active"
          : uploadReady || senderOnline
            ? "connected"
            : "waiting";

    return (
      <div className="smooth-stage-enter space-y-4">
        <HeartbeatStatusBar
          statusLabel={statusLabel}
          state={heartbeatState}
          latencyMs={heartbeatMs}
          rightBadge={
            <button
              type="button"
              onClick={resetReceive}
              className="rounded-xl border border-white/15 bg-white/8 p-1.5 text-white/70 transition hover:bg-white/15 hover:text-white"
              title="Enter another code"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          }
        />

        {/* Matched File Details */}
        {manifestFiles.length > 0 && (
          <div className="vault-unlock-pop glass-subcard rounded-3xl p-4 space-y-3 border-cyan-300/35">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-cyan-400/25 to-emerald-400/25 border border-cyan-300/40 px-3 py-1 text-[11px] font-extrabold tracking-[0.14em] text-cyan-100 uppercase">
                <Sparkles className="h-3.5 w-3.5 text-cyan-200" />
                Code {activeCode} • {uploadReady ? "Ready" : "Verified"}
              </span>
              <span className="font-mono text-xs font-bold text-cyan-200">
                {formatBytes(totalSize)}
              </span>
            </div>

            <div className="max-h-32 overflow-y-auto space-y-1.5">
              {manifestFiles.map((item, idx) => {
                const st = fileStatuses[idx] ?? "waiting";
                return (
                  <div
                    key={`${item.name}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-xl bg-white/[0.04] border border-white/8 px-3 py-2 text-xs"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <FileIcon className="h-3.5 w-3.5 shrink-0 text-cyan-200" />
                      <span className="truncate font-semibold text-white">
                        {item.name}
                      </span>
                    </span>
                    <span className="shrink-0 flex items-center gap-2 font-mono text-[10px]">
                      <span className="text-white/50">{formatBytes(item.size)}</span>
                      {(downloading || downloadDone) && (
                        <span
                          className={`font-bold uppercase ${
                            st === "saved"
                              ? "text-emerald-300"
                              : st === "saving"
                                ? "text-cyan-200"
                                : "text-white/40"
                          }`}
                        >
                          {st === "saved"
                            ? "Saved"
                            : st === "saving"
                              ? "Saving"
                              : "Queued"}
                        </span>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>

            {uploadReady && !downloading && !downloadDone && supportsDiskStreaming() && (
              <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-3">
                <span className="text-[11px] font-medium text-white/65 truncate">
                  {saveTarget
                    ? `Streaming to: ${saveTarget.label}`
                    : totalSize > 1.5 * 1024 * 1024 * 1024
                      ? "Recommended for 1.5 GB+ files:"
                      : "Optional direct disk save:"}
                </span>
                <button
                  type="button"
                  onClick={() => void handleChooseDiskDestination()}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-cyan-300/35 bg-cyan-400/15 px-3 py-1.5 text-[11px] font-bold text-cyan-100 transition hover:bg-cyan-400/25"
                >
                  <FolderOutput className="h-3.5 w-3.5" />
                  <span>{saveTarget ? "Change Folder" : "Save to Disk"}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Live Telemetry Bar (mirrors uploader progress before ready, or download progress) */}
        {transferStats && (
          <TransferProgressBar
            label={
              !uploadReady
                ? "Uploader sending to cloud..."
                : downloadDone
                  ? "Download complete!"
                  : manifestFiles.length > 1
                    ? `Downloading ${currentFileIdx + 1}/${manifestFiles.length}: ${manifestFiles[currentFileIdx]?.name ?? ""}`
                    : "Downloading file..."
            }
            stats={transferStats}
            variant={!uploadReady ? "upload" : "download"}
          />
        )}

        {/* Bottom Timer & Status */}
        <div className="glass-subcard rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
          {transferStartedAt ? (
            <ElapsedTimer
              running={downloading}
              startedAt={transferStartedAt}
              stoppedAt={transferStoppedAt}
              label="Transfer Time"
            />
          ) : uploadReady && expiresAt ? (
            <CountdownRing
              expiresAt={expiresAt}
              compact
              onExpire={() => {
                resetReceive();
                setCodeError("Invalid / Expired Code");
              }}
            />
          ) : (
            <span className="text-xs font-semibold text-white/65">
              10m timer starts after upload
            </span>
          )}

          {downloadDone ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300/30 bg-emerald-400/15 px-3 py-1 text-[11px] font-bold tracking-wider text-emerald-200 uppercase">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Saved
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-300/30 bg-cyan-400/15 px-3 py-1 text-[11px] font-bold tracking-wider text-cyan-200 uppercase">
              {uploadReady ? "Verified" : "Syncing"}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => void handleDownload()}
          disabled={!uploadReady || downloading}
          className="w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-cyan-300 via-sky-400 to-indigo-400 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-xl shadow-cyan-950/40 transition-all duration-200 hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <span className="flex items-center justify-center gap-2">
            {downloading ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" />
                <span>Downloading...</span>
              </>
            ) : !uploadReady ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" />
                <span>Waiting for Upload to Finish...</span>
              </>
            ) : (
              <>
                <ArrowDownToLine className="h-5 w-5" />
                <span>
                  {downloadDone
                    ? "Download Again"
                    : manifestFiles.length > 1
                      ? `Download All (${manifestFiles.length} files)`
                      : "Download File"}
                </span>
              </>
            )}
          </span>
        </button>
      </div>
    );
  }

  const codeComplete = digits.every((d) => d !== "");

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-2xl border border-rose-400/35 bg-rose-500/15 px-4 py-3 text-xs sm:text-sm font-medium text-rose-100">
          {error}
        </div>
      )}

      <div className="text-center">
        <p className="font-display text-base sm:text-xl font-extrabold tracking-tight text-white">
          Enter 4-Digit Code
        </p>
      </div>

      <div className="relative min-h-[4rem] sm:min-h-[6rem] flex items-center justify-center [perspective:900px]">
        <div
          className={`w-full flex items-center justify-center gap-2.5 sm:gap-4 ${
            codeError ? "pointer-events-none select-none" : ""
          }`}
        >
          {digits.map((digit, idx) => {
            const splitClass = codeError
              ? idx < 2
                ? "pin-split-left"
                : "pin-split-right"
              : "";

            return (
              <input
                key={idx}
                ref={(el) => {
                  inputRefs.current[idx] = el;
                }}
                type="text"
                inputMode="numeric"
                autoComplete={idx === 0 ? "one-time-code" : "off"}
                pattern="[0-9]*"
                maxLength={4}
                value={digit}
                onFocus={warmConnection}
                onChange={(e) => handleDigitChange(idx, e.target.value)}
                onKeyDown={(e) => handleKeyDown(idx, e)}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData("text");
                  if (!pasted) return;
                  e.preventDefault();
                  applyPastedText(pasted);
                }}
                aria-label={`Code digit ${idx + 1}`}
                placeholder="•"
                tabIndex={codeError ? -1 : 0}
                className={`glass-digit h-16 flex-1 max-w-[4.25rem] sm:h-24 sm:max-w-[5rem] rounded-2xl text-center font-mono text-3xl sm:text-5xl font-extrabold text-white placeholder:text-white/20 outline-none transition focus:border-cyan-300/80 focus:ring-2 focus:ring-cyan-300/30 ${
                  loading ? "border-cyan-300/60 ring-2 ring-cyan-300/30 animate-pulse" : ""
                } ${splitClass}`}
              />
            );
          })}
        </div>

        {codeError && (
          <button
            type="button"
            onClick={() => {
              if (wrongTierHint && onSwitchToSmall) {
                onSwitchToSmall();
                return;
              }
              retryFromCodeError();
            }}
            className="invalid-code-pop absolute inset-0 mx-auto my-auto flex flex-col items-center justify-center gap-1 rounded-2xl border border-rose-400/55 bg-rose-950/90 px-5 py-3 text-center shadow-2xl shadow-rose-950/50 transition-colors hover:bg-rose-950 active:scale-[0.98]"
          >
            <span className="inline-flex items-center gap-2 font-display text-sm sm:text-base font-extrabold tracking-wide text-rose-100">
              <AlertCircle className="h-4.5 w-4.5 text-rose-300 shrink-0" />
              <span>{codeError}</span>
            </span>
            <span className="text-[11px] font-semibold tracking-wider text-rose-200/75 uppercase">
              {wrongTierHint ? "Tap to switch to Small Files" : "Tap or type to retry"}
            </span>
          </button>
        )}
      </div>

      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={() => void handlePasteButtonClick()}
          disabled={loading}
          className="inline-flex min-h-[38px] items-center gap-2 rounded-full border border-white/18 bg-white/8 px-4 py-1.5 text-xs font-bold tracking-wide text-white/85 transition hover:bg-white/14 hover:text-white active:scale-[0.97] disabled:opacity-45"
        >
          <ClipboardPaste className="h-3.5 w-3.5 text-cyan-300" />
          <span>Paste Code</span>
        </button>

        {pasteNotice && (
          <p className="text-[11px] font-medium text-amber-200/85">{pasteNotice}</p>
        )}
      </div>

      <button
        type="button"
        disabled={!codeComplete || loading || Boolean(codeError)}
        onClick={() => void lookupCode(digits.join(""))}
        className="w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-amber-300 via-orange-400 to-fuchsia-500 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-xl shadow-orange-950/40 transition-all duration-200 hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <span className="flex items-center justify-center gap-2">
          {loading ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Unlocking...</span>
            </>
          ) : (
            <>
              <KeyRound className="h-5 w-5" />
              <span>Unlock File</span>
            </>
          )}
        </span>
      </button>
    </div>
  );
}

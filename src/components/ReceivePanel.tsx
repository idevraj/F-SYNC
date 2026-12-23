"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDownToLine,
  CheckCircle2,
  ClipboardPaste,
  File as FileIcon,
  KeyRound,
  Loader2,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { formatBytes } from "@/lib/constants";
import { createSpeedTracker } from "@/lib/transfer-progress";
import { CountdownRing } from "./CountdownRing";
import { TransferProgressBar, type TransferStats } from "./TransferProgressBar";

interface RemoteFileEntry {
  index: number;
  fileName: string;
  fileSize: number;
  mimeType: string;
  downloadUrl?: string;
}

interface FoundTransfer {
  code: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  expiresAt: string;
  downloadCount: number;
  files: RemoteFileEntry[];
}

type DownloadItemStatus = "waiting" | "downloading" | "saved";

function triggerBlobDownload(blobUrl: string, fileName: string) {
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

async function downloadSingleFileStreamed(
  signedUrl: string,
  fileName: string,
  expectedSize: number,
  mimeType: string,
  onFileBytesLoaded: (loadedBytes: number) => void
): Promise<void> {
  let receivedAnyChunk = false;

  try {
    const response = await fetch(signedUrl);
    if (!response.ok || !response.body) {
      throw new Error(`Download failed (${response.status}).`);
    }

    const headerLen = Number(response.headers.get("content-length") || 0);
    const totalBytes = headerLen > 0 ? headerLen : expectedSize;
    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let loadedBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        receivedAnyChunk = true;
        chunks.push(new Uint8Array(value));
        loadedBytes += value.byteLength;
        onFileBytesLoaded(Math.min(loadedBytes, totalBytes || loadedBytes));
      }
    }

    onFileBytesLoaded(totalBytes || loadedBytes);

    const blob = new Blob(chunks, { type: mimeType || "application/octet-stream" });
    const objectUrl = URL.createObjectURL(blob);
    triggerBlobDownload(objectUrl, fileName);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  } catch (err) {
    if (!receivedAnyChunk) {
      triggerBlobDownload(signedUrl, fileName);
      onFileBytesLoaded(expectedSize);
      return;
    }
    throw err;
  }
}

interface ReceivePanelProps {
  initialCode?: string | null;
  onConsumeInitialCode?: () => void;
  onSwitchToLarge?: (code?: string) => void;
}

export function ReceivePanel({
  initialCode,
  onConsumeInitialCode,
  onSwitchToLarge,
}: ReceivePanelProps) {
  const [digits, setDigits] = useState<string[]>(["", "", "", ""]);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const lookupAbortRef = useRef<AbortController | null>(null);
  const warmedRef = useRef(false);
  const autoSwitchedRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadDone, setDownloadDone] = useState(false);
  const [downloadStatuses, setDownloadStatuses] = useState<DownloadItemStatus[]>([]);
  const [currentDownloadIdx, setCurrentDownloadIdx] = useState(0);
  const [downloadStats, setDownloadStats] = useState<TransferStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [wrongTierHint, setWrongTierHint] = useState(false);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [found, setFound] = useState<FoundTransfer | null>(null);

  const warmConnection = useCallback(() => {
    if (warmedRef.current) return;
    warmedRef.current = true;
    void fetch("/api/warmup").catch(() => {});
  }, []);

  const lookupCode = useCallback(async (fullCode: string) => {
    if (!/^\d{4}$/.test(fullCode)) return;

    lookupAbortRef.current?.abort();
    const controller = new AbortController();
    lookupAbortRef.current = controller;

    setLoading(true);
    setError(null);
    setCodeError(null);
    setWrongTierHint(false);
    setPasteNotice(null);
    setDownloadStats(null);
    setDownloadDone(false);
    setDownloadStatuses([]);

    try {
      const res = await fetch("/api/transfers/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: fullCode }),
        signal: controller.signal,
      });

      const data = await res.json();
      if (!res.ok) {
        setFound(null);
        if (res.status === 404 || res.status === 410 || res.status === 400) {
          setCodeError(data.error || "Invalid / Expired Code");
          return;
        }
        throw new Error(data.error || "Transfer unavailable.");
      }

      if (data.mode === "r2" || data.mode === "p2p") {
        setFound(null);
        if (autoSwitchedRef.current && onSwitchToLarge) {
          autoSwitchedRef.current = false;
          onSwitchToLarge(fullCode);
          return;
        }
        setWrongTierHint(true);
        setCodeError("Large File Code");
        return;
      }

      const normalized = data as FoundTransfer;
      if (!Array.isArray(normalized.files) || normalized.files.length === 0) {
        normalized.files = [
          {
            index: 0,
            fileName: normalized.fileName,
            fileSize: normalized.fileSize,
            mimeType: normalized.mimeType,
          },
        ];
      }
      setFound(normalized);
      setDownloadStatuses(normalized.files.map(() => "waiting"));
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to verify code.");
    } finally {
      if (lookupAbortRef.current === controller) {
        setLoading(false);
      }
    }
  }, [onSwitchToLarge]);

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
    if (!codeError || found) return;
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
  }, [codeError, found, retryFromCodeError]);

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

  const handlePaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    if (!pasted) return;
    event.preventDefault();
    applyPastedText(pasted);
  };

  const handleDownload = async () => {
    if (!found || downloading) return;
    setDownloading(true);
    setDownloadDone(false);
    setCurrentDownloadIdx(0);
    setDownloadStatuses(found.files.map(() => "waiting"));
    setError(null);
    setDownloadStats({
      percent: 0,
      loadedBytes: 0,
      totalBytes: found.fileSize,
      speedBps: 0,
    });

    try {
      const hasPreSigned =
        found.files.length > 0 && found.files.every((f) => Boolean(f.downloadUrl));

      let downloadList: Array<RemoteFileEntry & { downloadUrl: string }>;

      if (hasPreSigned) {
        downloadList = found.files as Array<RemoteFileEntry & { downloadUrl: string }>;
        // Increment download count asynchronously without blocking stream start
        void fetch("/api/transfers/download", {
          method: "POST",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: found.code, trackOnly: true }),
        })
          .then(async (r) => {
            if (!r.ok) return;
            const meta = (await r.json()) as { downloadCount?: number };
            if (typeof meta.downloadCount === "number") {
              setFound((prev) =>
                prev ? { ...prev, downloadCount: meta.downloadCount! } : prev
              );
            }
          })
          .catch(() => {});
      } else {
        const res = await fetch("/api/transfers/download", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: found.code }),
        });

        const data = await res.json();
        if (!res.ok) {
          if (res.status === 410 || res.status === 404) {
            setFound(null);
            setCodeError("Invalid / Expired Code");
            return;
          }
          throw new Error(data.error || "Could not start download.");
        }

        setFound((prev) =>
          prev ? { ...prev, downloadCount: data.downloadCount } : prev
        );

        downloadList = (
          Array.isArray(data.files) && data.files.length > 0
            ? data.files
            : [
                {
                  index: 0,
                  fileName: data.fileName,
                  fileSize: data.fileSize,
                  mimeType: found.mimeType,
                  downloadUrl: data.downloadUrl,
                },
              ]
        ) as Array<RemoteFileEntry & { downloadUrl: string }>;
      }

      const totalBatchBytes = downloadList.reduce((sum, f) => sum + f.fileSize, 0);
      const tracker = createSpeedTracker(totalBatchBytes);
      let completedBytes = 0;
      let lastStatsEmit = 0;

      // Download files one by one sequentially under the same 4-digit code
      for (let i = 0; i < downloadList.length; i++) {
        const item = downloadList[i];
        setCurrentDownloadIdx(i);
        setDownloadStatuses((prev) =>
          prev.map((st, idx) => (idx === i ? "downloading" : st))
        );

        let streamUrl = item.downloadUrl;
        try {
          await downloadSingleFileStreamed(
            streamUrl,
            item.fileName,
            item.fileSize,
            item.mimeType,
            (fileLoaded) => {
              const batchLoaded = completedBytes + fileLoaded;
              const isFinal =
                i === downloadList.length - 1 && fileLoaded >= item.fileSize;
              const now = performance.now();
              if (!isFinal && now - lastStatsEmit < 65) return;
              lastStatsEmit = now;
              setDownloadStats(tracker.sample(batchLoaded, isFinal));
            }
          );
        } catch {
          // If pre-signed URL expired while unlocked, refresh signed links seamlessly once
          if (hasPreSigned) {
            const refreshRes = await fetch("/api/transfers/download", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ code: found.code }),
            });
            const refreshData = await refreshRes.json();
            if (!refreshRes.ok) {
              if (refreshRes.status === 410 || refreshRes.status === 404) {
                setFound(null);
                setCodeError("Invalid / Expired Code");
                return;
              }
              throw new Error(refreshData.error || "Could not start download.");
            }
            const refreshedFiles = refreshData.files as Array<
              RemoteFileEntry & { downloadUrl: string }
            >;
            streamUrl = refreshedFiles[i]?.downloadUrl ?? refreshData.downloadUrl;
            await downloadSingleFileStreamed(
              streamUrl,
              item.fileName,
              item.fileSize,
              item.mimeType,
              (fileLoaded) => {
                const batchLoaded = completedBytes + fileLoaded;
                const isFinal =
                  i === downloadList.length - 1 && fileLoaded >= item.fileSize;
                setDownloadStats(tracker.sample(batchLoaded, isFinal));
              }
            );
          } else {
            throw new Error(`Could not download "${item.fileName}".`);
          }
        }

        completedBytes += item.fileSize;
        setDownloadStatuses((prev) =>
          prev.map((st, idx) => (idx === i ? "saved" : st))
        );

        if (i < downloadList.length - 1) {
          await new Promise((r) => setTimeout(r, 150));
        }
      }

      setDownloadStats(tracker.sample(totalBatchBytes, true));
      setDownloadDone(true);
    } catch (err) {
      setDownloadStats(null);
      setError(err instanceof Error ? err.message : "Download failed.");
    } finally {
      setDownloading(false);
    }
  };

  const resetReceive = () => {
    setFound(null);
    setError(null);
    setCodeError(null);
    setWrongTierHint(false);
    setPasteNotice(null);
    setDownloadStats(null);
    setDownloadDone(false);
    setDownloadStatuses([]);
    setDigits(["", "", "", ""]);
    setTimeout(() => inputRefs.current[0]?.focus(), 50);
  };

  if (found) {
    const isMulti = found.files.length > 1;
    const headerTitle = isMulti ? `${found.files.length} files unlocked` : found.fileName;
    const downloadLabel = downloadDone
      ? "Download complete!"
      : downloadStats && downloadStats.loadedBytes === 0
        ? "Starting download stream..."
        : isMulti
          ? `Downloading ${currentDownloadIdx + 1}/${found.files.length}...`
          : "Downloading file...";

    return (
      <div className="smooth-stage-enter flex flex-col relative">
        {error && (
          <div className="smooth-stage-enter mb-4 rounded-2xl border border-rose-400/35 bg-rose-500/15 px-4 py-3 text-xs sm:text-sm font-medium text-rose-100">
            {error}
          </div>
        )}

        {/* Bold Code-Matched Expanding Unlock Container */}
        <div key={found.code} className="relative">
          <div
            aria-hidden="true"
            className="unlock-ring-burst pointer-events-none absolute -inset-1 rounded-[1.75rem] border-2 border-cyan-300/75 shadow-[0_0_40px_rgba(34,211,238,0.45)]"
          />

          <div className="vault-unlock-pop glass-subcard relative overflow-hidden rounded-3xl p-4 sm:p-5 space-y-4 border-cyan-300/35">
            <div
              aria-hidden="true"
              className="unlock-sweep pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-cyan-200/25 to-transparent"
            />

            <div className="smooth-item-1 relative z-10 flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-cyan-400/25 to-emerald-400/25 border border-cyan-300/40 px-3 py-1 text-[11px] font-extrabold tracking-[0.16em] text-cyan-100 uppercase">
                <Sparkles className="h-3.5 w-3.5 text-cyan-200" />
                Code Matched • Unlocked
              </span>

              <div className="flex items-center gap-1.5">
                {found.code.split("").map((digit, i) => (
                  <span
                    key={`matched-${i}`}
                    className="inline-flex h-7 w-6 items-center justify-center rounded-lg border border-cyan-300/35 bg-cyan-400/15 font-mono text-xs font-extrabold text-cyan-100"
                  >
                    {digit}
                  </span>
                ))}
              </div>
            </div>

            <div className="smooth-item-1 relative z-10 flex items-start justify-between gap-3.5">
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-400/30 via-sky-500/25 to-emerald-400/25 border border-cyan-200/30 shadow-lg shadow-cyan-950/40">
                  <FileIcon className="h-5.5 w-5.5 text-cyan-100" />
                </div>
                <div className="min-w-0">
                  <p className="truncate font-display text-base sm:text-lg font-extrabold text-white">
                    {headerTitle}
                  </p>
                  <p className="text-xs font-semibold text-white/60">
                    {formatBytes(found.fileSize)}
                    {found.downloadCount > 0 && ` • ${found.downloadCount} downloaded`}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={resetReceive}
                className="shrink-0 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-white/15 bg-white/8 p-2 text-white/70 transition hover:bg-white/15 hover:text-white active:scale-[0.96]"
                title="Enter another code"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            </div>

            {isMulti && (
              <div className="smooth-item-1 relative z-10 max-h-32 overflow-y-auto space-y-1.5 border-t border-white/10 pt-3">
                {found.files.map((item, idx) => {
                  const st = downloadStatuses[idx] ?? "waiting";
                  return (
                    <div
                      key={`${item.fileName}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-xl bg-white/[0.04] border border-white/8 px-3 py-1.5 text-xs"
                    >
                      <span className="truncate font-medium text-white/85">
                        {item.fileName}
                      </span>
                      <span className="shrink-0 flex items-center gap-2 font-mono text-[10px]">
                        <span className="text-white/45">{formatBytes(item.fileSize)}</span>
                        {(downloading || downloadDone) && (
                          <span
                            className={`font-bold uppercase ${
                              st === "saved"
                                ? "text-emerald-300"
                                : st === "downloading"
                                  ? "text-cyan-200"
                                  : "text-white/40"
                            }`}
                          >
                            {st === "saved"
                              ? "Saved"
                              : st === "downloading"
                                ? "Saving"
                                : "Queued"}
                          </span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="smooth-item-2 relative z-10 border-t border-white/10 pt-3.5 flex flex-wrap items-center justify-between gap-3">
              <CountdownRing
                expiresAt={found.expiresAt}
                compact
                onExpire={() => {
                  setFound(null);
                  setDownloadStats(null);
                  setCodeError("Invalid / Expired Code");
                }}
              />

              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300/30 bg-emerald-400/15 px-3 py-1 text-[11px] font-bold tracking-wider text-emerald-200 uppercase">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Verified
              </span>
            </div>
          </div>
        </div>

        {/* Smoothly expanding download progress bar */}
        <div
          aria-hidden={!downloadStats}
          className={`grid transition-[grid-template-rows,opacity,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            downloadStats
              ? "grid-rows-[1fr] opacity-100 mt-4"
              : "grid-rows-[0fr] opacity-0 mt-0 pointer-events-none"
          }`}
        >
          <div className="overflow-hidden">
            {downloadStats && (
              <TransferProgressBar
                label={downloadLabel}
                stats={downloadStats}
                variant="download"
              />
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={handleDownload}
          disabled={downloading}
          className="smooth-item-3 mt-5 w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-cyan-300 via-sky-400 to-indigo-400 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-xl shadow-cyan-950/40 transition-all duration-200 hover:brightness-110 active:scale-[0.98] disabled:opacity-55"
        >
          <span className="flex items-center justify-center gap-2">
            {downloading ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" />
                <span>
                  {isMulti
                    ? `Downloading ${currentDownloadIdx + 1}/${found.files.length}...`
                    : "Downloading..."}
                </span>
              </>
            ) : (
              <>
                <ArrowDownToLine className="h-5 w-5" />
                <span>
                  {downloadDone
                    ? "Download Again"
                    : isMulti
                      ? `Download All (${found.files.length} files)`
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

      {/* Code Entry Zone — splits back to center Invalid / Expired Code on mismatch */}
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
                onPaste={handlePaste}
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
              if (wrongTierHint && onSwitchToLarge) {
                onSwitchToLarge();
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
              {wrongTierHint ? "Tap to switch to Large Files" : "Tap or type to retry"}
            </span>
          </button>
        )}
      </div>

      {/* Paste Code Action */}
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

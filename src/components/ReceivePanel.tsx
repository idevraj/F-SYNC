"use client";

import { useCallback, useRef, useState } from "react";
import {
  ArrowDownToLine,
  CheckCircle2,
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

interface FoundTransfer {
  code: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  expiresAt: string;
  downloadCount: number;
}

function triggerBlobDownload(blobUrl: string, fileName: string) {
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

async function downloadFileWithProgress(
  signedUrl: string,
  fileName: string,
  expectedSize: number,
  mimeType: string,
  onProgress: (stats: TransferStats) => void
): Promise<void> {
  let receivedAnyChunk = false;

  try {
    const response = await fetch(signedUrl);
    if (!response.ok || !response.body) {
      throw new Error(`Download failed (${response.status}).`);
    }

    const headerLen = Number(response.headers.get("content-length") || 0);
    const totalBytes = headerLen > 0 ? headerLen : expectedSize;
    const tracker = createSpeedTracker(totalBytes);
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
        onProgress(tracker.sample(loadedBytes, false));
      }
    }

    onProgress(tracker.sample(loadedBytes || totalBytes, true));

    const blob = new Blob(chunks, { type: mimeType || "application/octet-stream" });
    const objectUrl = URL.createObjectURL(blob);
    triggerBlobDownload(objectUrl, fileName);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  } catch (err) {
    // Fallback to native browser download only if stream never started (e.g. strict CORS proxy)
    if (!receivedAnyChunk) {
      triggerBlobDownload(signedUrl, fileName);
      return;
    }
    throw err;
  }
}

export function ReceivePanel() {
  const [digits, setDigits] = useState<string[]>(["", "", "", ""]);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const lookupAbortRef = useRef<AbortController | null>(null);
  const warmedRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadDone, setDownloadDone] = useState(false);
  const [downloadStats, setDownloadStats] = useState<TransferStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorShakeKey, setErrorShakeKey] = useState(0);
  const [found, setFound] = useState<FoundTransfer | null>(null);

  const lookupCode = useCallback(async (fullCode: string) => {
    if (!/^\d{4}$/.test(fullCode)) return;

    lookupAbortRef.current?.abort();
    const controller = new AbortController();
    lookupAbortRef.current = controller;

    setLoading(true);
    setError(null);
    setDownloadStats(null);
    setDownloadDone(false);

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
        setErrorShakeKey((k) => k + 1);
        throw new Error(data.error || "Invalid or expired 4-digit code.");
      }

      setFound(data as FoundTransfer);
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
  }, []);

  const warmConnection = useCallback(() => {
    if (warmedRef.current) return;
    warmedRef.current = true;
    void fetch("/api/warmup").catch(() => {});
  }, []);

  const handleDigitChange = (index: number, raw: string) => {
    warmConnection();
    const clean = raw.replace(/\D/g, "");
    setError(null);

    if (!clean) {
      const next = [...digits];
      next[index] = "";
      setDigits(next);
      return;
    }

    if (clean.length > 1) {
      const chars = clean.slice(0, 4).split("");
      const next = ["", "", "", ""];
      chars.forEach((ch, idx) => {
        next[idx] = ch;
      });
      setDigits(next);
      const focusIdx = Math.min(3, chars.length - 1);
      inputRefs.current[focusIdx]?.focus();
      if (chars.length === 4) {
        void lookupCode(next.join(""));
      }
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
    const pasted = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, 4);
    if (!pasted) return;
    event.preventDefault();
    const next = ["", "", "", ""];
    pasted.split("").forEach((ch, idx) => {
      next[idx] = ch;
    });
    setDigits(next);
    setError(null);
    if (pasted.length === 4) {
      inputRefs.current[3]?.focus();
      void lookupCode(pasted);
    } else {
      inputRefs.current[pasted.length]?.focus();
    }
  };

  const handleDownload = async () => {
    if (!found || downloading) return;
    setDownloading(true);
    setDownloadDone(false);
    setError(null);
    setDownloadStats({
      percent: 0,
      loadedBytes: 0,
      totalBytes: found.fileSize,
      speedBps: 0,
    });

    try {
      const res = await fetch("/api/transfers/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: found.code }),
      });

      const data = await res.json();
      if (!res.ok) {
        if (res.status === 410 || res.status === 404) {
          setFound(null);
        }
        throw new Error(data.error || "Could not start download.");
      }

      setFound((prev) =>
        prev ? { ...prev, downloadCount: data.downloadCount } : prev
      );

      await downloadFileWithProgress(
        data.downloadUrl,
        data.fileName,
        found.fileSize,
        found.mimeType,
        setDownloadStats
      );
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
    setDownloadStats(null);
    setDownloadDone(false);
    setDigits(["", "", "", ""]);
    setTimeout(() => inputRefs.current[0]?.focus(), 50);
  };

  if (found) {
    return (
      <div className="space-y-5 relative">
        {error && (
          <div className="rounded-2xl border border-rose-400/35 bg-rose-500/15 px-4 py-3 text-xs sm:text-sm font-medium text-rose-100">
            {error}
          </div>
        )}

        {/* Bold Code-Matched Unlock Pop Container */}
        <div key={found.code} className="relative">
          {/* Expanding shockwave halo on code match */}
          <div
            aria-hidden="true"
            className="unlock-ring-burst pointer-events-none absolute -inset-1 rounded-[1.75rem] border-2 border-cyan-300/75 shadow-[0_0_40px_rgba(34,211,238,0.45)]"
          />

          <div className="vault-unlock-pop glass-subcard relative overflow-hidden rounded-3xl p-4 sm:p-6 space-y-4 border-cyan-300/35">
            {/* Specular light sweep across the unlocked card */}
            <div
              aria-hidden="true"
              className="unlock-sweep pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-cyan-200/25 to-transparent"
            />

            {/* Match Celebration Banner */}
            <div className="relative z-10 flex items-center justify-between gap-3">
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

            <div className="relative z-10 flex items-start justify-between gap-3.5">
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-400/30 via-sky-500/25 to-emerald-400/25 border border-cyan-200/30 shadow-lg shadow-cyan-950/40">
                  <FileIcon className="h-5.5 w-5.5 text-cyan-100" />
                </div>
                <div className="min-w-0">
                  <p className="truncate font-display text-base sm:text-lg font-extrabold text-white">
                    {found.fileName}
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

            <div className="relative z-10 border-t border-white/10 pt-3.5 flex flex-wrap items-center justify-between gap-3">
              <CountdownRing
                expiresAt={found.expiresAt}
                compact
                onExpire={() => {
                  setFound(null);
                  setDownloadStats(null);
                  setError("This 10-minute transfer expired and was automatically deleted.");
                }}
              />

              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300/30 bg-emerald-400/15 px-3 py-1 text-[11px] font-bold tracking-wider text-emerald-200 uppercase">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Verified
              </span>
            </div>
          </div>
        </div>

        {/* Real-Time Download Bar with Speed & Remaining File Size */}
        {downloadStats && (
          <TransferProgressBar
            label={downloadDone ? "Download complete!" : "Downloading file..."}
            stats={downloadStats}
            variant="download"
          />
        )}

        <button
          type="button"
          onClick={handleDownload}
          disabled={downloading}
          className="w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-cyan-300 via-sky-400 to-indigo-400 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-xl shadow-cyan-950/40 transition-all duration-200 hover:brightness-110 active:scale-[0.98] disabled:opacity-55"
        >
          <span className="flex items-center justify-center gap-2">
            {downloading ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" />
                <span>Downloading...</span>
              </>
            ) : (
              <>
                <ArrowDownToLine className="h-5 w-5" />
                <span>{downloadDone ? "Download Again" : "Download File"}</span>
              </>
            )}
          </span>
        </button>
      </div>
    );
  }

  const codeComplete = digits.every((d) => d !== "");

  return (
    <div className="space-y-6">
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

      <div
        key={`pin-row-${errorShakeKey}`}
        className={`flex items-center justify-center gap-2.5 sm:gap-4 ${
          errorShakeKey > 0 && error ? "pin-error-shake" : ""
        }`}
      >
        {digits.map((digit, idx) => (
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
            className={`glass-digit h-16 flex-1 max-w-[4.25rem] sm:h-24 sm:max-w-[5rem] rounded-2xl text-center font-mono text-3xl sm:text-5xl font-extrabold text-white placeholder:text-white/20 outline-none transition focus:border-cyan-300/80 focus:ring-2 focus:ring-cyan-300/30 ${
              loading
                ? "border-cyan-300/60 ring-2 ring-cyan-300/30 animate-pulse"
                : error
                  ? "border-rose-400/70 ring-2 ring-rose-400/30"
                  : ""
            }`}
          />
        ))}
      </div>

      <button
        type="button"
        disabled={!codeComplete || loading}
        onClick={() => void lookupCode(digits.join(""))}
        className="w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-amber-300 via-orange-400 to-fuchsia-500 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-xl shadow-orange-950/40 transition-all duration-200 hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <span className="flex items-center justify-center gap-2">
          {loading ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Unlocking Transfer...</span>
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

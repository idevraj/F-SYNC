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
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadDone, setDownloadDone] = useState(false);
  const [downloadStats, setDownloadStats] = useState<TransferStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<FoundTransfer | null>(null);

  const lookupCode = useCallback(async (fullCode: string) => {
    if (!/^\d{4}$/.test(fullCode)) return;

    setLoading(true);
    setError(null);
    setDownloadStats(null);
    setDownloadDone(false);

    try {
      const res = await fetch("/api/transfers/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: fullCode }),
      });

      const data = await res.json();
      if (!res.ok) {
        setFound(null);
        throw new Error(data.error || "Transfer not found.");
      }

      setFound(data as FoundTransfer);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to verify code.");
    } finally {
      setLoading(false);
    }
  }, []);

  const handleDigitChange = (index: number, raw: string) => {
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
          <div className="rounded-2xl border border-rose-600/25 bg-rose-500/12 px-4 py-3 text-xs sm:text-sm font-medium text-rose-900">
            {error}
          </div>
        )}

        {/* Bold Code-Matched Unlock Pop Container */}
        <div key={found.code} className="relative">
          {/* Expanding shockwave halo on code match */}
          <div
            aria-hidden="true"
            className="unlock-ring-burst pointer-events-none absolute -inset-1 rounded-[1.75rem] border-2 border-cyan-500/70 shadow-[0_0_32px_rgba(6,182,212,0.3)]"
          />

          <div className="vault-unlock-pop glass-subcard relative overflow-hidden rounded-3xl p-4 sm:p-6 space-y-4 border-cyan-500/35">
            {/* Specular light sweep across the unlocked card */}
            <div
              aria-hidden="true"
              className="unlock-sweep pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/75 to-transparent"
            />

            {/* Match Celebration Banner */}
            <div className="relative z-10 flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-cyan-500/18 to-emerald-500/18 border border-cyan-600/30 px-3 py-1 text-[11px] font-extrabold tracking-[0.16em] text-cyan-900 uppercase">
                <Sparkles className="h-3.5 w-3.5 text-cyan-700" />
                Code Matched • Unlocked
              </span>

              <div className="flex items-center gap-1.5">
                {found.code.split("").map((digit, i) => (
                  <span
                    key={`matched-${i}`}
                    className="inline-flex h-7 w-6 items-center justify-center rounded-lg border border-cyan-600/25 bg-cyan-500/15 font-mono text-xs font-extrabold text-cyan-950"
                  >
                    {digit}
                  </span>
                ))}
              </div>
            </div>

            <div className="relative z-10 flex items-start justify-between gap-3.5">
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-400/30 via-sky-400/25 to-emerald-400/25 border border-cyan-600/20 shadow-sm">
                  <FileIcon className="h-5.5 w-5.5 text-cyan-800" />
                </div>
                <div className="min-w-0">
                  <p className="truncate font-display text-base sm:text-lg font-extrabold text-slate-900">
                    {found.fileName}
                  </p>
                  <p className="text-xs font-semibold text-slate-600">
                    {formatBytes(found.fileSize)}
                    {found.downloadCount > 0 && ` • ${found.downloadCount} downloaded`}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={resetReceive}
                className="shrink-0 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-900/12 bg-white/65 p-2 text-slate-600 transition hover:bg-white hover:text-slate-950 active:scale-[0.96]"
                title="Enter another code"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            </div>

            <div className="relative z-10 border-t border-slate-900/10 pt-3.5 flex flex-wrap items-center justify-between gap-3">
              <CountdownRing
                expiresAt={found.expiresAt}
                compact
                onExpire={() => {
                  setFound(null);
                  setDownloadStats(null);
                  setError("This 10-minute transfer expired and was automatically deleted.");
                }}
              />

              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-600/25 bg-emerald-500/15 px-3 py-1 text-[11px] font-bold tracking-wider text-emerald-800 uppercase">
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
          className="w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-cyan-300 via-sky-400 to-indigo-400 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-lg shadow-cyan-500/25 transition-all duration-200 hover:brightness-105 active:scale-[0.98] disabled:opacity-55"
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
        <div className="rounded-2xl border border-rose-600/25 bg-rose-500/12 px-4 py-3 text-xs sm:text-sm font-medium text-rose-900">
          {error}
        </div>
      )}

      <div className="text-center space-y-1.5 sm:space-y-2">
        <p className="font-display text-base sm:text-xl font-extrabold tracking-tight text-slate-900">
          Enter 4-Digit Transfer Code
        </p>
        <p className="text-xs sm:text-sm font-medium text-slate-600">
          Type or paste the 4-digit PIN generated by the sender
        </p>
      </div>

      <div className="flex items-center justify-center gap-2.5 sm:gap-4">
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
            onChange={(e) => handleDigitChange(idx, e.target.value)}
            onKeyDown={(e) => handleKeyDown(idx, e)}
            onPaste={handlePaste}
            aria-label={`Code digit ${idx + 1}`}
            placeholder="•"
            className={`glass-digit h-16 flex-1 max-w-[4.25rem] sm:h-24 sm:max-w-[5rem] rounded-2xl text-center font-mono text-3xl sm:text-5xl font-extrabold text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-cyan-500/80 focus:ring-2 focus:ring-cyan-500/25 ${
              loading ? "border-cyan-500/60 ring-2 ring-cyan-500/25 animate-pulse" : ""
            }`}
          />
        ))}
      </div>

      <button
        type="button"
        disabled={!codeComplete || loading}
        onClick={() => void lookupCode(digits.join(""))}
        className="w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-amber-400 via-orange-400 to-fuchsia-500 px-5 py-3.5 sm:px-6 sm:py-4 font-display text-sm sm:text-base font-extrabold tracking-wide text-slate-950 shadow-lg shadow-orange-500/25 transition-all duration-200 hover:brightness-105 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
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

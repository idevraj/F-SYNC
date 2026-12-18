"use client";

import { Gauge, HardDrive } from "lucide-react";
import { formatBytes, formatSpeed } from "@/lib/constants";

export interface TransferStats {
  percent: number;
  loadedBytes: number;
  totalBytes: number;
  speedBps: number;
}

interface TransferProgressBarProps {
  label: string;
  stats: TransferStats;
  variant: "upload" | "download";
}

export function TransferProgressBar({
  label,
  stats,
  variant,
}: TransferProgressBarProps) {
  const remainingBytes = Math.max(0, stats.totalBytes - stats.loadedBytes);
  const clampedPercent = Math.min(100, Math.max(0, stats.percent));

  const fillGradient =
    variant === "upload"
      ? "from-amber-300 via-orange-400 to-violet-400"
      : "from-cyan-300 via-sky-400 to-emerald-400";

  const accentText =
    variant === "upload" ? "text-amber-200" : "text-cyan-200";

  return (
    <div className="glass-subcard rounded-2xl p-3.5 sm:p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-2 text-xs font-bold tracking-wide">
        <span className="text-white/85 truncate">{label}</span>
        <span className={`font-mono text-sm font-extrabold tabular-nums ${accentText}`}>
          {clampedPercent}%
        </span>
      </div>

      {/* Glowing Glass Progress Track */}
      <div className="relative h-3 w-full overflow-hidden rounded-full bg-white/10 p-0.5 border border-white/10">
        <div
          className={`relative h-full overflow-hidden rounded-full bg-gradient-to-r ${fillGradient} transition-all duration-150 ease-out`}
          style={{ width: `${Math.max(3, clampedPercent)}%` }}
        >
          <div
            aria-hidden="true"
            className="progress-sheen absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/55 to-transparent"
          />
        </div>
      </div>

      {/* Real-Time Speed & Remaining File Size Telemetry */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-white/65 font-mono tabular-nums">
        <span className="inline-flex items-center gap-1.5">
          <Gauge className={`h-3.5 w-3.5 ${accentText}`} />
          <span className="text-white font-bold">{formatSpeed(stats.speedBps)}</span>
        </span>

        <span className="inline-flex items-center gap-1.5">
          <HardDrive className={`h-3.5 w-3.5 ${accentText}`} />
          <span>
            {formatBytes(stats.loadedBytes)} / {formatBytes(stats.totalBytes)}
          </span>
          <span className="text-white/35">•</span>
          <span className="text-white font-bold">
            {formatBytes(remainingBytes)} left
          </span>
        </span>
      </div>
    </div>
  );
}

"use client";

import { Activity, HeartPulse, WifiOff } from "lucide-react";

interface HeartbeatStatusBarProps {
  statusLabel: string;
  state: "waiting" | "connected" | "active" | "completed" | "offline";
  latencyMs?: number | null;
  rightBadge?: React.ReactNode;
}

export function HeartbeatStatusBar({
  statusLabel,
  state,
  latencyMs = null,
  rightBadge,
}: HeartbeatStatusBarProps) {
  const isOffline = state === "offline";
  const isHealthy = state === "connected" || state === "active" || state === "completed";

  const borderTone = isOffline
    ? "border-rose-400/50 bg-rose-950/35"
    : isHealthy
      ? "border-emerald-400/35"
      : "border-amber-300/25";

  const textTone = isOffline
    ? "text-rose-200"
    : isHealthy
      ? "text-emerald-200"
      : "text-white";

  const barColor = isOffline
    ? "bg-rose-400/60"
    : state === "active"
      ? "bg-cyan-300"
      : isHealthy
        ? "bg-emerald-300"
        : "bg-amber-300";

  return (
    <div
      className={`glass-subcard rounded-2xl p-3.5 flex items-center justify-between gap-3 transition-colors duration-200 ${borderTone}`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {isOffline ? (
          <WifiOff className="h-4 w-4 shrink-0 text-rose-300" />
        ) : isHealthy ? (
          <HeartPulse
            className={`h-4 w-4 shrink-0 ${
              state === "active" ? "text-cyan-300 animate-pulse" : "text-emerald-300 animate-pulse"
            }`}
          />
        ) : (
          <Activity className="h-4 w-4 shrink-0 text-amber-300 animate-pulse" />
        )}

        <div className="min-w-0">
          <p className={`truncate text-xs sm:text-sm font-bold ${textTone}`}>
            {statusLabel}
          </p>
          <div className="flex items-center gap-1.5 mt-0.5">
            {/* Live Heartbeat Equalizer Wave */}
            <span className="inline-flex items-end gap-0.5 h-2.5" aria-hidden="true">
              <span
                className={`w-0.5 h-full rounded-full ${barColor} ${
                  isOffline ? "" : "hb-bar-1"
                }`}
              />
              <span
                className={`w-0.5 h-full rounded-full ${barColor} ${
                  isOffline ? "" : "hb-bar-2"
                }`}
              />
              <span
                className={`w-0.5 h-full rounded-full ${barColor} ${
                  isOffline ? "" : "hb-bar-3"
                }`}
              />
            </span>
            <span className="font-mono text-[10px] font-bold tracking-wider uppercase text-white/55">
              {isOffline
                ? "Heartbeat lost"
                : isHealthy
                  ? latencyMs !== null
                    ? `Heartbeat ${latencyMs}ms`
                    : "Heartbeat live"
                  : "Heartbeat standby"}
            </span>
          </div>
        </div>
      </div>

      {rightBadge && <div className="shrink-0">{rightBadge}</div>}
    </div>
  );
}

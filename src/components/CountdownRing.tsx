"use client";

import { useEffect, useRef, useState } from "react";
import { EXPIRY_MS } from "@/lib/constants";

interface CountdownRingProps {
  expiresAt: string;
  durationMs?: number;
  onExpire?: () => void;
  compact?: boolean;
}

function formatCountdown(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function CountdownRing({
  expiresAt,
  durationMs,
  onExpire,
  compact = false,
}: CountdownRingProps) {
  const [remainingMs, setRemainingMs] = useState<number>(() =>
    Math.max(0, new Date(expiresAt).getTime() - Date.now())
  );
  const [totalDurationMs, setTotalDurationMs] = useState<number>(() =>
    Math.max(EXPIRY_MS, durationMs ?? 0, new Date(expiresAt).getTime() - Date.now())
  );
  const expiredNotifiedRef = useRef(false);

  useEffect(() => {
    expiredNotifiedRef.current = false;
    const targetMs = new Date(expiresAt).getTime();
    const initialRemaining = Math.max(0, targetMs - Date.now());
    setTotalDurationMs(
      Math.max(1000, durationMs ?? Math.max(EXPIRY_MS, initialRemaining))
    );

    const tick = () => {
      const next = Math.max(0, targetMs - Date.now());
      setRemainingMs(next);
      if (next === 0 && !expiredNotifiedRef.current) {
        expiredNotifiedRef.current = true;
        onExpire?.();
      }
    };

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [expiresAt, durationMs, onExpire]);

  const totalSeconds = Math.ceil(remainingMs / 1000);
  const formatted = formatCountdown(totalSeconds);
  const isLongDuration = totalSeconds >= 3600;

  const progress = Math.min(1, Math.max(0, remainingMs / Math.max(1, totalDurationMs)));
  const isUrgent = totalSeconds <= 90;

  const size = compact ? 52 : 68;
  const strokeWidth = compact ? 4 : 5;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - progress);

  return (
    <div className="flex items-center gap-3.5">
      <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <defs>
            <linearGradient id="fsyncTimerGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={isUrgent ? "#fb7185" : "#fbbf24"} />
              <stop offset="55%" stopColor={isUrgent ? "#f97316" : "#fb923c"} />
              <stop offset="100%" stopColor={isUrgent ? "#ef4444" : "#a855f7"} />
            </linearGradient>
          </defs>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth={strokeWidth}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="url(#fsyncTimerGrad)"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className="transition-[stroke-dashoffset] duration-700 ease-linear"
          />
        </svg>
        <span
          className={`absolute font-mono font-bold tracking-tight tabular-nums whitespace-nowrap ${
            isLongDuration
              ? compact
                ? "text-[9px]"
                : "text-[11px]"
              : compact
                ? "text-xs"
                : "text-sm"
          } ${isUrgent ? "text-rose-300" : "text-white"}`}
        >
          {formatted}
        </span>
      </div>

      <div className="leading-tight">
        <p className="text-[11px] font-bold tracking-[0.16em] text-white/55 uppercase">
          Auto-Delete In
        </p>
        <p
          className={`font-mono text-lg font-extrabold tracking-tight tabular-nums whitespace-nowrap ${
            isUrgent ? "text-rose-300" : "text-amber-200"
          }`}
        >
          {formatted}
        </p>
      </div>
    </div>
  );
}

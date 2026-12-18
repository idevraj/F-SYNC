"use client";

import { useEffect, useRef, useState } from "react";
import { EXPIRY_MS } from "@/lib/constants";

interface CountdownRingProps {
  expiresAt: string;
  onExpire?: () => void;
  compact?: boolean;
}

export function CountdownRing({
  expiresAt,
  onExpire,
  compact = false,
}: CountdownRingProps) {
  const [remainingMs, setRemainingMs] = useState<number>(() =>
    Math.max(0, new Date(expiresAt).getTime() - Date.now())
  );
  const expiredNotifiedRef = useRef(false);

  useEffect(() => {
    expiredNotifiedRef.current = false;
    const targetMs = new Date(expiresAt).getTime();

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
  }, [expiresAt, onExpire]);

  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const formatted = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;

  const progress = Math.min(1, Math.max(0, remainingMs / EXPIRY_MS));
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
              <stop offset="0%" stopColor={isUrgent ? "#e11d48" : "#d97706"} />
              <stop offset="55%" stopColor={isUrgent ? "#ea580c" : "#ea580c"} />
              <stop offset="100%" stopColor={isUrgent ? "#dc2626" : "#7c3aed"} />
            </linearGradient>
          </defs>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="rgba(15,23,42,0.12)"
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
          className={`absolute font-mono font-bold tracking-tight tabular-nums ${
            compact ? "text-xs" : "text-sm"
          } ${isUrgent ? "text-rose-700" : "text-slate-900"}`}
        >
          {formatted}
        </span>
      </div>

      <div className="leading-tight">
        <p className="text-[11px] font-bold tracking-[0.16em] text-slate-500 uppercase">
          Auto-Delete In
        </p>
        <p
          className={`font-mono text-lg font-extrabold tracking-tight tabular-nums ${
            isUrgent ? "text-rose-700" : "text-amber-700"
          }`}
        >
          {formatted}
        </p>
      </div>
    </div>
  );
}

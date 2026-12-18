"use client";

import { useEffect, useState } from "react";
import { Clock } from "lucide-react";

interface ElapsedTimerProps {
  running: boolean;
  startedAt: number | null;
  stoppedAt?: number | null;
  label?: string;
}

export function ElapsedTimer({
  running,
  startedAt,
  stoppedAt = null,
  label = "Elapsed",
}: ElapsedTimerProps) {
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!running || !startedAt) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running, startedAt]);

  const endMs = stoppedAt ?? (running ? now : startedAt ?? now);
  const elapsedSec = startedAt ? Math.max(0, Math.floor((endMs - startedAt) / 1000)) : 0;
  const hrs = Math.floor(elapsedSec / 3600);
  const mins = Math.floor((elapsedSec % 3600) / 60);
  const secs = elapsedSec % 60;

  const formatted =
    hrs > 0
      ? `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
      : `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;

  return (
    <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1.5 font-mono text-xs font-bold tabular-nums text-white/85">
      <Clock className={`h-3.5 w-3.5 ${running ? "text-emerald-300 animate-pulse" : "text-white/55"}`} />
      <span className="text-white/55 uppercase text-[10px] tracking-wider">{label}</span>
      <span className="text-white">{formatted}</span>
    </div>
  );
}

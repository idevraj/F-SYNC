"use client";

import { useEffect, useMemo, useState } from "react";

export type ReelDirection = "up" | "down";

interface SlotDigitBubbleProps {
  /** Target digit '0'-'9' once generated, or null while uploading/spinning */
  targetDigit: string | null;
  /** Slot position 0..3 for staggered casino stop timing */
  index: number;
  /** Roll direction: 'down' (top-to-bottom) or 'up' (bottom-to-top) */
  direction: ReelDirection;
  /** True when restored from sessionStorage so we skip the roll animation */
  skipAnimation?: boolean;
  /** Optional callback when this reel finishes locking on its target digit */
  onLocked?: (index: number) => void;
}

const SPIN_DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];
const LAND_STEPS = 22;

function buildLandingStrip(
  targetDigit: string,
  direction: ReelDirection,
  seedOffset: number
): string[] {
  const digits: string[] = [];
  for (let i = 0; i < LAND_STEPS; i++) {
    // Deterministic pseudo-random cycling so every adjacent digit differs visually
    const val = (i * 7 + seedOffset * 3 + (i % 2 === 0 ? 1 : 4)) % 10;
    digits.push(String(val));
  }

  if (direction === "up") {
    digits[LAND_STEPS - 1] = targetDigit;
  } else {
    digits[0] = targetDigit;
  }
  return digits;
}

export function SlotDigitBubble({
  targetDigit,
  index,
  direction,
  skipAnimation = false,
  onLocked,
}: SlotDigitBubbleProps) {
  const [locked, setLocked] = useState<boolean>(
    Boolean(skipAnimation && targetDigit !== null)
  );

  useEffect(() => {
    if (skipAnimation && targetDigit !== null) {
      setLocked(true);
      return;
    }
    if (targetDigit === null) {
      setLocked(false);
    }
  }, [skipAnimation, targetDigit]);

  const landingStrip = useMemo(() => {
    if (targetDigit === null) return [];
    return buildLandingStrip(targetDigit, direction, index + 1);
  }, [targetDigit, direction, index]);

  const spinStrip = useMemo(() => {
    const shift = (index * 3) % 10;
    return SPIN_DIGITS.map((d) => String((Number(d) + shift) % 10));
  }, [index]);

  const landDurationMs = 780 + index * 320;
  const spinDurationMs = 460 + (index % 2) * 70;

  return (
    <div
      className={`glass-digit relative overflow-hidden flex h-16 flex-1 max-w-[4.25rem] sm:h-24 sm:max-w-[5rem] items-center justify-center rounded-2xl transition-colors duration-300 ${
        locked
          ? "digit-locked-pop border-amber-500/45"
          : "border-white/90"
      }`}
    >
      {/* Subtle casino reel window gloss */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-white/50 to-transparent z-10"
      />

      {targetDigit === null ? (
        /* Continuous spinning reel while file uploads */
        <div className="reel-mask h-full w-full">
          <div
            className="h-full w-full flex flex-col will-change-transform"
            style={{
              animationName: direction === "down" ? "reelSpinDown" : "reelSpinUp",
              animationDuration: `${spinDurationMs}ms`,
              animationTimingFunction: "linear",
              animationIterationCount: "infinite",
            }}
          >
            {spinStrip.map((digit, i) => (
              <div
                key={`spin-${index}-${i}`}
                className="h-full w-full shrink-0 flex items-center justify-center"
              >
                <span className="font-mono text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-800/75 blur-[0.5px]">
                  {digit}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : skipAnimation || locked ? (
        /* Final locked digit */
        <div className="h-full w-full flex items-center justify-center">
          <span className="font-mono text-3xl sm:text-5xl font-extrabold tracking-tight bg-gradient-to-b from-slate-950 via-slate-800 to-amber-700 bg-clip-text text-transparent">
            {targetDigit}
          </span>
        </div>
      ) : (
        /* Decelerating casino reel landing onto the exact target digit */
        <div className="reel-mask h-full w-full">
          <div
            key={`land-${targetDigit}-${direction}-${index}`}
            onAnimationEnd={() => {
              setLocked(true);
              onLocked?.(index);
            }}
            className="h-full w-full flex flex-col will-change-transform"
            style={{
              animationName: direction === "down" ? "reelLandDown" : "reelLandUp",
              animationDuration: `${landDurationMs}ms`,
              animationTimingFunction: "cubic-bezier(0.12, 1.09, 0.25, 1)",
              animationFillMode: "forwards",
            }}
          >
            {landingStrip.map((digit, i) => (
              <div
                key={`land-item-${index}-${i}`}
                className="h-full w-full shrink-0 flex items-center justify-center"
              >
                <span className="font-mono text-3xl sm:text-5xl font-extrabold tracking-tight bg-gradient-to-b from-slate-950 via-slate-800 to-amber-700 bg-clip-text text-transparent">
                  {digit}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

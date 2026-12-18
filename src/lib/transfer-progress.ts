import type { TransferStats } from "@/components/TransferProgressBar";

export function createSpeedTracker(totalBytes: number) {
  const startedAt = performance.now();
  let lastSampleTime = startedAt;
  let lastLoaded = 0;
  let smoothedSpeed = 0;

  return {
    sample(loadedBytes: number, isDone = false): TransferStats {
      const now = performance.now();
      const clampedLoaded = Math.min(loadedBytes, totalBytes || loadedBytes);
      const dtSec = (now - lastSampleTime) / 1000;
      const dBytes = clampedLoaded - lastLoaded;

      if (dtSec >= 0.12 && dBytes >= 0) {
        const instantSpeed = dBytes / dtSec;
        smoothedSpeed =
          smoothedSpeed > 0 ? smoothedSpeed * 0.6 + instantSpeed * 0.4 : instantSpeed;
        lastSampleTime = now;
        lastLoaded = clampedLoaded;
      } else if (smoothedSpeed === 0 && clampedLoaded > 0) {
        const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
        smoothedSpeed = clampedLoaded / elapsedSec;
      }

      const effectiveTotal = totalBytes > 0 ? totalBytes : Math.max(1, clampedLoaded);
      const pct = isDone
        ? 100
        : Math.min(99, Math.round((clampedLoaded / effectiveTotal) * 100));

      return {
        percent: pct,
        loadedBytes: clampedLoaded,
        totalBytes: effectiveTotal,
        speedBps: smoothedSpeed,
      };
    },
  };
}

import type { TransferStats } from "@/components/TransferProgressBar";

export function createSpeedTracker(totalBytes: number) {
  const startedAt = performance.now();
  let lastSampleTime = startedAt;
  let lastLoaded = 0;
  let highestLoaded = 0;
  let smoothedSpeed = 0;

  return {
    sample(loadedBytes: number, isDone = false): TransferStats {
      const now = performance.now();
      const targetMax = totalBytes > 0 ? totalBytes : loadedBytes;
      highestLoaded = Math.max(highestLoaded, Math.min(loadedBytes, targetMax));

      const dtSec = (now - lastSampleTime) / 1000;
      const dBytes = highestLoaded - lastLoaded;

      if (dtSec >= 0.1 && dBytes > 0) {
        const instantSpeed = dBytes / dtSec;
        smoothedSpeed =
          smoothedSpeed > 0
            ? smoothedSpeed * 0.55 + instantSpeed * 0.45
            : instantSpeed;
        lastSampleTime = now;
        lastLoaded = highestLoaded;
      } else if (
        dtSec >= 0.65 &&
        dBytes === 0 &&
        !isDone &&
        highestLoaded < targetMax - 1
      ) {
        smoothedSpeed = smoothedSpeed * 0.7;
        lastSampleTime = now;
      } else if (smoothedSpeed === 0 && highestLoaded > 0) {
        const elapsedSec = Math.max(0.03, (now - startedAt) / 1000);
        smoothedSpeed = highestLoaded / elapsedSec;
      }

      if (isDone && highestLoaded > 0) {
        const elapsedSec = Math.max(0.03, (now - startedAt) / 1000);
        smoothedSpeed = highestLoaded / elapsedSec;
      }

      const effectiveTotal = totalBytes > 0 ? totalBytes : Math.max(1, highestLoaded);
      const pct = isDone
        ? 100
        : Math.min(99, Math.round((highestLoaded / effectiveTotal) * 100));

      const remaining = Math.max(0, effectiveTotal - highestLoaded);
      const etaSeconds =
        !isDone && smoothedSpeed > 1024 && remaining > 0
          ? Math.max(1, Math.ceil(remaining / smoothedSpeed))
          : null;

      return {
        percent: pct,
        loadedBytes: highestLoaded,
        totalBytes: effectiveTotal,
        speedBps: smoothedSpeed,
        etaSeconds,
      };
    },
    getElapsedMs(): number {
      return Math.max(0, Math.round(performance.now() - startedAt));
    },
    getAverageSpeedBps(transferredBytes = highestLoaded): number {
      const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
      return transferredBytes > 0 ? transferredBytes / elapsedSec : smoothedSpeed;
    },
  };
}

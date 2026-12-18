import type { RealtimeChannel } from "@supabase/supabase-js";
import { getSupabaseBrowser, warmSupabaseRealtime } from "./supabase-browser";

export interface R2FileMeta {
  index?: number;
  name: string;
  size: number;
  mimeType: string;
  downloadUrl?: string;
}

export interface R2UploadTarget {
  index: number;
  fileName: string;
  fileSize: number;
  mimeType: string;
  r2Key: string;
  multipart: boolean;
  uploadUrl?: string;
  uploadId?: string;
  partSize?: number;
  partUrls?: string[];
}

export interface CompletedMultipartResult {
  r2Key: string;
  uploadId: string;
  parts: Array<{ partNumber: number; etag: string }>;
}

interface DiskFileHandleLike {
  createWritable(): Promise<{
    write(data: BufferSource | Blob): Promise<void>;
    close(): Promise<void>;
    abort?(): Promise<void>;
  }>;
}

interface DiskDirectoryHandleLike {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<DiskFileHandleLike>;
}

type WindowWithPickers = Window & {
  showDirectoryPicker?: (options?: { mode?: "readwrite" }) => Promise<DiskDirectoryHandleLike>;
  showSaveFilePicker?: (options?: { suggestedName?: string }) => Promise<DiskFileHandleLike>;
};

export interface SaveTarget {
  mode: "directory" | "single-file";
  dirHandle?: DiskDirectoryHandleLike;
  fileHandle?: DiskFileHandleLike;
  label: string;
}

export function supportsDiskStreaming(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as WindowWithPickers;
  return (
    typeof w.showDirectoryPicker === "function" ||
    typeof w.showSaveFilePicker === "function"
  );
}

export async function promptDiskSaveTarget(
  files: R2FileMeta[]
): Promise<SaveTarget | null> {
  if (typeof window === "undefined" || files.length === 0) return null;
  const w = window as WindowWithPickers;

  if (files.length === 1 && typeof w.showSaveFilePicker === "function") {
    const fileHandle = await w.showSaveFilePicker({
      suggestedName: files[0].name,
    });
    return {
      mode: "single-file",
      fileHandle,
      label: files[0].name,
    };
  }

  if (typeof w.showDirectoryPicker === "function") {
    const dirHandle = await w.showDirectoryPicker({ mode: "readwrite" });
    return {
      mode: "directory",
      dirHandle,
      label: "Selected folder",
    };
  }

  if (files.length === 1 && typeof w.showSaveFilePicker === "function") {
    const fileHandle = await w.showSaveFilePicker({
      suggestedName: files[0].name,
    });
    return {
      mode: "single-file",
      fileHandle,
      label: files[0].name,
    };
  }

  return null;
}

export function warmR2Stack(): void {
  warmSupabaseRealtime();
}

export function isMobileBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

function getConcurrency(): number {
  return isMobileBrowser() ? 4 : 6;
}

function chooseDownloadChunkSize(size: number): number {
  if (size <= 256 * 1024 * 1024) return 8 * 1024 * 1024;
  if (size <= 2 * 1024 * 1024 * 1024) return 16 * 1024 * 1024;
  return 32 * 1024 * 1024;
}

function putBlobWithProgress(
  url: string,
  body: Blob,
  contentType: string | null,
  onProgress: (loadedBytes: number) => void,
  signal?: AbortSignal
): Promise<{ etag: string | null }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Upload cancelled.", "AbortError"));
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    if (contentType) {
      xhr.setRequestHeader("Content-Type", contentType);
    }

    const onAbort = () => xhr.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      onProgress(Math.min(body.size, Math.floor((event.loaded / event.total) * body.size)));
    };

    xhr.onload = () => {
      signal?.removeEventListener("abort", onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(body.size);
        resolve({ etag: xhr.getResponseHeader("ETag") });
      } else {
        reject(new Error(`R2 upload failed (${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("Network error while uploading to R2."));
    };

    xhr.onabort = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new DOMException("Upload cancelled.", "AbortError"));
    };

    xhr.send(body);
  });
}

async function putPartWithRetry(
  url: string,
  chunk: Blob,
  onProgress: (loadedBytes: number) => void,
  signal?: AbortSignal,
  maxRetries = 2
): Promise<{ etag: string }> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const { etag } = await putBlobWithProgress(url, chunk, null, onProgress, signal);
      if (!etag) {
        throw new Error("R2 multipart upload did not return an ETag header.");
      }
      return { etag };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      lastError = err;
      onProgress(0);
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Part upload failed.");
}

export async function uploadFileToR2Presigned(
  target: R2UploadTarget,
  file: File,
  onFileBytesLoaded: (loadedBytes: number) => void,
  signal?: AbortSignal
): Promise<CompletedMultipartResult | null> {
  const mimeType = file.type || target.mimeType || "application/octet-stream";

  if (!target.multipart && target.uploadUrl) {
    await putBlobWithProgress(
      target.uploadUrl,
      file,
      mimeType,
      onFileBytesLoaded,
      signal
    );
    return null;
  }

  if (
    target.multipart &&
    target.uploadId &&
    Array.isArray(target.partUrls) &&
    target.partUrls.length > 0
  ) {
    const partUrls = target.partUrls;
    const partSize = target.partSize || 8 * 1024 * 1024;
    const totalParts = partUrls.length;
    const partLoaded = new Float64Array(totalParts);
    const completedParts: Array<{ partNumber: number; etag: string }> = new Array(
      totalParts
    );

    const emitSum = () => {
      let sum = 0;
      for (let i = 0; i < totalParts; i++) sum += partLoaded[i];
      onFileBytesLoaded(Math.min(file.size, sum));
    };

    let nextIdx = 0;
    const workerCount = Math.min(getConcurrency(), totalParts);

    const worker = async () => {
      while (true) {
        if (signal?.aborted) {
          throw new DOMException("Upload cancelled.", "AbortError");
        }
        const idx = nextIdx++;
        if (idx >= totalParts) return;

        const start = idx * partSize;
        const end = Math.min(file.size, start + partSize);
        const chunk = file.slice(start, end);

        const { etag } = await putPartWithRetry(
          partUrls[idx],
          chunk,
          (loaded) => {
            partLoaded[idx] = loaded;
            emitSum();
          },
          signal
        );

        partLoaded[idx] = chunk.size;
        completedParts[idx] = { partNumber: idx + 1, etag };
        emitSum();
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    onFileBytesLoaded(file.size);

    return {
      r2Key: target.r2Key,
      uploadId: target.uploadId,
      parts: completedParts,
    };
  }

  throw new Error("Invalid R2 upload target.");
}

export function triggerDirectUrlDownload(url: string, fileName: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function fetchRangeChunk(
  url: string,
  start: number,
  endInclusive: number,
  onProgress: (loadedBytes: number) => void,
  signal?: AbortSignal,
  maxRetries = 2
): Promise<Uint8Array<ArrayBuffer>> {
  const expectedLen = endInclusive - start + 1;
  let lastErr: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Range: `bytes=${start}-${endInclusive}` },
        signal,
      });

      if (res.status !== 206 && res.status !== 200) {
        throw new Error(`Range chunk failed (${res.status}).`);
      }

      if (!res.body) {
        const buf = new Uint8Array(await res.arrayBuffer());
        onProgress(buf.byteLength);
        return buf;
      }

      const reader = res.body.getReader();
      const out = new Uint8Array(expectedLen);
      let offset = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          if (offset + value.byteLength <= out.byteLength) {
            out.set(value, offset);
            offset += value.byteLength;
          } else {
            // In case a server ignored Range and returned more than expected
            const remaining = out.byteLength - offset;
            if (remaining > 0) {
              out.set(value.subarray(0, remaining), offset);
              offset += remaining;
            }
            await reader.cancel().catch(() => {});
            break;
          }
          onProgress(offset);
        }
      }

      if (offset < expectedLen) {
        return out.slice(0, offset);
      }
      return out;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      lastErr = err;
      onProgress(0);
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error("Chunk download failed.");
}

async function openDiskWritable(
  saveTarget: SaveTarget,
  fileName: string
): Promise<Awaited<ReturnType<DiskFileHandleLike["createWritable"]>> | null> {
  if (saveTarget.mode === "single-file" && saveTarget.fileHandle) {
    return saveTarget.fileHandle.createWritable();
  }
  if (saveTarget.mode === "directory" && saveTarget.dirHandle) {
    const fh = await saveTarget.dirHandle.getFileHandle(fileName, { create: true });
    return fh.createWritable();
  }
  return null;
}

export async function downloadFileFromR2Streamed(
  url: string,
  fileName: string,
  expectedSize: number,
  mimeType: string,
  onBytesLoaded: (loadedBytes: number) => void,
  signal?: AbortSignal,
  saveTarget?: SaveTarget | null
): Promise<"chunked" | "streamed" | "native"> {
  const mobile = isMobileBrowser();
  const safeBlobMax = mobile ? 350 * 1024 * 1024 : 1.5 * 1024 * 1024 * 1024;

  // On phones/browsers without Save to Disk, hand huge files to native Download Manager to avoid RAM crashes
  if (!saveTarget && expectedSize > safeBlobMax) {
    triggerDirectUrlDownload(url, fileName);
    onBytesLoaded(expectedSize);
    return "native";
  }

  // Use parallel HTTP Range chunking for files > 16 MiB
  if (expectedSize > 16 * 1024 * 1024) {
    const chunkSize = chooseDownloadChunkSize(expectedSize);
    const totalChunks = Math.ceil(expectedSize / chunkSize);
    const chunkLoaded = new Float64Array(totalChunks);
    const chunkBuffers: Array<Uint8Array<ArrayBuffer> | null> = new Array(
      totalChunks
    ).fill(null);

    const writable = saveTarget ? await openDiskWritable(saveTarget, fileName) : null;
    let nextFlushIdx = 0;
    let flushLock: Promise<void> = Promise.resolve();

    const flushReadyChunks = () => {
      if (!writable) return Promise.resolve();
      flushLock = flushLock.then(async () => {
        while (nextFlushIdx < totalChunks && chunkBuffers[nextFlushIdx] !== null) {
          const buf = chunkBuffers[nextFlushIdx]!;
          chunkBuffers[nextFlushIdx] = null;
          await writable.write(buf);
          nextFlushIdx++;
        }
      });
      return flushLock;
    };

    const emitSum = () => {
      let sum = 0;
      for (let i = 0; i < totalChunks; i++) sum += chunkLoaded[i];
      onBytesLoaded(Math.min(expectedSize, sum));
    };

    try {
      let nextChunkIdx = 0;
      const workerCount = Math.min(getConcurrency(), totalChunks);

      const worker = async () => {
        while (true) {
          if (signal?.aborted) {
            throw new DOMException("Download cancelled.", "AbortError");
          }
          const idx = nextChunkIdx++;
          if (idx >= totalChunks) return;

          const start = idx * chunkSize;
          const end = Math.min(expectedSize - 1, start + chunkSize - 1);
          const buf = await fetchRangeChunk(
            url,
            start,
            end,
            (loaded) => {
              chunkLoaded[idx] = loaded;
              emitSum();
            },
            signal
          );

          chunkLoaded[idx] = buf.byteLength;
          chunkBuffers[idx] = buf;
          emitSum();
          if (writable) {
            await flushReadyChunks();
          }
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      if (writable) {
        await flushReadyChunks();
        await writable.close();
      } else {
        const parts = chunkBuffers.filter(
          (b): b is Uint8Array<ArrayBuffer> => b !== null
        );
        const blob = new Blob(parts, {
          type: mimeType || "application/octet-stream",
        });
        const objectUrl = URL.createObjectURL(blob);
        triggerDirectUrlDownload(objectUrl, fileName);
        setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
      }

      onBytesLoaded(expectedSize);
      return "chunked";
    } catch (err) {
      if (writable) {
        await writable.abort?.().catch(() => {});
      }
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      // Fall through cleanly to single-stream download on CORS/Range rejection
    }
  }

  let receivedAnyChunk = false;
  try {
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) {
      throw new Error(`Download failed (${response.status}).`);
    }

    const headerLen = Number(response.headers.get("content-length") || 0);
    const totalBytes = headerLen > 0 ? headerLen : expectedSize;
    const reader = response.body.getReader();
    const writable = saveTarget ? await openDiskWritable(saveTarget, fileName) : null;
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let loadedBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          receivedAnyChunk = true;
          const bytes = new Uint8Array(value);
          if (writable) {
            await writable.write(bytes);
          } else {
            chunks.push(bytes);
          }
          loadedBytes += value.byteLength;
          onBytesLoaded(Math.min(loadedBytes, totalBytes || loadedBytes));
        }
      }

      onBytesLoaded(totalBytes || loadedBytes);
      if (writable) {
        await writable.close();
      } else {
        const blob = new Blob(chunks, { type: mimeType || "application/octet-stream" });
        const objectUrl = URL.createObjectURL(blob);
        triggerDirectUrlDownload(objectUrl, fileName);
        setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
      }
      return "streamed";
    } catch (innerErr) {
      if (writable) {
        await writable.abort?.().catch(() => {});
      }
      throw innerErr;
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    if (!receivedAnyChunk) {
      triggerDirectUrlDownload(url, fileName);
      onBytesLoaded(expectedSize);
      return "native";
    }
    throw err;
  }
}

export type LiveBroadcastMessage =
  | { kind: "peer-join"; role: "sender" | "receiver"; peerId: string }
  | { kind: "hb-ping"; from: "sender" | "receiver"; ts: number }
  | { kind: "hb-pong"; to: "sender" | "receiver"; ts: number }
  | {
      kind: "upload-progress";
      loadedBytes: number;
      totalBytes: number;
      speedBps: number;
      percent: number;
      etaSeconds?: number | null;
      fileIndex: number;
    }
  | { kind: "upload-ready" }
  | { kind: "peer-closing"; role: "sender" | "receiver" };

export interface R2LiveChannelCallbacks {
  onPeerPresence?: (connected: boolean) => void;
  onHeartbeat?: (latencyMs: number) => void;
  onUploadProgress?: (stats: {
    loadedBytes: number;
    totalBytes: number;
    speedBps: number;
    percent: number;
    etaSeconds?: number | null;
    fileIndex: number;
  }) => void;
  onUploadReady?: () => void;
  onPeerOffline?: () => void;
}

export function createR2LiveChannel(
  code: string,
  role: "sender" | "receiver",
  callbacks: R2LiveChannelCallbacks
) {
  warmSupabaseRealtime();
  const supabase = getSupabaseBrowser();
  const channelName = `fsync-r2-${code}`;
  const myPeerId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  let channel: RealtimeChannel | null = null;
  let hbTimer: ReturnType<typeof setInterval> | null = null;
  let peerConnected = false;
  let lastPeerSeenAt = 0;
  let destroyed = false;

  const stopHeartbeat = () => {
    if (hbTimer) {
      clearInterval(hbTimer);
      hbTimer = null;
    }
  };

  const send = (payload: LiveBroadcastMessage) => {
    if (!channel || destroyed) return;
    void channel
      .send({
        type: "broadcast",
        event: "sync",
        payload,
      })
      .catch(() => {});
  };

  try {
    supabase.realtime.connect();
  } catch {
    // Ignore reconnect probe
  }

  const ch = supabase.channel(channelName, {
    config: { broadcast: { self: false } },
  });
  channel = ch;

  const markPeerAlive = () => {
    lastPeerSeenAt = Date.now();
    if (!peerConnected) {
      peerConnected = true;
      callbacks.onPeerPresence?.(true);
    }
  };

  ch.on("broadcast", { event: "sync" }, ({ payload }) => {
    if (destroyed || channel !== ch) return;
    const msg = payload as LiveBroadcastMessage;

    if (msg.kind === "peer-join" && msg.role !== role) {
      markPeerAlive();
      send({ kind: "hb-ping", from: role, ts: Date.now() });
    } else if (msg.kind === "hb-ping" && msg.from !== role) {
      markPeerAlive();
      send({ kind: "hb-pong", to: msg.from, ts: msg.ts });
    } else if (msg.kind === "hb-pong" && msg.to === role) {
      markPeerAlive();
      callbacks.onHeartbeat?.(Math.max(1, Date.now() - msg.ts));
    } else if (msg.kind === "upload-progress" && role === "receiver") {
      markPeerAlive();
      callbacks.onUploadProgress?.({
        loadedBytes: msg.loadedBytes,
        totalBytes: msg.totalBytes,
        speedBps: msg.speedBps,
        percent: msg.percent,
        etaSeconds: msg.etaSeconds,
        fileIndex: msg.fileIndex,
      });
    } else if (msg.kind === "upload-ready" && role === "receiver") {
      markPeerAlive();
      callbacks.onUploadReady?.();
    } else if (msg.kind === "peer-closing" && msg.role !== role) {
      peerConnected = false;
      callbacks.onPeerPresence?.(false);
      callbacks.onPeerOffline?.();
    }
  });

  ch.subscribe((status) => {
    if (destroyed || channel !== ch) return;
    if (status === "SUBSCRIBED") {
      send({ kind: "peer-join", role, peerId: myPeerId });
      stopHeartbeat();
      hbTimer = setInterval(() => {
        if (destroyed) return;
        send({ kind: "hb-ping", from: role, ts: Date.now() });
        if (peerConnected && Date.now() - lastPeerSeenAt > 7500) {
          peerConnected = false;
          callbacks.onPeerPresence?.(false);
          callbacks.onPeerOffline?.();
        }
      }, 2000);
    }
  });

  return {
    sendUploadProgress(stats: {
      loadedBytes: number;
      totalBytes: number;
      speedBps: number;
      percent: number;
      etaSeconds?: number | null;
      fileIndex: number;
    }) {
      send({ kind: "upload-progress", ...stats });
    },
    sendUploadReady() {
      send({ kind: "upload-ready" });
    },
    destroy() {
      destroyed = true;
      stopHeartbeat();
      send({ kind: "peer-closing", role });
      if (channel) {
        const ref = channel;
        channel = null;
        void supabase.removeChannel(ref).catch(() => {});
      }
    },
  };
}

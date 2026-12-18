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

export function warmR2Stack(): void {
  warmSupabaseRealtime();
}

export function isMobileBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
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
    const partSize = target.partSize || 100 * 1024 * 1024;
    const parts: Array<{ partNumber: number; etag: string }> = [];
    let completedPartBytes = 0;

    for (let idx = 0; idx < target.partUrls.length; idx++) {
      const start = idx * partSize;
      const end = Math.min(file.size, start + partSize);
      const chunk = file.slice(start, end);
      const { etag } = await putBlobWithProgress(
        target.partUrls[idx],
        chunk,
        null,
        (loaded) => onFileBytesLoaded(completedPartBytes + loaded),
        signal
      );
      if (!etag) {
        throw new Error("R2 multipart upload did not return an ETag header (check R2 CORS ExposeHeaders).");
      }
      parts.push({ partNumber: idx + 1, etag });
      completedPartBytes += chunk.size;
    }

    return {
      r2Key: target.r2Key,
      uploadId: target.uploadId,
      parts,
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

export async function downloadFileFromR2Streamed(
  url: string,
  fileName: string,
  expectedSize: number,
  mimeType: string,
  onBytesLoaded: (loadedBytes: number) => void,
  signal?: AbortSignal
): Promise<"streamed" | "native"> {
  // On mobile phones or huge >1.5 GB files, use native browser Download Manager to avoid RAM crashes
  if (isMobileBrowser() || expectedSize > 1.5 * 1024 * 1024 * 1024) {
    triggerDirectUrlDownload(url, fileName);
    onBytesLoaded(expectedSize);
    return "native";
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
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let loadedBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        receivedAnyChunk = true;
        chunks.push(new Uint8Array(value));
        loadedBytes += value.byteLength;
        onBytesLoaded(Math.min(loadedBytes, totalBytes || loadedBytes));
      }
    }

    onBytesLoaded(totalBytes || loadedBytes);
    const blob = new Blob(chunks, { type: mimeType || "application/octet-stream" });
    const objectUrl = URL.createObjectURL(blob);
    triggerDirectUrlDownload(objectUrl, fileName);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
    return "streamed";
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

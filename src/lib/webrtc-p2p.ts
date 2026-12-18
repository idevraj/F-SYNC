import type { RealtimeChannel } from "@supabase/supabase-js";
import { getSupabaseBrowser, warmSupabaseRealtime } from "./supabase-browser";

export const CHUNK_SIZE = 64 * 1024; // 64 KB chunks
const BUFFER_HIGH_WATER = 512 * 1024; // 512 KB (keeps latency low & pipeline fed)
const BUFFER_LOW_THRESHOLD = 256 * 1024; // 256 KB
export const LARGE_BLOB_WARN_BYTES = 750 * 1024 * 1024; // 750 MB warning without disk stream

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun2.l.google.com:19302" },
  { urls: "stun:global.stun.twilio.com:3478" },
];

let cachedIceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS;
let rtcWarmPromise: Promise<void> | null = null;

export function warmP2PStack(): void {
  warmSupabaseRealtime();
  if (typeof window === "undefined" || rtcWarmPromise) return;
  rtcWarmPromise = fetch("/api/rtc-config")
    .then(async (res) => {
      if (!res.ok) return;
      const data = (await res.json()) as { iceServers?: unknown };
      if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        cachedIceServers = data.iceServers as RTCIceServer[];
      }
    })
    .catch(() => {});
}

async function waitForIceConfig(): Promise<RTCConfiguration> {
  if (rtcWarmPromise) {
    await Promise.race([
      rtcWarmPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 450)),
    ]);
  }
  return {
    iceServers: cachedIceServers,
    iceCandidatePoolSize: 4,
  };
}

export interface P2PFileMeta {
  name: string;
  size: number;
  mimeType: string;
}

export type P2PSenderStatus =
  | "waiting"
  | "connected"
  | "sending"
  | "completed"
  | "peer-offline"
  | "error";

export type P2PReceiverStatus =
  | "connecting"
  | "connected"
  | "receiving"
  | "completed"
  | "peer-offline"
  | "error";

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

export function supportsDiskStreaming(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as WindowWithPickers;
  return typeof w.showDirectoryPicker === "function" || typeof w.showSaveFilePicker === "function";
}

export interface SaveTarget {
  mode: "directory" | "single-file";
  dirHandle?: DiskDirectoryHandleLike;
  fileHandle?: DiskFileHandleLike;
  label: string;
}

export async function promptDiskSaveTarget(
  files: P2PFileMeta[]
): Promise<SaveTarget | null> {
  if (typeof window === "undefined") return null;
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

function waitForBufferLow(channel: RTCDataChannel): Promise<void> {
  if (channel.bufferedAmount <= BUFFER_HIGH_WATER) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    channel.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD;
    let settled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      channel.removeEventListener("bufferedamountlow", onLow);
      channel.removeEventListener("close", onClose);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onLow = () => finish();

    const onClose = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Peer connection closed during transfer."));
    };

    channel.addEventListener("bufferedamountlow", onLow);
    channel.addEventListener("close", onClose);

    // Fallback poll in case a browser misses bufferedamountlow
    pollTimer = setInterval(() => {
      if (channel.readyState !== "open") {
        onClose();
      } else if (channel.bufferedAmount <= BUFFER_LOW_THRESHOLD) {
        finish();
      }
    }, 60);
  });
}

function waitForBufferDrain(channel: RTCDataChannel, timeoutMs = 8000): Promise<void> {
  if (channel.bufferedAmount === 0 || channel.readyState !== "open") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const timer = setInterval(() => {
      if (
        channel.bufferedAmount === 0 ||
        channel.readyState !== "open" ||
        Date.now() >= deadline
      ) {
        clearInterval(timer);
        resolve();
      }
    }, 50);
  });
}

function triggerBlobSave(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

type SignalMessage =
  | { kind: "sender-ready" }
  | { kind: "join"; peerId: string }
  | { kind: "ice-restart"; peerId: string }
  | { kind: "busy"; targetPeerId: string }
  | { kind: "offer"; targetPeerId: string; sdp: RTCSessionDescriptionInit }
  | { kind: "answer"; peerId: string; sdp: RTCSessionDescriptionInit }
  | { kind: "ice"; peerId?: string; targetPeerId?: string; candidate: RTCIceCandidateInit };

type ControlMessage =
  | { type: "manifest"; files: P2PFileMeta[]; totalSize: number }
  | { type: "start-transfer" }
  | { type: "file-start"; index: number; name: string; size: number; mimeType: string }
  | { type: "file-end"; index: number }
  | { type: "transfer-complete" }
  | { type: "hb-ping"; ts: number }
  | { type: "hb-pong"; ts: number }
  | { type: "rx-ack"; batchLoaded: number }
  | { type: "peer-closing" };

export interface SenderSessionCallbacks {
  onStatusChange: (status: P2PSenderStatus, message?: string) => void;
  onProgress: (
    batchBytesSent: number,
    fileIndex: number,
    fileBytesSent: number,
    fileDone: boolean
  ) => void;
  onHeartbeat?: (latencyMs: number) => void;
}

export function createP2PSenderSession(
  code: string,
  files: File[],
  callbacks: SenderSessionCallbacks
) {
  warmP2PStack();
  const supabase = getSupabaseBrowser();
  const channelName = `fsync-p2p-${code}`;
  let channel: RealtimeChannel | null = null;
  let pc: RTCPeerConnection | null = null;
  let dataChannel: RTCDataChannel | null = null;
  let ctrlChannel: RTCDataChannel | null = null;
  let activePeerId: string | null = null;
  let handshakeStartedAt = 0;
  let handshakeAttemptId = 0;
  let offerInFlight = false;
  let localOfferSdp: RTCSessionDescriptionInit | null = null;
  let gatheredLocalIce: RTCIceCandidateInit[] = [];
  let pendingIce: RTCIceCandidateInit[] = [];
  let iceRestartAttempted = false;

  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let handshakeWatchdog: ReturnType<typeof setTimeout> | null = null;
  let signalingRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let signalingRetries = 0;
  let lastPongAt = 0;
  let lastAckedBytes = 0;
  let destroyed = false;
  let transferStarted = false;
  let transferCompleted = false;

  const totalSize = files.reduce((sum, f) => sum + f.size, 0);

  const stopHeartbeat = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const stopWatchdog = () => {
    if (handshakeWatchdog) {
      clearTimeout(handshakeWatchdog);
      handshakeWatchdog = null;
    }
  };

  const stopSignalingRetry = () => {
    if (signalingRetryTimer) {
      clearTimeout(signalingRetryTimer);
      signalingRetryTimer = null;
    }
  };

  const releaseSignaling = () => {
    stopSignalingRetry();
    if (channel) {
      const ch = channel;
      channel = null;
      void supabase.removeChannel(ch).catch(() => {});
    }
  };

  const closePeerOnly = () => {
    stopHeartbeat();
    stopWatchdog();
    offerInFlight = false;
    localOfferSdp = null;
    gatheredLocalIce = [];
    iceRestartAttempted = false;
    lastAckedBytes = 0;

    for (const ch of [ctrlChannel, dataChannel]) {
      if (ch) {
        ch.onopen = null;
        ch.onmessage = null;
        ch.onclose = null;
        try {
          ch.close();
        } catch {
          // Ignore
        }
      }
    }
    ctrlChannel = null;
    dataChannel = null;

    if (pc) {
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // Ignore
      }
      pc = null;
    }

    activePeerId = null;
    pendingIce = [];
  };

  const handlePeerDrop = () => {
    if (destroyed || transferCompleted) return;
    closePeerOnly();
    transferStarted = false;
    callbacks.onStatusChange("peer-offline", "Downloader is offline");
    ensureSignaling();
  };

  const sendSignal = (payload: SignalMessage) => {
    if (!channel) return;
    void channel
      .send({
        type: "broadcast",
        event: "signal",
        payload,
      })
      .catch(() => {});
  };

  const sendCtrl = (msg: ControlMessage) => {
    const target =
      ctrlChannel && ctrlChannel.readyState === "open"
        ? ctrlChannel
        : dataChannel && dataChannel.readyState === "open"
          ? dataChannel
          : null;
    if (!target) return;
    try {
      target.send(JSON.stringify(msg));
    } catch {
      // Ignore send on closing channel
    }
  };

  const startHeartbeat = () => {
    stopHeartbeat();
    lastPongAt = Date.now();
    sendCtrl({ type: "hb-ping", ts: Date.now() });
    heartbeatTimer = setInterval(() => {
      if (
        destroyed ||
        transferCompleted ||
        !dataChannel ||
        dataChannel.readyState !== "open"
      ) {
        return;
      }
      if (Date.now() - lastPongAt > 6500) {
        handlePeerDrop();
        return;
      }
      sendCtrl({ type: "hb-ping", ts: Date.now() });
    }, 2000);
  };

  const triggerIceRestart = async (conn: RTCPeerConnection, targetPeerId: string) => {
    if (destroyed || pc !== conn || iceRestartAttempted) return;
    iceRestartAttempted = true;
    try {
      const offer = await conn.createOffer({ iceRestart: true });
      if (destroyed || pc !== conn) return;
      await conn.setLocalDescription(offer);
      localOfferSdp = offer;
      sendSignal({ kind: "offer", targetPeerId, sdp: offer });
    } catch {
      // Ignore ICE restart failure; watchdog handles timeout cleanly
    }
  };

  const ensureSignaling = () => {
    if (destroyed || channel) return;
    try {
      supabase.realtime.connect();
    } catch {
      // Ignore reconnect probe
    }
    const ch = supabase.channel(channelName, {
      config: { broadcast: { self: false } },
    });
    channel = ch;

    ch.on("broadcast", { event: "signal" }, async ({ payload }) => {
      if (destroyed || channel !== ch) return;
      const msg = payload as SignalMessage;

      if (msg.kind === "join") {
        // Another downloader wants to connect
        if (activePeerId && activePeerId !== msg.peerId) {
          const isStillLive =
            dataChannel?.readyState === "open" ||
            Date.now() - handshakeStartedAt < 10_000;
          if (isStillLive) {
            sendSignal({ kind: "busy", targetPeerId: msg.peerId });
            return;
          }
        }

        // Ignore/replay for duplicate join retries from the SAME downloader during active handshake
        if (activePeerId === msg.peerId && pc) {
          if (dataChannel?.readyState === "open") {
            return;
          }
          if (offerInFlight) {
            return;
          }
          if (localOfferSdp && Date.now() - handshakeStartedAt < 4000) {
            sendSignal({
              kind: "offer",
              targetPeerId: msg.peerId,
              sdp: localOfferSdp,
            });
            for (const cand of gatheredLocalIce) {
              sendSignal({ kind: "ice", targetPeerId: msg.peerId, candidate: cand });
            }
            return;
          }
        }

        closePeerOnly();
        activePeerId = msg.peerId;
        handshakeStartedAt = Date.now();
        offerInFlight = true;
        const attemptGen = ++handshakeAttemptId;

        const rtcConfig = await waitForIceConfig();
        if (destroyed || attemptGen !== handshakeAttemptId || channel !== ch) return;

        const conn = new RTCPeerConnection(rtcConfig);
        pc = conn;

        const dc = conn.createDataChannel("fsync-files", { ordered: true });
        dc.binaryType = "arraybuffer";
        dataChannel = dc;

        const cc = conn.createDataChannel("fsync-ctrl", { ordered: true });
        ctrlChannel = cc;

        let openedNotified = false;
        const handleOpen = () => {
          if (destroyed || pc !== conn || openedNotified) return;
          if (dc.readyState !== "open") return;
          openedNotified = true;
          stopWatchdog();
          // Free Supabase Realtime once direct DataChannel is open
          releaseSignaling();

          sendCtrl({
            type: "manifest",
            files: files.map((f) => ({
              name: f.name,
              size: f.size,
              mimeType: f.type || "application/octet-stream",
            })),
            totalSize,
          });

          startHeartbeat();
          callbacks.onStatusChange("connected");
        };

        const handleCtrlMessage = (raw: string) => {
          if (destroyed || pc !== conn) return;
          try {
            const ctrl = JSON.parse(raw) as ControlMessage;
            if (ctrl.type === "hb-pong") {
              lastPongAt = Date.now();
              callbacks.onHeartbeat?.(Math.max(1, Date.now() - ctrl.ts));
            } else if (ctrl.type === "hb-ping") {
              lastPongAt = Date.now();
              sendCtrl({ type: "hb-pong", ts: ctrl.ts });
            } else if (ctrl.type === "rx-ack") {
              if (ctrl.batchLoaded > lastAckedBytes) {
                lastAckedBytes = ctrl.batchLoaded;
              }
            } else if (ctrl.type === "peer-closing") {
              handlePeerDrop();
            }
          } catch {
            // Ignore malformed control payload
          }
        };

        conn.onicecandidate = (e) => {
          if (destroyed || pc !== conn) return;
          if (e.candidate && activePeerId === msg.peerId) {
            const cand = e.candidate.toJSON();
            gatheredLocalIce.push(cand);
            sendSignal({
              kind: "ice",
              targetPeerId: msg.peerId,
              candidate: cand,
            });
          }
        };

        conn.oniceconnectionstatechange = () => {
          if (destroyed || pc !== conn) return;
          if (conn.iceConnectionState === "failed") {
            if (!iceRestartAttempted && activePeerId === msg.peerId) {
              void triggerIceRestart(conn, msg.peerId);
            } else {
              handlePeerDrop();
            }
          }
        };

        conn.onconnectionstatechange = () => {
          if (destroyed || pc !== conn) return;
          if (conn.connectionState === "failed" || conn.connectionState === "closed") {
            handlePeerDrop();
          } else if (conn.connectionState === "disconnected" && dataChannel?.readyState !== "open") {
            handlePeerDrop();
          }
        };

        dc.onopen = handleOpen;
        cc.onopen = () => {
          if (destroyed || pc !== conn) return;
          if (dc.readyState === "open" && !openedNotified) {
            handleOpen();
          }
        };

        dc.onmessage = (event) => {
          if (typeof event.data === "string") handleCtrlMessage(event.data);
        };
        cc.onmessage = (event) => {
          if (typeof event.data === "string") handleCtrlMessage(event.data);
        };

        dc.onclose = () => {
          if (destroyed || pc !== conn) return;
          handlePeerDrop();
        };

        handshakeWatchdog = setTimeout(() => {
          if (destroyed || pc !== conn || dc.readyState === "open") return;
          if (!iceRestartAttempted) {
            void triggerIceRestart(conn, msg.peerId);
          }
        }, 5500);

        try {
          const offer = await conn.createOffer();
          if (destroyed || attemptGen !== handshakeAttemptId || pc !== conn) return;
          await conn.setLocalDescription(offer);
          if (destroyed || attemptGen !== handshakeAttemptId || pc !== conn) return;
          localOfferSdp = offer;
          offerInFlight = false;
          sendSignal({
            kind: "offer",
            targetPeerId: msg.peerId,
            sdp: offer,
          });
        } catch {
          offerInFlight = false;
          if (!destroyed && pc === conn) {
            handlePeerDrop();
          }
        }
      } else if (
        msg.kind === "ice-restart" &&
        msg.peerId === activePeerId &&
        pc
      ) {
        void triggerIceRestart(pc, msg.peerId);
      } else if (msg.kind === "answer" && msg.peerId === activePeerId && pc) {
        const targetPc = pc;
        try {
          await targetPc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          if (destroyed || pc !== targetPc) return;
          const queued = pendingIce;
          pendingIce = [];
          for (const cand of queued) {
            await targetPc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
        } catch {
          // Ignore stale answer mismatch
        }
      } else if (msg.kind === "ice" && msg.peerId === activePeerId && pc) {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
        } else {
          pendingIce.push(msg.candidate);
        }
      }
    });

    ch.subscribe((status) => {
      if (destroyed || channel !== ch) return;
      if (status === "SUBSCRIBED") {
        signalingRetries = 0;
        sendSignal({ kind: "sender-ready" });
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        if (channel === ch) {
          channel = null;
          void supabase.removeChannel(ch).catch(() => {});
        }
        if (signalingRetries < 3) {
          signalingRetries += 1;
          signalingRetryTimer = setTimeout(() => {
            if (!destroyed) ensureSignaling();
          }, 700 * signalingRetries);
        } else {
          callbacks.onStatusChange(
            "error",
            "Live signaling unreachable. Check connection and try again."
          );
        }
      }
    });
  };

  ensureSignaling();

  return {
    async startSending() {
      if (!dataChannel || dataChannel.readyState !== "open") {
        throw new Error("Downloader is not connected yet.");
      }
      if (transferStarted) return;
      transferStarted = true;
      callbacks.onStatusChange("sending");

      const dc = dataChannel;
      dc.send(JSON.stringify({ type: "start-transfer" } satisfies ControlMessage));

      let batchBytesQueued = 0;
      let highestReported = 0;
      let currentIdx = 0;
      let currentFileOffset = 0;
      let currentFileSize = files[0]?.size ?? 0;
      let lastUiEmitAt = 0;
      let lastEmittedFileIdx = -1;

      const emitThrottled = (
        fileIdx: number,
        fileDone: boolean,
        force = false
      ) => {
        const now = performance.now();
        if (!force && fileIdx === lastEmittedFileIdx && now - lastUiEmitAt < 85) {
          return;
        }
        const inFlight = Math.max(0, dc.bufferedAmount);
        const bufferedEstimate = Math.max(0, batchBytesQueued - inFlight);
        const liveBytes =
          lastAckedBytes > 0
            ? lastAckedBytes
            : Math.min(bufferedEstimate, 256 * 1024);
        const flushedTotal = Math.max(
          highestReported,
          Math.min(totalSize, liveBytes)
        );
        highestReported = flushedTotal;

        const fileSentEstimate = fileDone
          ? currentFileSize
          : Math.max(0, currentFileOffset - Math.min(currentFileOffset, inFlight));

        lastUiEmitAt = now;
        lastEmittedFileIdx = fileIdx;
        callbacks.onProgress(flushedTotal, fileIdx, fileSentEstimate, fileDone);
      };

      // Continuous 100ms ticker so Sender stats NEVER freeze during bufferedAmount pauses
      const statsTicker = setInterval(() => {
        if (destroyed || dc.readyState !== "open" || transferCompleted) return;
        emitThrottled(currentIdx, false, true);
      }, 100);

      try {
        for (let i = 0; i < files.length; i++) {
          if (destroyed || dc.readyState !== "open") {
            throw new Error("Downloader went offline.");
          }

          const file = files[i];
          currentIdx = i;
          currentFileOffset = 0;
          currentFileSize = file.size;

          dc.send(
            JSON.stringify({
              type: "file-start",
              index: i,
              name: file.name,
              size: file.size,
              mimeType: file.type || "application/octet-stream",
            } satisfies ControlMessage)
          );
          emitThrottled(i, false, true);

          let offset = 0;
          while (offset < file.size) {
            if (destroyed || dc.readyState !== "open") {
              throw new Error("Downloader went offline.");
            }
            if (dc.bufferedAmount > BUFFER_HIGH_WATER) {
              await waitForBufferLow(dc);
            }

            const nextEnd = Math.min(file.size, offset + CHUNK_SIZE);
            const buffer = await file.slice(offset, nextEnd).arrayBuffer();
            if (destroyed || dc.readyState !== "open") {
              throw new Error("Downloader went offline.");
            }
            dc.send(buffer);
            offset = nextEnd;
            currentFileOffset = offset;
            batchBytesQueued += buffer.byteLength;

            emitThrottled(i, false, false);
          }

          dc.send(JSON.stringify({ type: "file-end", index: i } satisfies ControlMessage));
          emitThrottled(i, i < files.length - 1, true);
        }

        // Wait until local SCTP buffer drains before marking 100% completed
        await waitForBufferDrain(dc);
        highestReported = totalSize;
        emitThrottled(Math.max(0, files.length - 1), true, true);

        dc.send(JSON.stringify({ type: "transfer-complete" } satisfies ControlMessage));
        transferCompleted = true;
        stopHeartbeat();
        callbacks.onStatusChange("completed");
      } finally {
        clearInterval(statsTicker);
      }
    },

    notifyClosing() {
      sendCtrl({ type: "peer-closing" });
    },

    destroy() {
      destroyed = true;
      stopHeartbeat();
      stopWatchdog();
      stopSignalingRetry();
      sendCtrl({ type: "peer-closing" });
      releaseSignaling();
      closePeerOnly();
    },
  };
}

export interface ReceiverSessionCallbacks {
  onStatusChange: (status: P2PReceiverStatus, message?: string) => void;
  onManifest: (files: P2PFileMeta[], totalSize: number) => void;
  onProgress: (
    batchBytesReceived: number,
    fileIndex: number,
    fileBytesReceived: number,
    fileDone: boolean
  ) => void;
  onHeartbeat?: (latencyMs: number) => void;
}

export function createP2PReceiverSession(
  code: string,
  callbacks: ReceiverSessionCallbacks
) {
  warmP2PStack();
  const supabase = getSupabaseBrowser();
  const channelName = `fsync-p2p-${code}`;
  const myPeerId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  let channel: RealtimeChannel | null = null;
  let pc: RTCPeerConnection | null = null;
  let dataChannel: RTCDataChannel | null = null;
  let ctrlChannel: RTCDataChannel | null = null;
  let joinTimer: ReturnType<typeof setInterval> | null = null;
  let subscribeWatchdog: ReturnType<typeof setTimeout> | null = null;
  let connectRestartTimer: ReturnType<typeof setTimeout> | null = null;
  let connectFailTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  let lastPongAt = 0;
  let pendingIce: RTCIceCandidateInit[] = [];
  let destroyed = false;
  let offerReceived = false;
  let isChannelOpen = false;
  let transferCompleted = false;
  let saveTarget: SaveTarget | null = null;

  // Active receiving file state
  let currentFileMeta: { index: number; name: string; size: number; mimeType: string } | null =
    null;
  let currentFileLoaded = 0;
  let batchLoaded = 0;
  let currentChunks: Uint8Array<ArrayBuffer>[] = [];
  let currentWritable: Awaited<ReturnType<DiskFileHandleLike["createWritable"]>> | null =
    null;
  let writeChain: Promise<void> = Promise.resolve();
  let lastProgressEmitAt = 0;
  let lastAckSentAt = 0;

  const stopJoinRetries = () => {
    if (joinTimer) {
      clearInterval(joinTimer);
      joinTimer = null;
    }
  };

  const stopWatchdogs = () => {
    if (subscribeWatchdog) {
      clearTimeout(subscribeWatchdog);
      subscribeWatchdog = null;
    }
    if (connectRestartTimer) {
      clearTimeout(connectRestartTimer);
      connectRestartTimer = null;
    }
    if (connectFailTimer) {
      clearTimeout(connectFailTimer);
      connectFailTimer = null;
    }
  };

  const stopHeartbeat = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const releaseSignaling = () => {
    stopJoinRetries();
    if (channel) {
      const ch = channel;
      channel = null;
      void supabase.removeChannel(ch).catch(() => {});
    }
  };

  const closeCurrentPeer = () => {
    stopHeartbeat();
    for (const ch of [ctrlChannel, dataChannel]) {
      if (ch) {
        ch.onopen = null;
        ch.onmessage = null;
        ch.onclose = null;
        try {
          ch.close();
        } catch {
          // Ignore
        }
      }
    }
    ctrlChannel = null;
    dataChannel = null;
    if (pc) {
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      pc.ondatachannel = null;
      try {
        pc.close();
      } catch {
        // Ignore
      }
      pc = null;
    }
  };

  const handleSenderDrop = () => {
    if (destroyed || transferCompleted) return;
    stopHeartbeat();
    stopWatchdogs();
    stopJoinRetries();
    callbacks.onStatusChange("peer-offline", "Uploader is offline");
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

  const sendSignal = (payload: SignalMessage) => {
    if (!channel) return;
    void channel
      .send({
        type: "broadcast",
        event: "signal",
        payload,
      })
      .catch(() => {});
  };

  const sendCtrl = (msg: ControlMessage) => {
    const target =
      ctrlChannel && ctrlChannel.readyState === "open"
        ? ctrlChannel
        : dataChannel && dataChannel.readyState === "open"
          ? dataChannel
          : null;
    if (!target) return;
    try {
      target.send(JSON.stringify(msg));
    } catch {
      // Ignore closed channel
    }
  };

  const armConnectWatchdogs = () => {
    stopWatchdogs();
    connectRestartTimer = setTimeout(() => {
      if (destroyed || isChannelOpen) return;
      if (channel) {
        sendSignal({ kind: "ice-restart", peerId: myPeerId });
      }
    }, 5500);

    connectFailTimer = setTimeout(() => {
      if (destroyed || isChannelOpen) return;
      releaseSignaling();
      closeCurrentPeer();
      callbacks.onStatusChange(
        "error",
        "Direct link blocked by hotspot/NAT firewall. Use shared Wi-Fi, Small Files (≤50 MB), or add TURN relay."
      );
    }, 15_000);
  };

  const handleControlPayload = (raw: string) => {
    try {
      const ctrl = JSON.parse(raw) as ControlMessage;

      if (ctrl.type === "hb-ping") {
        lastPongAt = Date.now();
        sendCtrl({ type: "hb-pong", ts: ctrl.ts });
      } else if (ctrl.type === "hb-pong") {
        lastPongAt = Date.now();
        callbacks.onHeartbeat?.(Math.max(1, Date.now() - ctrl.ts));
      } else if (ctrl.type === "manifest") {
        callbacks.onManifest(ctrl.files, ctrl.totalSize);
      } else if (ctrl.type === "start-transfer") {
        callbacks.onStatusChange("receiving");
      } else if (ctrl.type === "file-start") {
        currentFileMeta = {
          index: ctrl.index,
          name: ctrl.name,
          size: ctrl.size,
          mimeType: ctrl.mimeType,
        };
        currentFileLoaded = 0;
        currentChunks = [];
        currentWritable = null;
        lastProgressEmitAt = 0;

        if (saveTarget) {
          const target = saveTarget;
          writeChain = writeChain.then(async () => {
            if (target.mode === "single-file" && target.fileHandle) {
              currentWritable = await target.fileHandle.createWritable();
            } else if (target.mode === "directory" && target.dirHandle) {
              const fh = await target.dirHandle.getFileHandle(ctrl.name, {
                create: true,
              });
              currentWritable = await fh.createWritable();
            }
          });
        }
        callbacks.onProgress(batchLoaded, ctrl.index, 0, false);
      } else if (ctrl.type === "file-end") {
        const finishedMeta = currentFileMeta;
        const chunksCopy = currentChunks;
        currentChunks = [];
        sendCtrl({ type: "rx-ack", batchLoaded });

        if (saveTarget) {
          writeChain = writeChain.then(async () => {
            if (currentWritable) {
              await currentWritable.close();
              currentWritable = null;
            }
            if (finishedMeta) {
              callbacks.onProgress(
                batchLoaded,
                finishedMeta.index,
                finishedMeta.size,
                true
              );
            }
          });
        } else if (finishedMeta) {
          const blob = new Blob(chunksCopy, {
            type: finishedMeta.mimeType || "application/octet-stream",
          });
          triggerBlobSave(blob, finishedMeta.name);
          callbacks.onProgress(
            batchLoaded,
            finishedMeta.index,
            finishedMeta.size,
            true
          );
        }
      } else if (ctrl.type === "transfer-complete") {
        writeChain = writeChain.then(() => {
          transferCompleted = true;
          stopHeartbeat();
          callbacks.onStatusChange("completed");
        });
      } else if (ctrl.type === "peer-closing") {
        handleSenderDrop();
      }
    } catch {
      // Ignore malformed control payload
    }
  };

  const wireDataChannel = (dc: RTCDataChannel) => {
    dc.binaryType = "arraybuffer";
    dataChannel = dc;

    const handleOpen = () => {
      if (destroyed || isChannelOpen) return;
      isChannelOpen = true;
      stopWatchdogs();
      releaseSignaling();

      lastPongAt = Date.now();
      stopHeartbeat();
      sendCtrl({ type: "hb-ping", ts: Date.now() });
      heartbeatTimer = setInterval(() => {
        if (destroyed || transferCompleted || dc.readyState !== "open") return;
        if (Date.now() - lastPongAt > 6500) {
          handleSenderDrop();
          return;
        }
        sendCtrl({ type: "hb-ping", ts: Date.now() });
      }, 2000);

      callbacks.onStatusChange("connected");
    };

    if (dc.readyState === "open") {
      handleOpen();
    } else {
      dc.onopen = handleOpen;
    }

    dc.onclose = () => {
      if (!destroyed && dataChannel === dc) {
        handleSenderDrop();
      }
    };

    dc.onmessage = (event) => {
      if (typeof event.data === "string") {
        handleControlPayload(event.data);
      } else if (event.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(event.data);
        const meta = currentFileMeta;
        currentFileLoaded += bytes.byteLength;
        batchLoaded += bytes.byteLength;

        const loadedSnapshot = currentFileLoaded;
        const batchSnapshot = batchLoaded;

        if (saveTarget) {
          writeChain = writeChain.then(async () => {
            if (currentWritable) {
              await currentWritable.write(bytes);
            } else {
              currentChunks.push(bytes);
            }
            const now = performance.now();
            if (meta && now - lastProgressEmitAt >= 85) {
              lastProgressEmitAt = now;
              callbacks.onProgress(batchSnapshot, meta.index, loadedSnapshot, false);
            }
          });
        } else {
          currentChunks.push(bytes);
          const now = performance.now();
          if (meta && now - lastProgressEmitAt >= 85) {
            lastProgressEmitAt = now;
            callbacks.onProgress(batchSnapshot, meta.index, loadedSnapshot, false);
          }
        }

        const nowAck = performance.now();
        if (ctrlChannel?.readyState === "open" && nowAck - lastAckSentAt >= 100) {
          lastAckSentAt = nowAck;
          sendCtrl({ type: "rx-ack", batchLoaded: batchSnapshot });
        }
      }
    };
  };

  ch.on("broadcast", { event: "signal" }, async ({ payload }) => {
    if (destroyed || channel !== ch) return;
    const msg = payload as SignalMessage;

    if (msg.kind === "sender-ready" && !offerReceived && !isChannelOpen) {
      sendSignal({ kind: "join", peerId: myPeerId });
      return;
    }

    if (msg.kind === "busy" && msg.targetPeerId === myPeerId) {
      stopWatchdogs();
      releaseSignaling();
      callbacks.onStatusChange(
        "error",
        "Another downloader is already connected to this code."
      );
      return;
    }

    if (msg.kind === "offer" && msg.targetPeerId === myPeerId) {
      const isIceRestartOffer = Boolean(pc && pc.remoteDescription && offerReceived);
      offerReceived = true;
      stopJoinRetries();

      let conn: RTCPeerConnection;
      if (isIceRestartOffer && pc) {
        conn = pc;
      } else {
        const rtcConfig = await waitForIceConfig();
        if (destroyed || channel !== ch) return;
        closeCurrentPeer();
        pendingIce = [];
        conn = new RTCPeerConnection(rtcConfig);
        pc = conn;
        armConnectWatchdogs();

        conn.onicecandidate = (e) => {
          if (destroyed || pc !== conn) return;
          if (e.candidate) {
            sendSignal({
              kind: "ice",
              peerId: myPeerId,
              candidate: e.candidate.toJSON(),
            });
          }
        };

        conn.oniceconnectionstatechange = () => {
          if (destroyed || pc !== conn) return;
          if (conn.iceConnectionState === "failed") {
            if (!isChannelOpen && channel) {
              sendSignal({ kind: "ice-restart", peerId: myPeerId });
            } else {
              handleSenderDrop();
            }
          }
        };

        conn.onconnectionstatechange = () => {
          if (destroyed || pc !== conn) return;
          if (conn.connectionState === "failed" || conn.connectionState === "closed") {
            handleSenderDrop();
          } else if (conn.connectionState === "disconnected" && isChannelOpen) {
            handleSenderDrop();
          }
        };

        conn.ondatachannel = (ev) => {
          if (destroyed || pc !== conn) return;
          if (ev.channel.label === "fsync-ctrl") {
            const cc = ev.channel;
            ctrlChannel = cc;
            cc.onmessage = (event) => {
              if (typeof event.data === "string") handleControlPayload(event.data);
            };
          } else {
            wireDataChannel(ev.channel);
          }
        };
      }

      try {
        await conn.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        if (destroyed || pc !== conn) return;
        const answer = await conn.createAnswer();
        if (destroyed || pc !== conn) return;
        await conn.setLocalDescription(answer);
        if (destroyed || pc !== conn) return;
        sendSignal({
          kind: "answer",
          peerId: myPeerId,
          sdp: answer,
        });

        const queued = pendingIce;
        pendingIce = [];
        for (const cand of queued) {
          await conn.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
      } catch {
        // Ignore superseded SDP race
      }
    } else if (
      msg.kind === "ice" &&
      msg.targetPeerId === myPeerId &&
      msg.candidate
    ) {
      if (pc && pc.remoteDescription) {
        await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
      } else {
        pendingIce.push(msg.candidate);
      }
    }
  });

  let isSubscribed = false;
  const subscribeKickTimer = setTimeout(() => {
    if (destroyed || isSubscribed || offerReceived || isChannelOpen) return;
    try {
      supabase.realtime.connect();
    } catch {
      // Ignore reconnect probe
    }
  }, 4500);

  subscribeWatchdog = setTimeout(() => {
    clearTimeout(subscribeKickTimer);
    if (destroyed || offerReceived || isChannelOpen) return;
    stopJoinRetries();
    releaseSignaling();
    callbacks.onStatusChange(
      "error",
      "Could not reach live signaling channel. Check internet and tap Retry."
    );
  }, 15_000);

  ch.subscribe((status) => {
    if (destroyed || channel !== ch) return;
    if (status === "SUBSCRIBED") {
      isSubscribed = true;
      clearTimeout(subscribeKickTimer);
      sendSignal({ kind: "join", peerId: myPeerId });
      let attempts = 0;
      stopJoinRetries();
      joinTimer = setInterval(() => {
        if (destroyed || offerReceived || isChannelOpen || attempts >= 9) {
          stopJoinRetries();
          if (!offerReceived && !isChannelOpen && !destroyed) {
            stopWatchdogs();
            callbacks.onStatusChange(
              "peer-offline",
              "Uploader is offline or unreachable"
            );
          }
          return;
        }
        attempts++;
        sendSignal({ kind: "join", peerId: myPeerId });
      }, 950);
    } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
      stopWatchdogs();
      stopJoinRetries();
      releaseSignaling();
      callbacks.onStatusChange(
        "error",
        "Signaling service unavailable. Check connection and tap Retry."
      );
    }
  });

  return {
    setSaveTarget(target: SaveTarget | null) {
      saveTarget = target;
    },

    notifyClosing() {
      sendCtrl({ type: "peer-closing" });
    },

    destroy() {
      destroyed = true;
      clearTimeout(subscribeKickTimer);
      stopHeartbeat();
      stopWatchdogs();
      stopJoinRetries();
      sendCtrl({ type: "peer-closing" });
      releaseSignaling();
      closeCurrentPeer();
    },
  };
}

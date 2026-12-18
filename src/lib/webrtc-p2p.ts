import type { RealtimeChannel } from "@supabase/supabase-js";
import { getSupabaseBrowser } from "./supabase-browser";

export const CHUNK_SIZE = 64 * 1024; // 64 KB chunks
const BUFFER_HIGH_WATER = 1024 * 1024; // 1 MB
const BUFFER_LOW_THRESHOLD = 256 * 1024; // 256 KB
export const LARGE_BLOB_WARN_BYTES = 750 * 1024 * 1024; // 750 MB warning for browsers without disk stream

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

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
    const onLow = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error("Peer connection closed during transfer."));
    };
    const cleanup = () => {
      channel.removeEventListener("bufferedamountlow", onLow);
      channel.removeEventListener("close", onClose);
    };
    channel.addEventListener("bufferedamountlow", onLow);
    channel.addEventListener("close", onClose);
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
  | { kind: "join"; peerId: string }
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
  const supabase = getSupabaseBrowser();
  const channelName = `fsync-p2p-${code}`;
  let channel: RealtimeChannel | null = null;
  let pc: RTCPeerConnection | null = null;
  let dataChannel: RTCDataChannel | null = null;
  let activePeerId: string | null = null;
  let pendingIce: RTCIceCandidateInit[] = [];
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let lastPongAt = 0;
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

  const releaseSignaling = () => {
    if (channel) {
      const ch = channel;
      channel = null;
      void ch.unsubscribe().then(() => supabase.removeChannel(ch)).catch(() => {});
    }
  };

  const closePeerOnly = () => {
    stopHeartbeat();
    if (dataChannel) {
      try {
        dataChannel.close();
      } catch {
        // Ignore
      }
      dataChannel = null;
    }
    if (pc) {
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
    // Re-subscribe briefly so the downloader can reconnect using the same 4-digit code
    ensureSignaling();
  };

  const sendSignal = (payload: SignalMessage) => {
    if (!channel) return;
    void channel.send({
      type: "broadcast",
      event: "signal",
      payload,
    });
  };

  const ensureSignaling = () => {
    if (destroyed || channel) return;
    const ch = supabase.channel(channelName, {
      config: { broadcast: { self: false } },
    });
    channel = ch;

    ch.on("broadcast", { event: "signal" }, async ({ payload }) => {
      if (destroyed) return;
      const msg = payload as SignalMessage;

      if (msg.kind === "join") {
        if (activePeerId && activePeerId !== msg.peerId) {
          sendSignal({ kind: "busy", targetPeerId: msg.peerId });
          return;
        }

        closePeerOnly();
        activePeerId = msg.peerId;
        const conn = new RTCPeerConnection(RTC_CONFIG);
        pc = conn;

        const dc = conn.createDataChannel("fsync-files", { ordered: true });
        dc.binaryType = "arraybuffer";
        dataChannel = dc;

        conn.onicecandidate = (e) => {
          if (e.candidate && activePeerId === msg.peerId) {
            sendSignal({
              kind: "ice",
              targetPeerId: msg.peerId,
              candidate: e.candidate.toJSON(),
            });
          }
        };

        conn.onconnectionstatechange = () => {
          if (
            conn.connectionState === "disconnected" ||
            conn.connectionState === "failed" ||
            conn.connectionState === "closed"
          ) {
            handlePeerDrop();
          }
        };

        dc.onopen = () => {
          if (destroyed) return;
          // Disconnect Supabase Realtime immediately once direct WebRTC DataChannel is open
          releaseSignaling();

          const manifest: ControlMessage = {
            type: "manifest",
            files: files.map((f) => ({
              name: f.name,
              size: f.size,
              mimeType: f.type || "application/octet-stream",
            })),
            totalSize,
          };
          dc.send(JSON.stringify(manifest));

          lastPongAt = Date.now();
          stopHeartbeat();
          dc.send(JSON.stringify({ type: "hb-ping", ts: Date.now() } satisfies ControlMessage));
          heartbeatTimer = setInterval(() => {
            if (destroyed || transferCompleted || dc.readyState !== "open") return;
            if (Date.now() - lastPongAt > 6000) {
              handlePeerDrop();
              return;
            }
            try {
              dc.send(
                JSON.stringify({ type: "hb-ping", ts: Date.now() } satisfies ControlMessage)
              );
            } catch {
              handlePeerDrop();
            }
          }, 2000);

          callbacks.onStatusChange("connected");
        };

        dc.onmessage = (event) => {
          if (typeof event.data === "string") {
            try {
              const ctrl = JSON.parse(event.data) as ControlMessage;
              if (ctrl.type === "hb-pong") {
                lastPongAt = Date.now();
                callbacks.onHeartbeat?.(Math.max(1, Date.now() - ctrl.ts));
              } else if (ctrl.type === "hb-ping" && dc.readyState === "open") {
                lastPongAt = Date.now();
                dc.send(
                  JSON.stringify({ type: "hb-pong", ts: ctrl.ts } satisfies ControlMessage)
                );
              } else if (ctrl.type === "peer-closing") {
                handlePeerDrop();
              }
            } catch {
              // Ignore malformed control payload
            }
          }
        };

        dc.onclose = () => {
          handlePeerDrop();
        };

        const offer = await conn.createOffer();
        await conn.setLocalDescription(offer);
        sendSignal({
          kind: "offer",
          targetPeerId: msg.peerId,
          sdp: offer,
        });
      } else if (msg.kind === "answer" && msg.peerId === activePeerId && pc) {
        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        for (const cand of pendingIce) {
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        pendingIce = [];
      } else if (msg.kind === "ice" && msg.peerId === activePeerId && pc) {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
        } else {
          pendingIce.push(msg.candidate);
        }
      }
    });

    ch.subscribe();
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

      let batchBytesSent = 0;

      for (let i = 0; i < files.length; i++) {
        if (destroyed || dc.readyState !== "open") {
          throw new Error("Downloader went offline.");
        }

        const file = files[i];
        dc.send(
          JSON.stringify({
            type: "file-start",
            index: i,
            name: file.name,
            size: file.size,
            mimeType: file.type || "application/octet-stream",
          } satisfies ControlMessage)
        );

        let offset = 0;
        while (offset < file.size) {
          if (destroyed || dc.readyState !== "open") {
            throw new Error("Downloader went offline.");
          }
          await waitForBufferLow(dc);

          const nextEnd = Math.min(file.size, offset + CHUNK_SIZE);
          const buffer = await file.slice(offset, nextEnd).arrayBuffer();
          dc.send(buffer);
          offset = nextEnd;
          batchBytesSent += buffer.byteLength;

          callbacks.onProgress(batchBytesSent, i, offset, false);
        }

        dc.send(JSON.stringify({ type: "file-end", index: i } satisfies ControlMessage));
        callbacks.onProgress(batchBytesSent, i, file.size, true);
      }

      dc.send(JSON.stringify({ type: "transfer-complete" } satisfies ControlMessage));
      transferCompleted = true;
      stopHeartbeat();
      callbacks.onStatusChange("completed");
    },

    notifyClosing() {
      if (dataChannel && dataChannel.readyState === "open") {
        try {
          dataChannel.send(
            JSON.stringify({ type: "peer-closing" } satisfies ControlMessage)
          );
        } catch {
          // Ignore
        }
      }
    },

    destroy() {
      destroyed = true;
      stopHeartbeat();
      if (dataChannel && dataChannel.readyState === "open") {
        try {
          dataChannel.send(
            JSON.stringify({ type: "peer-closing" } satisfies ControlMessage)
          );
        } catch {
          // Ignore
        }
      }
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
  const supabase = getSupabaseBrowser();
  const channelName = `fsync-p2p-${code}`;
  const myPeerId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  let channel: RealtimeChannel | null = null;
  let pc: RTCPeerConnection | null = null;
  let dataChannel: RTCDataChannel | null = null;
  let joinTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let lastPongAt = 0;
  let pendingIce: RTCIceCandidateInit[] = [];
  let destroyed = false;
  let offerReceived = false;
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
  // Serialize async writes to FileSystemWritableFileStream so chunk order is strictly preserved
  let writeChain: Promise<void> = Promise.resolve();

  const stopJoinRetries = () => {
    if (joinTimer) {
      clearInterval(joinTimer);
      joinTimer = null;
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
      void ch.unsubscribe().then(() => supabase.removeChannel(ch)).catch(() => {});
    }
  };

  const handleSenderDrop = () => {
    if (destroyed || transferCompleted) return;
    stopHeartbeat();
    callbacks.onStatusChange("peer-offline", "Uploader is offline");
  };

  const ch = supabase.channel(channelName, {
    config: { broadcast: { self: false } },
  });
  channel = ch;

  const sendSignal = (payload: SignalMessage) => {
    if (!channel) return;
    void channel.send({
      type: "broadcast",
      event: "signal",
      payload,
    });
  };

  ch.on("broadcast", { event: "signal" }, async ({ payload }) => {
    if (destroyed) return;
    const msg = payload as SignalMessage;

    if (msg.kind === "busy" && msg.targetPeerId === myPeerId) {
      releaseSignaling();
      callbacks.onStatusChange(
        "error",
        "Another downloader is already connected to this code."
      );
      return;
    }

    if (msg.kind === "offer" && msg.targetPeerId === myPeerId) {
      offerReceived = true;
      stopJoinRetries();

      const conn = new RTCPeerConnection(RTC_CONFIG);
      pc = conn;

      conn.onicecandidate = (e) => {
        if (e.candidate) {
          sendSignal({
            kind: "ice",
            peerId: myPeerId,
            candidate: e.candidate.toJSON(),
          });
        }
      };

      conn.onconnectionstatechange = () => {
        if (
          conn.connectionState === "disconnected" ||
          conn.connectionState === "failed" ||
          conn.connectionState === "closed"
        ) {
          handleSenderDrop();
        }
      };

      conn.ondatachannel = (ev) => {
        const dc = ev.channel;
        dc.binaryType = "arraybuffer";
        dataChannel = dc;

        dc.onopen = () => {
          if (destroyed) return;
          // Immediately free Supabase Realtime once P2P channel opens
          releaseSignaling();

          lastPongAt = Date.now();
          stopHeartbeat();
          dc.send(JSON.stringify({ type: "hb-ping", ts: Date.now() } satisfies ControlMessage));
          heartbeatTimer = setInterval(() => {
            if (destroyed || transferCompleted || dc.readyState !== "open") return;
            if (Date.now() - lastPongAt > 6000) {
              handleSenderDrop();
              return;
            }
            try {
              dc.send(
                JSON.stringify({ type: "hb-ping", ts: Date.now() } satisfies ControlMessage)
              );
            } catch {
              handleSenderDrop();
            }
          }, 2000);

          callbacks.onStatusChange("connected");
        };

        dc.onclose = () => {
          handleSenderDrop();
        };

        dc.onmessage = (event) => {
          if (typeof event.data === "string") {
            try {
              const ctrl = JSON.parse(event.data) as ControlMessage;

              if (ctrl.type === "hb-ping" && dc.readyState === "open") {
                lastPongAt = Date.now();
                dc.send(
                  JSON.stringify({ type: "hb-pong", ts: ctrl.ts } satisfies ControlMessage)
                );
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

                writeChain = writeChain.then(async () => {
                  if (!saveTarget) return;
                  if (saveTarget.mode === "single-file" && saveTarget.fileHandle) {
                    currentWritable = await saveTarget.fileHandle.createWritable();
                  } else if (saveTarget.mode === "directory" && saveTarget.dirHandle) {
                    const fh = await saveTarget.dirHandle.getFileHandle(ctrl.name, {
                      create: true,
                    });
                    currentWritable = await fh.createWritable();
                  }
                });
              } else if (ctrl.type === "file-end") {
                const finishedMeta = currentFileMeta;
                const chunksCopy = currentChunks;
                currentChunks = [];

                writeChain = writeChain.then(async () => {
                  if (currentWritable) {
                    await currentWritable.close();
                    currentWritable = null;
                  } else if (finishedMeta) {
                    const blob = new Blob(chunksCopy, {
                      type: finishedMeta.mimeType || "application/octet-stream",
                    });
                    triggerBlobSave(blob, finishedMeta.name);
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
          } else if (event.data instanceof ArrayBuffer) {
            const bytes = new Uint8Array(event.data);
            const meta = currentFileMeta;
            currentFileLoaded += bytes.byteLength;
            batchLoaded += bytes.byteLength;

            const loadedSnapshot = currentFileLoaded;
            const batchSnapshot = batchLoaded;

            writeChain = writeChain.then(async () => {
              if (currentWritable) {
                await currentWritable.write(bytes);
              } else {
                currentChunks.push(bytes);
              }
              if (meta) {
                callbacks.onProgress(batchSnapshot, meta.index, loadedSnapshot, false);
              }
            });
          }
        };
      };

      await conn.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      const answer = await conn.createAnswer();
      await conn.setLocalDescription(answer);
      sendSignal({
        kind: "answer",
        peerId: myPeerId,
        sdp: answer,
      });

      for (const cand of pendingIce) {
        await conn.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }
      pendingIce = [];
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

  ch.subscribe((status) => {
    if (status === "SUBSCRIBED" && !destroyed) {
      sendSignal({ kind: "join", peerId: myPeerId });
      let attempts = 0;
      joinTimer = setInterval(() => {
        if (destroyed || offerReceived || attempts >= 6) {
          stopJoinRetries();
          if (!offerReceived && !destroyed) {
            callbacks.onStatusChange(
              "peer-offline",
              "Uploader is offline or unreachable"
            );
          }
          return;
        }
        attempts++;
        sendSignal({ kind: "join", peerId: myPeerId });
      }, 1500);
    }
  });

  return {
    setSaveTarget(target: SaveTarget | null) {
      saveTarget = target;
    },

    notifyClosing() {
      if (dataChannel && dataChannel.readyState === "open") {
        try {
          dataChannel.send(
            JSON.stringify({ type: "peer-closing" } satisfies ControlMessage)
          );
        } catch {
          // Ignore
        }
      }
    },

    destroy() {
      destroyed = true;
      stopHeartbeat();
      if (dataChannel && dataChannel.readyState === "open") {
        try {
          dataChannel.send(
            JSON.stringify({ type: "peer-closing" } satisfies ControlMessage)
          );
        } catch {
          // Ignore
        }
      }
      releaseSignaling();
      if (dataChannel) {
        try {
          dataChannel.close();
        } catch {
          // Ignore
        }
        dataChannel = null;
      }
      if (pc) {
        try {
          pc.close();
        } catch {
          // Ignore
        }
        pc = null;
      }
    },
  };
}

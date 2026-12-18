import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun2.l.google.com:19302" },
  { urls: "stun:global.stun.twilio.com:3478" },
];

let cachedDynamicIce: { expiresAt: number; iceServers: RTCIceServer[] } | null = null;

async function resolveOptionalTurnServers(): Promise<RTCIceServer[]> {
  if (cachedDynamicIce && cachedDynamicIce.expiresAt > Date.now()) {
    return cachedDynamicIce.iceServers;
  }

  const servers: RTCIceServer[] = [...DEFAULT_STUN_SERVERS];

  const rawJson = process.env.ICE_SERVERS_JSON;
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object" && "urls" in item) {
            servers.push(item as RTCIceServer);
          }
        }
      }
    } catch {
      // Ignore malformed custom ICE JSON
    }
  }

  const cfKeyId = process.env.CLOUDFLARE_TURN_KEY_ID;
  const cfToken = process.env.CLOUDFLARE_TURN_API_TOKEN;
  if (cfKeyId && cfToken) {
    try {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(cfKeyId)}/credentials/generate`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cfToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ttl: 3600 }),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as { iceServers?: RTCIceServer | RTCIceServer[] };
        if (Array.isArray(data.iceServers)) {
          servers.push(...data.iceServers);
        } else if (data.iceServers) {
          servers.push(data.iceServers);
        }
      }
    } catch {
      // Fall back cleanly to default STUN list
    }
  }

  const meteredApp = process.env.METERED_APP_NAME;
  const meteredKey = process.env.METERED_API_KEY;
  if (meteredApp && meteredKey) {
    try {
      const res = await fetch(
        `https://${encodeURIComponent(meteredApp)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredKey)}`
      );
      if (res.ok) {
        const list = (await res.json()) as unknown;
        if (Array.isArray(list)) {
          for (const item of list) {
            if (item && typeof item === "object" && "urls" in item) {
              servers.push(item as RTCIceServer);
            }
          }
        }
      }
    } catch {
      // Fall back cleanly to default STUN list
    }
  }

  cachedDynamicIce = {
    expiresAt: Date.now() + 5 * 60_000,
    iceServers: servers,
  };

  return servers;
}

export async function GET() {
  const iceServers = await resolveOptionalTurnServers();
  return NextResponse.json(
    { iceServers },
    {
      headers: {
        "Cache-Control": "private, max-age=120",
      },
    }
  );
}

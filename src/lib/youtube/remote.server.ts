import { BROWSER_UA, withTimeout } from "../media/http.server";
import { watchUrl } from "./parse";
import { probeStreamReadable } from "./stream-proxy.server";
import type { VideoPreset } from "./types";

export type RemoteKind = "360" | "720" | "mp3";

const CACHE_TTL_MS = 8 * 60 * 1000;
const POLL_MS = 1_400;
const POLL_BUDGET_MS = 35_000;

const cache = new Map<string, { expires: number; url: string }>();

const PIPED_FALLBACK_APIS = [
  "https://pipedapi.ducks.party",
  "https://api.piped.private.coffee",
  "https://pipedapi.kavin.rocks",
];

const INVIDIOUS_FALLBACK_APIS = [
  "https://inv.nadeko.net",
  "https://invidious.nerdvpn.de",
  "https://yt.chocolatemoo53.com",
];

function getEnv(name: string): string | undefined {
  if (typeof process === "undefined") return undefined;
  const v = process.env[name]?.trim();
  return v || undefined;
}

export function hasConfiguredRemoteProvider(): boolean {
  return Boolean(getEnv("COBALT_API_URL") || getEnv("VIDEO_DOWNLOAD_API_KEY"));
}

export function remoteFallbackPresets(): VideoPreset[] {
  return [
    {
      id: "remote-720",
      itag: 22,
      label: "720p со звуком",
      kind: "muxed",
      ext: "mp4",
      mime: "video/mp4",
      hasAudio: true,
      hasVideo: true,
      qualityLabel: "720p",
      sizeBytes: null,
      note: "готовый файл, видео и звук",
    },
    {
      id: "remote-360",
      itag: 18,
      label: "360p со звуком",
      kind: "muxed",
      ext: "mp4",
      mime: "video/mp4",
      hasAudio: true,
      hasVideo: true,
      qualityLabel: "360p",
      sizeBytes: null,
      note: "готовый файл, видео и звук",
    },
    {
      id: "remote-mp3",
      itag: 140,
      label: "Только звук",
      kind: "audio",
      ext: "mp3",
      mime: "audio/mpeg",
      hasAudio: true,
      hasVideo: false,
      qualityLabel: "mp3",
      sizeBytes: null,
      note: "MP3",
    },
  ];
}

export function remoteKindForPreset(
  presetId: string,
  qualityLabel?: string | null,
  kind?: string,
): RemoteKind {
  const blob = `${presetId} ${qualityLabel ?? ""} ${kind ?? ""}`.toLowerCase();
  if (blob.includes("mp3") || blob.includes("audio") || kind === "audio") {
    return "mp3";
  }
  const q = Number.parseInt(qualityLabel ?? "", 10);
  if ((Number.isFinite(q) && q >= 720) || /720|1080|2160|4k/.test(blob)) {
    return "720";
  }
  return "360";
}

export function isRemoteUrl(url: string): boolean {
  return url.startsWith("remote:");
}

export function kindFromRemoteUrl(url: string): RemoteKind {
  const raw = url.slice("remote:".length);
  if (raw === "720" || raw === "mp3") return raw;
  return "360";
}

function cacheKey(videoId: string, kind: RemoteKind): string {
  return `${videoId}:${kind}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asHttpUrl(value: unknown): string | null {
  return typeof value === "string" && value.startsWith("http") ? value : null;
}

async function resolveViaCobalt(videoId: string, kind: RemoteKind): Promise<string | null> {
  const base = getEnv("COBALT_API_URL");
  if (!base) return null;
  const apiKey = getEnv("COBALT_API_KEY");
  const endpoint = base.endsWith("/") ? base : `${base}/`;

  const body =
    kind === "mp3"
      ? {
          url: watchUrl(videoId),
          downloadMode: "audio",
          audioFormat: "mp3",
          audioBitrate: "192",
        }
      : {
          url: watchUrl(videoId),
          downloadMode: "auto",
          videoQuality: kind === "720" ? "720" : "360",
          youtubeVideoCodec: "h264",
        };

  try {
    const headers: Record<string, string> = {
      accept: "application/json",
      "content-type": "application/json",
      "user-agent": BROWSER_UA,
    };
    if (apiKey) {
      headers.authorization = apiKey.includes(" ") ? apiKey : `Api-Key ${apiKey}`;
    }
    const res = await withTimeout(
      fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "follow",
      }),
      18_000,
      "cobalt timeout",
    );
    if (!res.ok) return null;
    const data = asRecord(await res.json());
    if (!data) return null;
    const url = asHttpUrl(data.url);
    if (!url) return null;
    return url;
  } catch {
    return null;
  }
}

async function readJson(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Record<string, unknown> | null> {
  try {
    const res = await withTimeout(
      fetch(url, { headers, redirect: "follow" }),
      timeoutMs,
      "remote timeout",
    );
    if (!res.ok) return null;
    return asRecord(await res.json());
  } catch {
    return null;
  }
}

async function resolveViaVideoDownloadApi(
  videoId: string,
  kind: RemoteKind,
): Promise<string | null> {
  const apiKey = getEnv("VIDEO_DOWNLOAD_API_KEY");
  if (!apiKey) return null;

  const headers: Record<string, string> = {
    accept: "application/json,text/plain,*/*",
    "user-agent": BROWSER_UA,
    referer: "https://loader.to/",
  };

  for (const host of ["https://p.savenow.to/api/v2/download", "https://p.lbserver.xyz/api/v2/download"]) {
    const start = new URL(host);
    start.searchParams.set("format", kind);
    start.searchParams.set("url", watchUrl(videoId));
    start.searchParams.set("apikey", apiKey);

    const started = await readJson(start.href, headers, 12_000);
    if (!started) continue;
    const ready = asHttpUrl(started.download_url) ?? asHttpUrl(started.url);
    if (ready) return ready;

    const progressUrl = asHttpUrl(started.progress_url);
    if (!progressUrl) continue;

    const deadline = Date.now() + POLL_BUDGET_MS;
    while (Date.now() < deadline) {
      await sleep(POLL_MS);
      const progress = await readJson(progressUrl, headers, 12_000);
      if (!progress) continue;
      const text = String(progress.text ?? progress.message ?? "");
      if (/error|fail|invalid|not found/i.test(text) && !asHttpUrl(progress.download_url)) {
        break;
      }
      const url = asHttpUrl(progress.download_url);
      if (url) return url;
    }
  }
  return null;
}

type PublicStreamPick = {
  url: string;
  mime: string;
  ext: string;
  qualityLabel: string;
  kind: "muxed" | "audio";
  sizeBytes: number | null;
};

async function resolveFromInvidious(videoId: string, kind: RemoteKind): Promise<PublicStreamPick | null> {
  const results = await Promise.allSettled(
    INVIDIOUS_FALLBACK_APIS.map(async (base): Promise<PublicStreamPick | null> => {
      const res = await withTimeout(
        fetch(`${base}/api/v1/videos/${videoId}`, {
          headers: { accept: "application/json", "user-agent": BROWSER_UA },
        }),
        3_500,
        "invidious timeout",
      );
      if (!res.ok) return null;
      const data = asRecord(await res.json());
      if (!data) return null;

      if (kind === "mp3") {
        const adaptive = Array.isArray(data.adaptiveFormats) ? data.adaptiveFormats : [];
        const audios = adaptive
          .map((item) => asRecord(item))
          .filter((r): r is Record<string, unknown> => Boolean(r && String(r.type ?? "").startsWith("audio/")));
        const audio = audios.find((a) => String(a.type ?? "").includes("mp4")) ?? audios[0];
        const url = asHttpUrl(audio?.url);
        if (url && (await probeStreamReadable(url))) {
          const mime = String(audio?.type ?? "audio/mp4");
          return {
            url,
            mime,
            ext: mime.includes("webm") ? "webm" : "m4a",
            qualityLabel: "audio",
            kind: "audio",
            sizeBytes: Number(audio?.clen) || null,
          };
        }
        return null;
      }

      const formats = Array.isArray(data.formatStreams) ? data.formatStreams : [];
      const muxed = formats
        .map((item) => asRecord(item))
        .filter((r): r is Record<string, unknown> => Boolean(r && asHttpUrl(r.url)));
      const preferred =
        kind === "720"
          ? muxed.find((f) => String(f.qualityLabel ?? "").includes("720")) ?? muxed[0]
          : muxed.find((f) => String(f.qualityLabel ?? "").includes("360")) ?? muxed[0];
      const url = asHttpUrl(preferred?.url);
      if (url && (await probeStreamReadable(url))) {
        return {
          url,
          mime: String(preferred?.type ?? "video/mp4"),
          ext: "mp4",
          qualityLabel: String(preferred?.qualityLabel ?? "360p"),
          kind: "muxed",
          sizeBytes: null,
        };
      }
      return null;
    }),
  );

  for (const r of results) {
    if (r.status === "fulfilled" && r.value) return r.value;
  }
  return null;
}

async function resolveFromPiped(videoId: string, kind: RemoteKind): Promise<PublicStreamPick | null> {
  const results = await Promise.allSettled(
    PIPED_FALLBACK_APIS.map(async (base): Promise<PublicStreamPick | null> => {
      const res = await withTimeout(
        fetch(`${base}/streams/${videoId}`, {
          headers: { accept: "application/json", "user-agent": BROWSER_UA },
        }),
        3_500,
        "piped timeout",
      );
      if (!res.ok) return null;
      const data = asRecord(await res.json());
      if (!data) return null;

      if (kind === "mp3") {
        const audios = (Array.isArray(data.audioStreams) ? data.audioStreams : [])
          .map((item) => asRecord(item))
          .filter((r): r is Record<string, unknown> => Boolean(r && asHttpUrl(r.url)));
        const audio = audios.find((a) => String(a.mimeType ?? "").includes("mp4")) ?? audios[0];
        const url = asHttpUrl(audio?.url);
        if (url && (await probeStreamReadable(url))) {
          const mime = String(audio?.mimeType ?? "audio/mp4");
          return {
            url,
            mime,
            ext: mime.includes("webm") ? "webm" : "m4a",
            qualityLabel: String(audio?.quality ?? "audio"),
            kind: "audio",
            sizeBytes: Number(audio?.contentLength) > 0 ? Number(audio?.contentLength) : null,
          };
        }
        return null;
      }

      const videos = (Array.isArray(data.videoStreams) ? data.videoStreams : [])
        .map((item) => asRecord(item))
        .filter((r): r is Record<string, unknown> => Boolean(r && !r.videoOnly && asHttpUrl(r.url)));
      const preferred =
        kind === "720"
          ? videos.find((v) => String(v.quality ?? "").includes("720")) ?? videos[0]
          : videos.find((v) => String(v.quality ?? "").includes("360")) ?? videos[0];
      const url = asHttpUrl(preferred?.url);
      if (url && (await probeStreamReadable(url))) {
        return {
          url,
          mime: String(preferred?.mimeType ?? "video/mp4"),
          ext: "mp4",
          qualityLabel: String(preferred?.quality ?? "360p"),
          kind: "muxed",
          sizeBytes: Number(preferred?.contentLength) > 0 ? Number(preferred?.contentLength) : null,
        };
      }
      return null;
    }),
  );

  for (const r of results) {
    if (r.status === "fulfilled" && r.value) return r.value;
  }
  return null;
}

export async function probePublicRemotePresets(
  videoId: string,
): Promise<{ presets: VideoPreset[]; resolvedUrls: Map<string, string> } | null> {
  const pick =
    (await resolveFromInvidious(videoId, "720")) ??
    (await resolveFromPiped(videoId, "720"));
  if (!pick) return null;

  const presets: VideoPreset[] = [
    {
      id: "remote-muxed",
      itag: pick.qualityLabel.includes("720") ? 22 : 18,
      label: `${pick.qualityLabel} со звуком`,
      kind: "muxed",
      ext: pick.ext,
      mime: pick.mime,
      hasAudio: true,
      hasVideo: true,
      qualityLabel: pick.qualityLabel,
      sizeBytes: pick.sizeBytes,
      note: "готовый файл, видео и звук",
    },
  ];
  const resolvedUrls = new Map<string, string>([["remote-muxed", pick.url]]);

  const audioPick =
    (await resolveFromInvidious(videoId, "mp3")) ??
    (await resolveFromPiped(videoId, "mp3"));
  if (audioPick) {
    presets.push({
      id: "remote-audio",
      itag: 140,
      label: "Только звук",
      kind: "audio",
      ext: audioPick.ext,
      mime: audioPick.mime,
      hasAudio: true,
      hasVideo: false,
      qualityLabel: audioPick.qualityLabel,
      sizeBytes: audioPick.sizeBytes,
      note: audioPick.ext === "m4a" ? "AAC / M4A" : "Opus / WebM",
    });
    resolvedUrls.set("remote-audio", audioPick.url);
  }

  return { presets, resolvedUrls };
}

export async function resolveRemoteUrl(
  videoId: string,
  kind: RemoteKind,
): Promise<string | null> {
  const key = cacheKey(videoId, kind);
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.url;

  const cobaltUrl = await resolveViaCobalt(videoId, kind);
  if (cobaltUrl) {
    cache.set(key, { expires: Date.now() + CACHE_TTL_MS, url: cobaltUrl });
    return cobaltUrl;
  }

  const vdaUrl = await resolveViaVideoDownloadApi(videoId, kind);
  if (vdaUrl) {
    cache.set(key, { expires: Date.now() + CACHE_TTL_MS, url: vdaUrl });
    return vdaUrl;
  }

  const pub =
    (await resolveFromInvidious(videoId, kind)) ??
    (await resolveFromPiped(videoId, kind));
  if (pub?.url) {
    cache.set(key, { expires: Date.now() + CACHE_TTL_MS, url: pub.url });
    return pub.url;
  }

  return null;
}

export async function openRemoteYouTube(
  videoId: string,
  kind: RemoteKind,
  range?: string | null,
): Promise<Response | null> {
  const fileUrl = await resolveRemoteUrl(videoId, kind);
  if (!fileUrl) return null;
  try {
    const headers: Record<string, string> = {
      accept: "*/*",
      "user-agent": BROWSER_UA,
    };
    if (range) headers.range = range;
    const res = await withTimeout(
      fetch(fileUrl, {
        headers,
        redirect: "follow",
      }),
      25_000,
      "remote file timeout",
    );
    if (!(res.ok || res.status === 206) || !res.body) return null;
    const type = (res.headers.get("content-type") ?? "").toLowerCase();
    if (type.includes("text/html") || type.includes("text/plain") || type.includes("application/json")) {
      return null;
    }
    return res;
  } catch {
    return null;
  }
}

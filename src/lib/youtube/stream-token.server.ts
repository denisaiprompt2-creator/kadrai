import { createHmac, timingSafeEqual } from "node:crypto";

export type StreamTokenPayload = {
  v: 1;
  id: string;
  presetId: string;
  url: string;
  mime: string;
  ext: string;
  title: string;
  exp: number;
};

const DEFAULT_TTL_MS = 20 * 60 * 1000;

function getSecret(): string {
  if (typeof process === "undefined") return "kadr-stream-fallback-key";
  return (
    process.env.STREAM_TOKEN_SECRET?.trim() ||
    process.env.BETTER_AUTH_SECRET?.trim() ||
    process.env.AUTH_SECRET?.trim() ||
    process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim() ||
    "kadr-stream-fallback-key"
  );
}

function signDigest(body: string): string {
  return createHmac("sha256", getSecret()).update(body).digest("base64url");
}

export function signStreamToken(
  input: Omit<StreamTokenPayload, "v" | "exp">,
  ttlMs = DEFAULT_TTL_MS,
): string {
  const payload: StreamTokenPayload = {
    v: 1,
    ...input,
    exp: Date.now() + ttlMs,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signDigest(body);
  return `${body}.${sig}`;
}

export function verifyStreamToken(
  token: string | null | undefined,
  expectedId?: string,
  expectedPresetId?: string,
): StreamTokenPayload | null {
  if (!token || typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!body || !sig) return null;

  const expectedSig = signDigest(body);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as Partial<StreamTokenPayload>;
    if (parsed.v !== 1) return null;
    if (typeof parsed.exp !== "number" || parsed.exp < Date.now()) return null;
    if (typeof parsed.id !== "string" || !parsed.id) return null;
    if (typeof parsed.presetId !== "string" || !parsed.presetId) return null;
    if (typeof parsed.url !== "string" || !parsed.url) return null;
    if (typeof parsed.mime !== "string" || !parsed.mime) return null;
    if (typeof parsed.ext !== "string" || !parsed.ext) return null;
    if (typeof parsed.title !== "string") return null;
    if (expectedId && parsed.id !== expectedId) return null;
    if (expectedPresetId && parsed.presetId !== expectedPresetId) return null;
    const isHttp = parsed.url.startsWith("https://") || parsed.url.startsWith("http://");
    const isRemote = parsed.url.startsWith("remote:");
    if (!isHttp && !isRemote) return null;
    return parsed as StreamTokenPayload;
  } catch {
    return null;
  }
}

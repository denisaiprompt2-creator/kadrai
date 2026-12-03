const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CLEAN_HEADERS: Record<string, string> = {
  accept: "*/*",
  "accept-language": "en-US,en;q=0.9",
  "user-agent": CHROME_UA,
};

const YOUTUBE_ORIGIN_HEADERS: Record<string, string> = {
  ...CLEAN_HEADERS,
  origin: "https://www.youtube.com",
  referer: "https://www.youtube.com/",
};

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function looksLikeMedia(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const a = bytes[0];
  const b = bytes[1];
  const c = bytes[2];
  const d = bytes[3];
  if (a === 0x1a && b === 0x45 && c === 0xdf && d === 0xa3) return true;
  if (a === 0xff && b === 0xd8) return true;
  if (a === 0x89 && b === 0x50 && c === 0x4e && d === 0x47) return true;
  if (a === 0x47 && b === 0x49 && c === 0x46) return true;
  if (a === 0x49 && b === 0x44 && c === 0x33) return true;
  if (a === 0xff && (b & 0xe0) === 0xe0) return true;
  const tag = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  return tag === "ftyp";
}

export function viaStreamProxy(rawUrl: string, proxyOrigin: string): string {
  const source = new URL(rawUrl);
  const proxied = new URL(proxyOrigin);
  proxied.pathname = source.pathname || "/videoplayback";
  proxied.search = source.search;
  proxied.searchParams.set("host", source.hostname);
  return proxied.href;
}

function usableBody(res: Response): boolean {
  if (!(res.ok || res.status === 206) || !res.body) return false;
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("text/html") || type.includes("text/plain") || type.includes("application/json")) {
    return false;
  }
  return true;
}

async function fetchWithHeaderTimeout(
  url: string,
  headers: Record<string, string>,
  ms: number,
): Promise<Response> {
  const ac = new AbortController();
  let settled = false;
  const timer = setTimeout(() => {
    if (!settled) ac.abort();
  }, ms);
  try {
    const res = await fetch(url, {
      headers,
      redirect: "follow",
      signal: ac.signal,
    });
    settled = true;
    return res;
  } finally {
    settled = true;
    clearTimeout(timer);
  }
}

export async function probeStreamReadable(rawUrl: string): Promise<boolean> {
  if (!rawUrl.startsWith("http")) return false;
  for (const baseHeaders of [CLEAN_HEADERS, YOUTUBE_ORIGIN_HEADERS]) {
    try {
      const res = await withTimeout(
        fetch(rawUrl, {
          headers: { ...baseHeaders, range: "bytes=0-63" },
          redirect: "follow",
          signal: AbortSignal.timeout(5_000),
        }),
        5_000,
        "probe timeout",
      );
      if (!usableBody(res)) continue;
      await res.body?.cancel().catch(() => undefined);
      return true;
    } catch {
      /* try next header variant */
    }
  }
  return false;
}

export async function pickProxiedUrl(rawUrl: string): Promise<string | null> {
  const customProxy =
    typeof process !== "undefined" ? process.env.STREAM_PROXY_URL?.trim() : undefined;
  if (!customProxy || !rawUrl.startsWith("http")) return null;
  const url = viaStreamProxy(rawUrl, customProxy);
  return (await probeStreamReadable(url)) ? url : null;
}

async function fetchDirectStream(rawUrl: string, range?: string | null): Promise<Response | null> {
  const candidates: Record<string, string>[] = [
    range ? { ...CLEAN_HEADERS, range } : CLEAN_HEADERS,
    range ? { ...YOUTUBE_ORIGIN_HEADERS, range } : YOUTUBE_ORIGIN_HEADERS,
  ];
  for (const headers of candidates) {
    try {
      const res = await fetchWithHeaderTimeout(rawUrl, headers, 10_000);
      if (usableBody(res)) return res;
      await res.body?.cancel().catch(() => undefined);
    } catch {
      /* try next header set */
    }
  }
  return null;
}

export async function fetchProxiedStream(
  rawUrl: string,
  range?: string | null,
): Promise<Response | null> {
  if (!rawUrl.startsWith("http")) return null;

  const customProxy =
    typeof process !== "undefined" ? process.env.STREAM_PROXY_URL?.trim() : undefined;
  if (customProxy) {
    try {
      const url = viaStreamProxy(rawUrl, customProxy);
      const headers = range ? { ...YOUTUBE_ORIGIN_HEADERS, range } : YOUTUBE_ORIGIN_HEADERS;
      const res = await fetchWithHeaderTimeout(url, headers, 8_000);
      if (usableBody(res)) return res;
      await res.body?.cancel().catch(() => undefined);
    } catch {
      /* fall back to direct stream */
    }
  }

  return fetchDirectStream(rawUrl, range);
}

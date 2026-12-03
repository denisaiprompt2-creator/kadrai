export function formatDuration(sec: number | null): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return "—";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }
  return `${m}:${String(r).padStart(2, "0")}`;
}

export function formatViews(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) {
    const v = n / 1000;
    const digits = v < 10 ? 1 : 0;
    return `${v.toFixed(digits).replace(".", ",")} тыс.`;
  }
  if (n < 1_000_000_000) {
    const v = n / 1_000_000;
    const digits = v < 10 ? 1 : 0;
    return `${v.toFixed(digits).replace(".", ",")} млн`;
  }
  const v = n / 1_000_000_000;
  return `${v.toFixed(1).replace(".", ",")} млрд`;
}

export function formatBytes(n: number | null): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return "размер уточним";
  const units = ["Б", "КБ", "МБ", "ГБ"] as const;
  let value = n;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  const digits = value >= 10 || i === 0 ? 0 : 1;
  return `${value.toFixed(digits).replace(".", ",")} ${units[i]}`;
}

export function safeFilename(title: string): string {
  const cleaned = title
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "kadr";
}

const STANDARD_ASPECT_RATIOS: ReadonlyArray<{ label: string; value: number }> = [
  { label: "16:9", value: 16 / 9 },
  { label: "9:16", value: 9 / 16 },
  { label: "4:3", value: 4 / 3 },
  { label: "3:4", value: 3 / 4 },
  { label: "1:1", value: 1 },
  { label: "4:5", value: 4 / 5 },
  { label: "5:4", value: 5 / 4 },
  { label: "3:2", value: 3 / 2 },
  { label: "2:3", value: 2 / 3 },
  { label: "16:10", value: 16 / 10 },
  { label: "10:16", value: 10 / 16 },
  { label: "21:9", value: 21 / 9 },
  { label: "9:21", value: 9 / 21 },
  { label: "2:1", value: 2 },
  { label: "1:2", value: 0.5 },
];

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function formatAspectRatio(
  width?: number | null,
  height?: number | null,
): string | null {
  if (
    width == null ||
    height == null ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }

  const ratio = width / height;
  let bestMatch: { label: string; diff: number } | null = null;
  for (const std of STANDARD_ASPECT_RATIOS) {
    const diff = Math.abs(ratio - std.value) / std.value;
    if (diff <= 0.03 && (!bestMatch || diff < bestMatch.diff)) {
      bestMatch = { label: std.label, diff };
    }
  }
  if (bestMatch) return bestMatch.label;

  const w = Math.round(width);
  const h = Math.round(height);
  const divisor = gcd(w, h);
  const rw = w / divisor;
  const rh = h / divisor;
  if (rw <= 25 && rh <= 25) {
    return `${rw}:${rh}`;
  }

  if (ratio >= 1) {
    return `${Number(ratio.toFixed(1))}:1`;
  }
  return `1:${Number((1 / ratio).toFixed(1))}`;
}


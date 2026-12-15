export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

/** Runtime API base: explicit build env wins; localhost auto-targets the local FastAPI backend. */
export function getApiBaseUrl(): string {
  const configured = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") return "http://127.0.0.1:8000";
  }
  return "";
}

export function hasBackendBase(): boolean {
  return Boolean(getApiBaseUrl());
}

/** Prefix a public asset path with the Next basePath (e.g. /cuedose on GitHub Pages). */
export function assetUrl(path: string): string {
  if (!path) return "";
  if (/^(https?:|data:|blob:)/i.test(path)) return path;
  const normalized = path.startsWith("/") ? path : `/${path}`;
  // Idempotent: already-prefixed URLs (e.g. a resolved reference URL passed into
  // StripRing on the verify screen) must not receive the basePath twice.
  if (BASE_PATH && (normalized === BASE_PATH || normalized.startsWith(`${BASE_PATH}/`))) {
    return normalized;
  }
  return `${BASE_PATH}${normalized}`;
}

/** Resolve strip/audio media URLs coming from the API or the local fallback plan. */
export function resolveMediaUrl(url: string | null | undefined): string {
  if (!url) return "";
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  if (url.startsWith("/static/")) {
    const base = getApiBaseUrl();
    return base ? `${base}${url}` : assetUrl(url);
  }
  return assetUrl(url);
}

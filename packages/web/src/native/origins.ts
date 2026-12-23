/** Live site the native shells call. The browser app stays same-origin. */
export const PRODUCTION_ORIGIN = "https://uhohdominoes.com";

/** Custom URL scheme used until Universal Links / App Links are verified. */
export const APP_URL_SCHEME = "uhohdominoes";

export const NATIVE_SHELL_ORIGINS = [
  "capacitor://localhost",
  "ionic://localhost",
  "https://localhost",
  "http://localhost",
] as const;

export function nativeShellOrigin(origin: string | null | undefined): boolean {
  if (!origin) return false;
  return (NATIVE_SHELL_ORIGINS as readonly string[]).includes(origin);
}

/** Paths the native shell must fetch from the live server, not from the bundled files. */
export function remoteServerPath(pathname: string): boolean {
  const path = pathname.split("?")[0] ?? pathname;
  return (
    path === "/api" ||
    path.startsWith("/api/") ||
    path === "/config.js" ||
    path === "/health" ||
    path === "/ws" ||
    path.startsWith("/ws/")
  );
}

export function resolveNativeUrl(input: string, apiOrigin: string = PRODUCTION_ORIGIN): string {
  if (/^https?:\/\//i.test(input) || input.startsWith("wss://") || input.startsWith("ws://")) return input;
  if (!input.startsWith("/")) return input;
  if (!remoteServerPath(input)) return input;
  return `${apiOrigin.replace(/\/+$/, "")}${input}`;
}

export function nativeSocketUrl(apiOrigin: string = PRODUCTION_ORIGIN): string {
  const url = new URL(apiOrigin);
  const proto = url.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${url.host}/ws`;
}

const ROOM_PATH = /^\/r\/([A-Za-z0-9]{4,8})\/?$/;
const ROOM_CODE = /^[A-Za-z0-9]{4,8}$/;

/** Friend invite links: https://uhohdominoes.com/r/CODE, ?room=, or uhohdominoes://r/CODE. */
/** Email magic links opened from the native shell: uhohdominoes://signin?email-token=… */
export function emailTokenFromDeepLink(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    const token = url.searchParams.get("email-token");
    if (token && token.length >= 20) return token;
  } catch {
    const match = /[?&]email-token=([^&]+)/.exec(text);
    if (match?.[1]) {
      try {
        const token = decodeURIComponent(match[1]);
        if (token.length >= 20) return token;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function roomFromDeepLink(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    const pathRoom = ROOM_PATH.exec(url.pathname);
    if (pathRoom?.[1]) return pathRoom[1].toUpperCase();
    if (url.protocol === `${APP_URL_SCHEME}:`) {
      const hostRoom = ROOM_PATH.exec(`/${url.hostname}${url.pathname}`.replace(/\/{2,}/g, "/"));
      if (hostRoom?.[1]) return hostRoom[1].toUpperCase();
      const schemeRoom = ROOM_PATH.exec(url.pathname) ?? ROOM_PATH.exec(`/${url.hostname}`);
      if (schemeRoom?.[1]) return schemeRoom[1].toUpperCase();
      if (url.hostname === "r" && ROOM_CODE.test(url.pathname.replace(/^\//, ""))) {
        return url.pathname.replace(/^\//, "").toUpperCase();
      }
    }
    const query = url.searchParams.get("room");
    if (query && ROOM_CODE.test(query)) return query.toUpperCase();
  } catch {
    const bare = ROOM_PATH.exec(text);
    if (bare?.[1]) return bare[1].toUpperCase();
  }
  return null;
}

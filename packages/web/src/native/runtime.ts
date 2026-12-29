import { Capacitor } from "@capacitor/core";
import { PRODUCTION_ORIGIN, nativeSocketUrl, resolveNativeUrl } from "./origins";

const OPEN_ROOM = "uhoh-open-room";
const EMAIL_TOKEN = "uhoh-email-token";

export function isNativeShell(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function apiOrigin(): string {
  return PRODUCTION_ORIGIN;
}

export function gameSocketUrl(): string {
  if (isNativeShell()) return nativeSocketUrl(apiOrigin());
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/ws`;
}

export function publicPageOrigin(): string {
  if (isNativeShell()) return apiOrigin();
  return location.origin;
}

/**
 * Bundled files stay on the device. API, config, and health go to the live
 * server, with cookies included. The browser app never installs this patch.
 */
export function installNativeNetwork(): void {
  if (!isNativeShell() || typeof window === "undefined") return;
  const original = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const nextInit = withNativeCredentials(init);
    if (typeof input === "string") return original(resolveNativeUrl(input, apiOrigin()), nextInit);
    if (input instanceof URL) return original(resolveNativeUrl(input.toString(), apiOrigin()), nextInit);
    if (input instanceof Request) {
      const rewritten = resolveNativeUrl(input.url, apiOrigin());
      if (rewritten === input.url) return original(input, nextInit);
      return original(new Request(rewritten, input), nextInit);
    }
    return original(input, nextInit);
  };
}

function withNativeCredentials(init: RequestInit | undefined): RequestInit {
  const credentials = init?.credentials;
  if (credentials && credentials !== "same-origin") return init ?? {};
  return { ...init, credentials: "include" };
}

export async function loadNativeConfig(): Promise<void> {
  if (!isNativeShell()) return;
  try {
    const response = await fetch("/config.js", { cache: "no-store" });
    if (!response.ok) return;
    const source = await response.text();
    const match = /window\.__UHOH__=(\{.*\});?\s*$/s.exec(source.trim());
    if (!match?.[1]) return;
    window.__UHOH__ = JSON.parse(match[1]) as Window["__UHOH__"];
  } catch {
    window.__UHOH__ = {
      ...(window.__UHOH__ ?? {}),
      publicUrl: window.__UHOH__?.publicUrl || PRODUCTION_ORIGIN,
    };
  }
}

export async function isolateNativeServiceWorker(): Promise<void> {
  if (!isNativeShell() || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((registration) => registration.unregister()));
  } catch {
    // A WebView without a worker is already isolated.
  }
}

export function announceOpenRoom(code: string): void {
  const path = `/r/${code}`;
  if (location.pathname !== path) history.replaceState(null, "", path);
  window.dispatchEvent(new CustomEvent(OPEN_ROOM, { detail: code }));
}

export function onOpenRoom(handler: (code: string) => void): () => void {
  const listener = (event: Event) => {
    const code = (event as CustomEvent<string>).detail;
    if (typeof code === "string" && code) handler(code);
  };
  window.addEventListener(OPEN_ROOM, listener);
  return () => window.removeEventListener(OPEN_ROOM, listener);
}

export function announceEmailToken(token: string): void {
  const path = `/?email-token=${encodeURIComponent(token)}`;
  history.replaceState(null, "", path);
  window.dispatchEvent(new CustomEvent(EMAIL_TOKEN, { detail: token }));
}

export function onEmailToken(handler: (token: string) => void): () => void {
  const listener = (event: Event) => {
    const token = (event as CustomEvent<string>).detail;
    if (typeof token === "string" && token) handler(token);
  };
  window.addEventListener(EMAIL_TOKEN, listener);
  return () => window.removeEventListener(EMAIL_TOKEN, listener);
}

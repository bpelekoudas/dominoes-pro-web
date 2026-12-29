/** The address friends should open. Aliases redirect here. */
export const CANONICAL_ORIGIN = "https://uhohdominoes.com";
export const CANONICAL_HOST = "uhohdominoes.com";

/** Hosts that still reach the app, but are not the address we publish. */
const ALIAS_HOSTS = new Set(["www.uhohdominoes.com", "uhoh-dominoes.onrender.com"]);

/** Origins allowed to call the API and open the socket, besides the request's own host. */
export const PUBLISHED_ORIGINS = [
  CANONICAL_ORIGIN,
  "https://www.uhohdominoes.com",
  "https://uhoh-dominoes.onrender.com",
] as const;

export function hostnameOf(host: string | undefined): string {
  const first = (host ?? "").split(",")[0]?.trim() ?? "";
  return first.replace(/:\d+$/, "").toLowerCase();
}

/**
 * Base URL copied into a room link or a magic link.
 * PUBLIC_URL wins when it is set (a tunnel, for example).
 * The public domain and its aliases publish the canonical address.
 * Any other host, such as localhost, publishes the host the request arrived on.
 */
export function publicBase(input: {
  publicUrl?: string | undefined;
  proto?: string | undefined;
  host?: string | undefined;
}): string {
  const configured = (input.publicUrl ?? "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  const host = (input.host ?? "").split(",")[0]?.trim() ?? "";
  if (!host) return "";
  const name = hostnameOf(host);
  if (name === CANONICAL_HOST || ALIAS_HOSTS.has(name)) return CANONICAL_ORIGIN;
  const proto = input.proto === "https" ? "https" : "http";
  return `${proto}://${host}`;
}

/**
 * Paths the soak and Render's health check call on the Render hostname.
 * Everything else on an alias host redirects to the canonical address.
 */
export function staysOnAlias(url: string): boolean {
  const path = (url.split("?")[0] ?? "/").replace(/\/+$/, "") || "/";
  return path === "/health" || path === "/ws" || path.startsWith("/ws/") || path === "/api" || path.startsWith("/api/");
}

/** 301 target for an alias host, or null when the request should be served. */
export function aliasRedirect(host: string | undefined, url: string): string | null {
  if (!ALIAS_HOSTS.has(hostnameOf(host))) return null;
  if (staysOnAlias(url)) return null;
  const path = url.startsWith("/") ? url : `/${url}`;
  return `${CANONICAL_ORIGIN}${path}`;
}

/** Page address for the canonical link and the Open Graph URL. Room paths stay on the room. */
export function canonicalPage(urlPath: string): string {
  const pathOnly = (urlPath.split("?")[0] ?? "/").replace(/\/{2,}/g, "/");
  const bare = pathOnly.replace(/\/+$/, "") || "/";
  if (bare === "/terms" || bare === "/privacy") return `${CANONICAL_ORIGIN}${bare}`;
  const room = /^\/r\/([A-Za-z0-9]{4,8})\/?$/.exec(pathOnly);
  if (room?.[1]) return `${CANONICAL_ORIGIN}/r/${room[1].toUpperCase()}`;
  return `${CANONICAL_ORIGIN}/`;
}

export function withCanonical(html: string, page: string): string {
  return html
    .replace('rel="canonical" href="https://uhohdominoes.com/"', `rel="canonical" href="${page}"`)
    .replace('property="og:url" content="https://uhohdominoes.com/"', `property="og:url" content="${page}"`);
}

/** Main-site share card. Invite pages swap these strings for the invite card. */
export const MAIN_PREVIEW = {
  title: "Uh-Oh Dominoes | Dominoes with Attitude",
  description:
    "Slam tiles, talk trash, and trigger UH-OH. Free to play in your browser with friends or against the computer.",
  alt: "Uh-Oh Dominoes logo beside a red in-game domino table. Dominoes with attitude. Free to play in your browser.",
  image: `${CANONICAL_ORIGIN}/og/uhoh-og-main-1200x630.png`,
} as const;

/** Friend-invite share card. Titles and descriptions never include the room code. */
export const INVITE_PREVIEW = {
  title: "You’ve been invited. Pull up a chair. | Uh-Oh Dominoes",
  description: "A seat is saved for you at the Uh-Oh Dominoes table. Join your friends and play free in your browser.",
  alt: "You’ve been invited. Pull up a chair. Uh-Oh Dominoes characters above a real game board. Free to play in your browser.",
  image: `${CANONICAL_ORIGIN}/og/uhoh-og-invite-1200x630.png`,
} as const;

const ROOM_CODE = /^[A-Za-z0-9]{4,8}$/;

/**
 * Invite links crawlers should unfurl with the invite card.
 * `/r/CODE` and the legacy `/?room=CODE` form both count. The code itself is never copied into meta text.
 */
export function isInvitePreview(requestUrl: string): boolean {
  const cut = requestUrl.indexOf("?");
  const pathOnly = ((cut >= 0 ? requestUrl.slice(0, cut) : requestUrl) || "/").replace(/\/{2,}/g, "/");
  if (/^\/r\/[A-Za-z0-9]{4,8}\/?$/.test(pathOnly)) return true;
  if (cut < 0) return false;
  const bare = pathOnly.replace(/\/+$/, "") || "/";
  if (bare !== "/" && bare !== "/index.html") return false;
  const room = new URLSearchParams(requestUrl.slice(cut + 1)).get("room");
  return Boolean(room && ROOM_CODE.test(room));
}

function withPreviewCard(
  html: string,
  from: typeof MAIN_PREVIEW,
  to: typeof MAIN_PREVIEW | typeof INVITE_PREVIEW,
): string {
  return html
    .replace(`<meta name="description" content="${from.description}" />`, `<meta name="description" content="${to.description}" />`)
    .replace(`<meta property="og:title" content="${from.title}" />`, `<meta property="og:title" content="${to.title}" />`)
    .replace(
      `<meta property="og:description" content="${from.description}" />`,
      `<meta property="og:description" content="${to.description}" />`,
    )
    .replace(`<meta property="og:image" content="${from.image}" />`, `<meta property="og:image" content="${to.image}" />`)
    .replace(`<meta property="og:image:alt" content="${from.alt}" />`, `<meta property="og:image:alt" content="${to.alt}" />`)
    .replace(`<meta name="twitter:title" content="${from.title}" />`, `<meta name="twitter:title" content="${to.title}" />`)
    .replace(
      `<meta name="twitter:description" content="${from.description}" />`,
      `<meta name="twitter:description" content="${to.description}" />`,
    )
    .replace(`<meta name="twitter:image" content="${from.image}" />`, `<meta name="twitter:image" content="${to.image}" />`)
    .replace(`<meta name="twitter:image:alt" content="${from.alt}" />`, `<meta name="twitter:image:alt" content="${to.alt}" />`)
    .replace(`<title>${from.title}</title>`, `<title>${to.title}</title>`);
}

/** Swap the default main card for the invite card when the request is a table invite. */
export function withSocialPreview(html: string, requestUrl: string): string {
  if (!isInvitePreview(requestUrl)) return html;
  return withPreviewCard(html, MAIN_PREVIEW, INVITE_PREVIEW);
}

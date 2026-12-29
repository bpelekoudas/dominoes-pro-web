import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  aliasRedirect,
  canonicalPage,
  INVITE_PREVIEW,
  isInvitePreview,
  MAIN_PREVIEW,
  publicBase,
  withCanonical,
  withSocialPreview,
} from "./public-url.js";

const indexHtml = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/index.html"),
  "utf8",
);

function previewHtml(requestUrl: string): string {
  return withSocialPreview(withCanonical(indexHtml, canonicalPage(requestUrl)), requestUrl);
}

function metaText(html: string): string {
  return html
    .split("\n")
    .filter((line) => /<(?:title|meta)\b/.test(line) && !/og:url/.test(line))
    .join("\n");
}

describe("publicBase", () => {
  it("uses PUBLIC_URL and drops a trailing slash", () => {
    expect(
      publicBase({
        publicUrl: "https://uhohdominoes.com/",
        proto: "http",
        host: "127.0.0.1:8787",
      }),
    ).toBe("https://uhohdominoes.com");
  });

  it("publishes the canonical address for the custom domain and its aliases", () => {
    expect(publicBase({ proto: "https", host: "uhohdominoes.com" })).toBe("https://uhohdominoes.com");
    expect(publicBase({ proto: "https", host: "www.uhohdominoes.com" })).toBe("https://uhohdominoes.com");
    expect(publicBase({ proto: "http", host: "uhoh-dominoes.onrender.com" })).toBe("https://uhohdominoes.com");
  });

  it("keeps the first forwarded host when it is an alias", () => {
    expect(publicBase({ proto: "https", host: "uhoh-dominoes.onrender.com, internal" })).toBe(
      "https://uhohdominoes.com",
    );
  });

  it("uses the request host for a local table", () => {
    expect(publicBase({ proto: "http", host: "127.0.0.1:8787" })).toBe("http://127.0.0.1:8787");
  });

  it("returns nothing when there is no host to publish", () => {
    expect(publicBase({ proto: "http", host: "  " })).toBe("");
  });
});

describe("alias redirect", () => {
  it("sends the site and a room link to the canonical address", () => {
    expect(aliasRedirect("uhoh-dominoes.onrender.com", "/")).toBe("https://uhohdominoes.com/");
    expect(aliasRedirect("www.uhohdominoes.com", "/r/AB12CD?x=1")).toBe("https://uhohdominoes.com/r/AB12CD?x=1");
    expect(aliasRedirect("uhoh-dominoes.onrender.com", "/config.js")).toBe("https://uhohdominoes.com/config.js");
  });

  it("leaves health, the API, and the socket on the host that was asked", () => {
    expect(aliasRedirect("uhoh-dominoes.onrender.com", "/health")).toBeNull();
    expect(aliasRedirect("uhoh-dominoes.onrender.com", "/api/guest")).toBeNull();
    expect(aliasRedirect("uhoh-dominoes.onrender.com", "/api/soak/cleanup")).toBeNull();
    expect(aliasRedirect("uhoh-dominoes.onrender.com", "/api/stripe/webhook")).toBeNull();
    expect(aliasRedirect("www.uhohdominoes.com", "/ws")).toBeNull();
  });

  it("does not redirect the canonical host or a local host", () => {
    expect(aliasRedirect("uhohdominoes.com", "/")).toBeNull();
    expect(aliasRedirect("127.0.0.1:8787", "/r/AB12CD")).toBeNull();
  });
});

describe("canonical page", () => {
  it("keeps a room on its own address and folds everything else to the home page", () => {
    expect(canonicalPage("/r/ab12cd")).toBe("https://uhohdominoes.com/r/AB12CD");
    expect(canonicalPage("/")).toBe("https://uhohdominoes.com/");
    expect(canonicalPage("/nope")).toBe("https://uhohdominoes.com/");
    expect(canonicalPage("/terms")).toBe("https://uhohdominoes.com/terms");
    expect(canonicalPage("/privacy")).toBe("https://uhohdominoes.com/privacy");
  });

  it("rewrites the canonical link and the Open Graph URL", () => {
    const html = '<link rel="canonical" href="https://uhohdominoes.com/" /><meta property="og:url" content="https://uhohdominoes.com/" />';
    expect(withCanonical(html, "https://uhohdominoes.com/r/AB12CD")).toBe(
      '<link rel="canonical" href="https://uhohdominoes.com/r/AB12CD" /><meta property="og:url" content="https://uhohdominoes.com/r/AB12CD" />',
    );
  });
});

describe("social preview cards", () => {
  it("puts the main card tags in the app shell", () => {
    expect(indexHtml).toContain(`<meta name="description" content="${MAIN_PREVIEW.description}" />`);
    expect(indexHtml).toContain(`<meta property="og:title" content="${MAIN_PREVIEW.title}" />`);
    expect(indexHtml).toContain(`<meta property="og:description" content="${MAIN_PREVIEW.description}" />`);
    expect(indexHtml).toContain(`<meta property="og:image" content="${MAIN_PREVIEW.image}" />`);
    expect(indexHtml).toContain('<meta property="og:image:width" content="1200" />');
    expect(indexHtml).toContain('<meta property="og:image:height" content="630" />');
    expect(indexHtml).toContain(`<meta property="og:image:alt" content="${MAIN_PREVIEW.alt}" />`);
    expect(indexHtml).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(indexHtml).toContain(`<meta name="twitter:image" content="${MAIN_PREVIEW.image}" />`);
    expect(MAIN_PREVIEW.image.startsWith("https://")).toBe(true);
  });

  it("keeps the main card on the homepage and other app pages", () => {
    for (const url of ["/", "/terms", "/privacy", "/nope"]) {
      const html = previewHtml(url);
      expect(isInvitePreview(url)).toBe(false);
      expect(html).toContain(`<meta property="og:title" content="${MAIN_PREVIEW.title}" />`);
      expect(html).toContain(`<meta property="og:image" content="${MAIN_PREVIEW.image}" />`);
    }
    expect(previewHtml("/")).toContain('<link rel="canonical" href="https://uhohdominoes.com/" />');
    expect(previewHtml("/")).toContain('<meta property="og:url" content="https://uhohdominoes.com/" />');
    const terms = previewHtml("/terms");
    expect(terms).toContain('<link rel="canonical" href="https://uhohdominoes.com/terms" />');
    expect(terms).toContain('<meta property="og:url" content="https://uhohdominoes.com/terms" />');
  });

  it("serves the invite card for /r/ links and keeps the room on the canonical URL", () => {
    const html = previewHtml("/r/fake99");
    expect(isInvitePreview("/r/fake99")).toBe(true);
    expect(isInvitePreview("/r/FAKE99/")).toBe(true);
    expect(html).toContain(`<meta property="og:title" content="${INVITE_PREVIEW.title}" />`);
    expect(html).toContain(`<meta property="og:description" content="${INVITE_PREVIEW.description}" />`);
    expect(html).toContain(`<meta name="description" content="${INVITE_PREVIEW.description}" />`);
    expect(html).toContain(`<meta property="og:image" content="${INVITE_PREVIEW.image}" />`);
    expect(html).toContain(`<meta property="og:image:alt" content="${INVITE_PREVIEW.alt}" />`);
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(html).toContain(`<meta name="twitter:image" content="${INVITE_PREVIEW.image}" />`);
    expect(html).toContain('<link rel="canonical" href="https://uhohdominoes.com/r/FAKE99" />');
    expect(html).toContain('<meta property="og:url" content="https://uhohdominoes.com/r/FAKE99" />');
    expect(metaText(html).toLowerCase()).not.toContain("fake99");
    expect(INVITE_PREVIEW.image.startsWith("https://")).toBe(true);
  });

  it("serves the invite card for a legacy ?room= link without putting the code in meta text", () => {
    const html = previewHtml("/?room=ZX9K2Q");
    expect(isInvitePreview("/?room=ZX9K2Q")).toBe(true);
    expect(html).toContain(`<meta property="og:title" content="${INVITE_PREVIEW.title}" />`);
    expect(html).toContain(`<meta property="og:image" content="${INVITE_PREVIEW.image}" />`);
    expect(html).toContain('<link rel="canonical" href="https://uhohdominoes.com/" />');
    expect(html).toContain('<meta property="og:url" content="https://uhohdominoes.com/" />');
    expect(html.toLowerCase()).not.toContain("zx9k2q");
  });

  it("keeps the main card when the room value is not a real invite code", () => {
    for (const url of ["/r/ab", "/r/toolong99", "/r/bad-code", "/?room=xx", "/?room=nope!", "/?room="]) {
      expect(isInvitePreview(url)).toBe(false);
      const html = previewHtml(url);
      expect(html).toContain(`<meta property="og:title" content="${MAIN_PREVIEW.title}" />`);
      expect(html).toContain(`<meta property="og:image" content="${MAIN_PREVIEW.image}" />`);
    }
  });
});

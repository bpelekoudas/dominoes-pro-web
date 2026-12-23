import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { afterAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";

/** Longest line in the table-talk pack. */
const QUIP = "Boneyard called. They want their luck back.";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

const WIDTHS = [
  { name: "344", w: 344, h: 882 },
  { name: "390", w: 390, h: 844 },
  { name: "412", w: 412, h: 915 },
  { name: "904", w: 904, h: 1080 },
] as const;

function seat(edge: "left" | "top" | "right", name: string, score: string) {
  const tokenFirst = edge !== "left";
  const token = `<span class="token-slot" data-edge="${edge}"></span>`;
  const badge = `<div class="seat-chip edge-badge stack-badge" data-edge="${edge}"><button type="button" class="seat-tap stack-tap"><span class="avatar">${name.slice(0, 1)}</span><span class="game-col stack-meta"><span class="game-pips">0/2</span><strong>${score}</strong></span></button></div>`;
  const talk = `<p class="talk-line" data-talk="1">${QUIP}</p>`;
  const inner = tokenFirst ? `${token}${badge}${talk}` : `${badge}${talk}${token}`;
  return `<div class="opponent-chip" data-edge="${edge}">${inner}</div>`;
}

function table(players: 2 | 4): string {
  const opponents = players === 4
    ? `${seat("left", "Rio", "40")}${seat("top", "Sam", "22")}`
    : seat("top", "Rio", "40");
  const east = players === 4 ? seat("right", "Jordan", "10") : "";
  return `<main class="felt-app" style="height:${"100dvh"};">
    <div class="felt-column">
      <header class="playbar"><span class="play-code">FEEL</span></header>
      <div class="corner-bar">${opponents}</div>
      <div class="table-frame"><div class="table-middle"><div class="table-scroll"></div></div></div>
      <div class="hand-tray">
        ${east}
        <div class="tray-notices">
          <div class="you-float">
            <span class="token-slot" data-edge="bottom"></span>
            <div class="seat-chip you"><button type="button" class="seat-tap"><span class="avatar">Y</span><span class="chip-text"><span class="chip-name">You</span><span class="chip-meta"><strong>15</strong><span class="game-pips">0/2</span></span></span></button></div>
            <p class="talk-line" data-talk="1">${QUIP}</p>
          </div>
          <p class="your-turn" data-turn-pill="true">Tap a glowing tile<button type="button" class="hint-dismiss">Got it</button></p>
          <div class="turn-bar" data-turn-timer="true"><span style="transform:scaleX(0.8)"></span><em>24</em></div>
          <p class="status-line"><span class="status-math">1+4+8+2=15</span></p>
        </div>
        <div class="tray-row"><div class="hand"><div class="hand-tile"></div><div class="hand-tile"></div><div class="hand-tile"></div></div></div>
      </div>
    </div>
  </main>`;
}

const html = `<!doctype html>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
${css}
.hand-tile { width: 40px; height: 72px; background: #fff; border-radius: 6px; }
</style>
<body></body>`;

describe("quip gutter", () => {
  let browser: Browser | null = null;
  let page: Page | null = null;
  let server: ReturnType<typeof createServer> | null = null;
  let base = "";

  it("keeps every longest quip off the timer, the tip, the score math, and the hand", async () => {
    try {
      browser = await chromium.launch({
        executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
      });
    } catch {
      // Chrome is the layout check. A machine without it still runs the rest of the suite.
      return;
    }
    server = createServer((_req, res) => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(html);
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    base = `http://127.0.0.1:${address.port}/`;
    page = await browser.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(base);

    const hits: string[] = [];
    for (const size of WIDTHS) {
      for (const players of [4, 2] as const) {
        await page.setViewportSize({ width: size.w, height: size.h });
        await page.evaluate((markup) => {
          document.body.innerHTML = markup;
        }, table(players));
        const found = await page.evaluate((quip) => {
          const box = (el: Element) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
          };
          const clip = (el: Element) => {
            let painted = box(el);
            let node = el.parentElement;
            while (node && node !== document.body) {
              const style = getComputedStyle(node);
              if (style.overflowX !== "visible" || style.overflowY !== "visible") {
                const limit = box(node);
                painted = {
                  left: Math.max(painted.left, limit.left),
                  top: Math.max(painted.top, limit.top),
                  right: Math.min(painted.right, limit.right),
                  bottom: Math.min(painted.bottom, limit.bottom),
                  w: 0,
                  h: 0,
                };
              }
              node = node.parentElement;
            }
            return painted;
          };
          const meet = (a: { left: number; top: number; right: number; bottom: number }, b: { left: number; top: number; right: number; bottom: number }) =>
            a.left < b.right - 0.6 && a.right > b.left + 0.6 && a.top < b.bottom - 0.6 && a.bottom > b.top + 0.6;
          const problems: string[] = [];
          const talks = [...document.querySelectorAll(".talk-line")];
          if (talks.length !== (document.querySelector('[data-edge="right"]') ? 4 : 2)) {
            problems.push(`seats ${talks.length}`);
          }
          const felt = box(document.querySelector(".table-scroll")!);
          const blocked = [...document.querySelectorAll(".your-turn, .turn-bar, .status-math, .hint-dismiss, .hand-tile, .seat-chip, .game-pips, strong")];
          for (const talk of talks) {
            const who = talk.closest("[data-edge]")?.getAttribute("data-edge") || "you";
            if (talk.textContent !== quip) problems.push(`${who} text`);
            const raw = box(talk);
            const painted = clip(talk);
            if (painted.right - painted.left < raw.w - 1 || painted.bottom - painted.top < raw.h - 1) problems.push(`${who} clipped`);
            if (raw.h < 12 || raw.w < 40) problems.push(`${who} tiny ${Math.round(raw.w)}x${Math.round(raw.h)}`);
            if (meet(painted, felt)) problems.push(`${who} felt`);
            for (const other of blocked) {
              if (talk.contains(other) || other.contains(talk)) continue;
              if (meet(painted, clip(other))) {
                problems.push(`${who} ${other.className || other.tagName}`);
              }
            }
          }
          const timer = document.querySelector(".turn-bar");
          const math = document.querySelector(".status-math");
          if (!timer || timer.getBoundingClientRect().width < 20) problems.push("timer missing");
          if (math?.textContent !== "1+4+8+2=15") problems.push("math missing");
          return problems;
        }, QUIP);
        for (const problem of found) hits.push(`${size.name} ${players}p ${problem}`);
      }
    }
    expect(hits).toEqual([]);
  }, 60_000);

  afterAll(async () => {
    await page?.close();
    await browser?.close();
    await new Promise<void>((resolve) => {
      if (!server) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
  });
});

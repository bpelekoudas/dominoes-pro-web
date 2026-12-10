/**
 * Post-deploy soak. Plays full matches as headless guests against a live server.
 *
 *   npm run soak -- --url https://uhohdominoes.com --matches 8 --seats 4
 *
 * Node 22 has a global WebSocket that can send the session cookie. Node 20 uses the `ws` package.
 * `npm run build:rules` first so the replay checker can import @uhoh/rules.
 */
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { alignedFronts, createSeatSync, exposedTotal, handCountsMatch, ingest, owedIntent, publicSignature, scoreMove, shiftFronts, shouldResendTurn, turnActionKey } from "./soak-sync.mjs";

const runId = randomUUID();

function artifactDir() {
  const requested = process.env.SOAK_ARTIFACTS;
  const candidates = requested ? [requested] : ["/opt/cursor/artifacts", path.resolve("artifacts")];
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, ".soak-write");
      writeFileSync(probe, "ok");
      rmSync(probe);
      return dir;
    } catch {
      // This location is missing or not writable. Try the next one.
    }
  }
  throw new Error("No writable artifacts directory. Set SOAK_ARTIFACTS.");
}

const STILL = ".hand-tile,.bone-pile,.hand-tray{animation:none !important;transition:none !important}.table-scroll{animation:none !important}";
const HIDE_CHROME = `[data-uhoh=title],[data-uhoh=impact],.score-pop{visibility:hidden !important}${STILL}`;
const HIDE_BLAST = `${HIDE_CHROME}[data-uhoh=blast]{display:none !important}`;

const MODES = [
  { seats: 2, boneyardMode: "draw_until", seriesLength: 3 },
  { seats: 3, boneyardMode: "draw_one", seriesLength: 3 },
  { seats: 4, boneyardMode: "draw_until", seriesLength: 5 },
  { seats: 2, boneyardMode: "draw_one", seriesLength: 7 },
  { seats: 4, boneyardMode: "draw_until", seriesLength: 1 },
  { seats: 3, boneyardMode: "draw_until", seriesLength: 3 },
  { seats: 4, boneyardMode: "draw_one", seriesLength: 3 },
  { seats: 2, boneyardMode: "draw_until", seriesLength: 5 },
  { seats: 3, boneyardMode: "draw_one", seriesLength: 7 },
];

/** Galaxy Z Fold 7 inner screen in CSS pixels: 1968×2184 at the cover's 2.625 scale. */
const FOLD_INNER = { width: 751, height: 832 };
const BIG_SCORE_SIZES = [
  { name: "390x844", width: 390, height: 844 },
  { name: "412x915", width: 412, height: 915 },
  { name: "344x882", width: 344, height: 882 },
  { name: "904x1060", width: 904, height: 1060 },
];
const TOKEN_VIEWPORTS = [
  { name: "390x844", width: 390, height: 844 },
  { name: "344x882", width: 344, height: 882 },
  { name: "fold-inner", width: FOLD_INNER.width, height: FOLD_INNER.height },
];

const args = parseArgs(process.argv.slice(2));

let rules;
try {
  rules = await import("@uhoh/rules");
} catch {
  console.error("The rules build is missing. Run npm run build:rules, then the soak again.");
  process.exit(1);
}

const {
  allTileIds,
  applyIntent,
  beginHand,
  boardAward,
  createMatch,
  gameWinnerId,
  scoreDomino,
  scoreLocked,
  shuffleWithSeed,
  adjacentHalvesMatch,
  layoutBoard,
  layoutPinwheel,
  layoutOverlaps,
  tilesOnBoard,
  winsNeeded,
} = rules;

if (args.replay) {
  const code = replayFile(args.replay);
  process.exit(code);
}

if (!args.url) {
  console.error("Pass --url https://host . Example: npm run soak -- --url https://uhohdominoes.com --matches 8 --seats 4");
  process.exit(1);
}

const pageUrl = new URL(args.url);
const wsUrl = `${pageUrl.protocol === "https:" ? "wss:" : "ws:"}//${pageUrl.host}/ws`;
const outDir = args.out;
mkdirSync(outDir, { recursive: true });

const report = {
  url: pageUrl.origin,
  runId,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  matches: [],
  hands: 0,
  knocks: 0,
  locks: 0,
  dominoes: 0,
  gameWins: 0,
  durationsMs: [],
  reconnect: "pending",
  emptyBoneyardKnocks: 0,
  botKnock: null,
  botRestore: null,
  failures: [],
  ui: null,
};

let exitCode = 0;
try {
  if (args.uiOnly) {
    console.log("UI smoke only");
    report.ui = await uiSmoke(pageUrl.origin, args.out);
    console.log(`  ${report.ui.summary}`);
    report.reconnect = "skipped";
  } else {
  const cleaned = await cleanup();
  console.log(`Cleanup before the run: ${JSON.stringify(cleaned)}`);
  console.log("Computer knock on an empty boneyard");
  report.botKnock = await computerKnockProbe();
  console.log(`  ${report.botKnock}`);
  console.log("Restore a computer turn");
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor < 22) {
    report.botRestore = `skipped on Node ${process.versions.node} (this drill boots a Node 22 server)`;
  } else {
    report.botRestore = await restoreDrill();
  }
  console.log(`  ${report.botRestore}`);
  const modes = MODES.filter((mode) => mode.seats <= args.seats);
  if (modes.length === 0) throw new Error("--seats must be 2, 3, or 4.");
  let reconnectUsed = false;
  for (let index = 0; index < args.matches; index += 1) {
    const mode = modes[index % modes.length];
    console.log(
      `Match ${index + 1}/${args.matches}: ${mode.seats} seats, ${mode.boneyardMode}, ${mode.seriesLength === 1 ? "single game" : `best of ${mode.seriesLength}`}`,
    );
    const started = Date.now();
    const result = await playMatch(mode, index, { reconnect: !reconnectUsed });
    if (result.reconnected) {
      reconnectUsed = true;
      report.reconnect = "ok";
    }
    const durationMs = Date.now() - started;
    report.durationsMs.push(durationMs);
    report.hands += result.hands;
    report.knocks += result.knocks;
    report.locks += result.locks;
    report.dominoes += result.dominoes;
    report.gameWins += result.gameWins;
    report.matches.push({ ...mode, room: result.room, hands: result.hands, ms: durationMs });
    console.log(
      `  room ${result.room}  hands ${result.hands}  knocks ${result.knocks}  locks ${result.locks}  dominoes ${result.dominoes}  game wins ${result.gameWins}  ${(durationMs / 1000).toFixed(1)}s`,
    );
  }
  if (report.reconnect === "pending") report.reconnect = "skipped";
  if (!args.noUi) {
    console.log("UI smoke at 390×844 and the Fold cover");
    report.ui = await uiSmoke(pageUrl.origin, args.out);
    console.log(`  ${report.ui.summary}`);
  } else {
    report.ui = { ok: true, skipped: true, summary: "skipped (--no-ui)" };
  }
  }
} catch (error) {
  exitCode = 1;
  const message = error instanceof Error ? error.message : String(error);
  const replay = error && error.replay ? error.replay : null;
  report.failures.push({ message, replay: replay ? path.basename(replay) : null });
  console.error(message);
  if (replay) console.error(`Replay log: ${replay}`);
} finally {
  try {
    const cleaned = await cleanup();
    report.cleanup = cleaned;
  } catch (error) {
    exitCode = 1;
    const message = error instanceof Error ? error.message : String(error);
    report.failures.push({ message: `cleanup: ${message}` });
    console.error(`cleanup: ${message}`);
  }
  report.finishedAt = new Date().toISOString();
  const summaryPath = path.join(outDir, "summary.json");
  writeFileSync(summaryPath, `${JSON.stringify(report, null, 2)}\n`);
  const human = humanSummary(report);
  console.log(`\n${human}`);
  console.log(`JSON: ${summaryPath}`);
}

process.exit(exitCode);

async function computerKnockProbe() {
  const name = soakName("k");
  const cookie = await guest(name);
  const seat = { playerId: null, view: null, onReady: null, cookie };
  let failure = null;
  let done = false;
  let closing = false;
  let lastActivity = Date.now();
  let knockKey = "";
  let acted = "";
  const socket = await openSocket(wsUrl, cookie);
  socket.on("message", (raw) => {
    lastActivity = Date.now();
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      failure = "The server sent a message that could not be read.";
      return;
    }
    if (message.type === "error") {
      failure = `Server error: ${message.message}`;
      if (seat.onView) seat.onView();
      return;
    }
    if (message.type === "welcome") {
      seat.playerId = message.playerId;
      if (seat.onReady) seat.onReady();
      return;
    }
    if (message.type !== "state") return;
    seat.view = message.view;
    if (seat.onReady) seat.onReady();
    if (seat.onView) seat.onView();
    const view = seat.view;
    if (
      view.boneyardCount === 0 &&
      view.lastEvent?.kind === "knock" &&
      view.lastEvent.playerId === seat.playerId &&
      view.players.some((player) => player.id === view.turnPlayerId && player.bot) &&
      view.phase !== "between" &&
      view.betweenHands !== true
    ) {
      knockKey = turnKey(view);
    }
    if (knockKey && turnKey(view) !== knockKey) done = true;
  });
  socket.on("close", () => {
    if (!closing && !done) failure = failure ?? "The socket closed before the computer moved.";
  });
  const ready = waitSeat(seat);
  socket.send(
    JSON.stringify({
      type: "solo",
      name,
      playerCount: 2,
      boneyardMode: "draw_until",
      seriesLength: 3,
      difficulty: "easy",
      fixture: "empty-knock",
    }),
  );
  await ready;
  // The welcome is followed by the lobby, then the fixture deal. Read the deal, not the first state.
  const opened = await waitForKnockDeal(seat, () => failure);
  if (!failure && !knockDealReady(opened, seat.playerId)) {
    failure = "The knock fixture did not put an empty boneyard on your turn.";
  }
  const deadline = Date.now() + 90_000;
  const limit = Math.min(args.stallMs, 12_000);
  try {
    while (!done && !failure && Date.now() < deadline) {
      if (Date.now() - lastActivity > limit) {
        failure = knockKey ? "Stalled after a knock with an empty boneyard." : "The computer table went quiet.";
        break;
      }
      const view = seat.view;
      if (view?.phase === "between" || view?.betweenHands) {
        const key = `between:${view.lastHand?.gameNumber}-${view.lastHand?.handNumber}`;
        if (acted !== key) {
          acted = key;
          socket.send(JSON.stringify({ type: "continue" }));
        }
      } else if (view && view.turnPlayerId === seat.playerId && (view.phase === "play" || view.phase === "draw" || view.phase === "knock")) {
        const key = turnKey(view);
        if (acted !== key) {
          acted = key;
          socket.send(JSON.stringify({ type: "intent", intent: probeIntent(view) }));
        }
      }
      await sleep(40);
    }
  } finally {
    closing = true;
    try {
      socket.close();
    } catch {
      // already closed
    }
  }
  if (failure) throw new Error(failure);
  if (!done) throw new Error("The computer never had to answer an empty-boneyard knock.");
  return "the computer moved after an empty-boneyard knock";
}

function turnKey(view) {
  return [
    view.status,
    view.phase,
    view.gameNumber,
    view.handNumber,
    view.turnPlayerId,
    view.boneyardCount,
    view.lastPlay?.seq ?? 0,
    view.lastEvent?.kind ?? "",
    view.lastEvent?.playerId ?? "",
    view.betweenHands ? 1 : 0,
  ].join(":");
}

function probeIntent(view) {
  if (view.phase === "play") {
    const play = view.legalPlays[0];
    if (!play) throw new Error("The turn to play had no legal tile.");
    return { type: "play", tileId: play.tileId, endId: play.endId };
  }
  if (view.phase === "draw") return { type: "draw" };
  if (!view.canKnock) throw new Error("A knock was offered while a tile could be played.");
  return { type: "knock" };
}

function knockDealReady(view, playerId) {
  return Boolean(
    view &&
      view.boneyardCount === 0 &&
      view.turnPlayerId === playerId &&
      view.phase === "knock" &&
      view.canKnock === true,
  );
}

/** Resolves on the fixture deal, a server error, or the timeout. Not a fixed pause. */
function waitForKnockDeal(seat, failed) {
  const timeoutMs = 10_000;
  return new Promise((resolve) => {
    const finish = (view) => {
      clearTimeout(timer);
      seat.onView = null;
      resolve(view ?? null);
    };
    const timer = setTimeout(() => finish(seat.view), timeoutMs);
    const consider = () => {
      if (failed()) {
        finish(seat.view);
        return;
      }
      if (knockDealReady(seat.view, seat.playerId)) finish(seat.view);
    };
    seat.onView = consider;
    consider();
  });
}

function waitSeat(seat) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The table did not send a welcome.")), 15_000);
    const finish = () => {
      if (seat.failed) {
        clearTimeout(timer);
        seat.onReady = null;
        reject(new Error(seat.failed));
        return;
      }
      if (!seat.playerId || !seat.view) return;
      clearTimeout(timer);
      seat.onReady = null;
      resolve(seat);
    };
    seat.onReady = finish;
    finish();
  });
}

async function restoreDrill() {
  const entry = path.join(process.cwd(), "packages/server/dist/index.js");
  if (!existsSync(entry)) throw new Error("Build the server before the restore check (npm run build).");
  const dir = path.join("/tmp", `uhoh-soak-restore-${process.pid}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const port = 20000 + (process.pid % 20000);
  const origin = `http://127.0.0.1:${port}`;
  const socketUrl = `ws://127.0.0.1:${port}/ws`;
  let child = startRestoreServer(dir, port);
  try {
    await waitHealth(origin, child);
    const parked = await parkBotTurn(origin, socketUrl);
    await stopChild(child);
    child = startRestoreServer(dir, port);
    await waitHealth(origin, child);
    await expectRestoredBot(origin, socketUrl, parked);
    return "a restored computer turn moved";
  } finally {
    await stopChild(child);
    rmSync(dir, { recursive: true, force: true });
  }
}

function startRestoreServer(dir, port) {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "packages/server/dist/index.js"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, BOTS_ENABLED: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderrText = "";
  child.stderr?.on("data", (chunk) => {
    child.stderrText = `${child.stderrText}${chunk.toString()}`.slice(-400);
  });
  child.stdout?.resume();
  return child;
}

async function waitHealth(origin, child) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) {
      const detail = String(child.stderrText ?? "").trim().split("\n").at(-1);
      throw new Error(detail ? `The restore server exited before it was ready. ${detail}` : "The restore server exited before it was ready.");
    }
    try {
      const response = await fetch(new URL("/health", origin));
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await sleep(100);
  }
  throw new Error("The restore server did not become ready.");
}

async function stopChild(child) {
  if (!child || child.exitCode != null) return;
  child.kill("SIGTERM");
  const deadline = Date.now() + 5_000;
  while (child.exitCode == null && Date.now() < deadline) await sleep(50);
  if (child.exitCode == null) child.kill("SIGKILL");
}

async function parkBotTurn(origin, socketUrl) {
  const name = soakName("r");
  const cookie = await guest(name, origin);
  const seat = { playerId: null, token: null, view: null, onReady: null };
  const socket = await openSocket(socketUrl, cookie);
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw));
    if (message.type === "welcome") {
      seat.playerId = message.playerId;
      seat.token = message.token;
      if (seat.onReady) seat.onReady();
      return;
    }
    if (message.type === "error") {
      seat.failed = message.message;
      if (seat.onReady) seat.onReady();
      return;
    }
    if (message.type !== "state") return;
    seat.view = message.view;
    if (seat.onReady) seat.onReady();
  });
  const ready = waitSeat(seat);
  socket.send(
    JSON.stringify({ type: "solo", name, playerCount: 4, boneyardMode: "draw_until", seriesLength: 3, difficulty: "easy" }),
  );
  await ready;
  let acted = "";
  const deadline = Date.now() + 60_000;
  let parked = null;
  while (!parked && Date.now() < deadline) {
    const view = seat.view;
    if (view?.phase === "between" || view?.betweenHands) {
      const key = `between:${view.handNumber}`;
      if (acted !== key) {
        acted = key;
        socket.send(JSON.stringify({ type: "continue" }));
      }
    } else if (view && view.turnPlayerId === seat.playerId) {
      const key = turnKey(view);
      if (acted !== key) {
        acted = key;
        socket.send(JSON.stringify({ type: "intent", intent: probeIntent(view) }));
      }
    } else if (view && view.players.some((player) => player.id === view.turnPlayerId && player.bot)) {
      parked = { token: seat.token, key: turnKey(view), playerId: seat.playerId };
      break;
    }
    await sleep(40);
  }
  if (!parked) {
    try {
      socket.close();
    } catch {
      // already closed
    }
    throw new Error("The restore table never reached a computer's turn.");
  }
  // Leave the socket open until the process dies, so a leave timer cannot abandon the hand.
  parked.socket = socket;
  return parked;
}

async function expectRestoredBot(origin, socketUrl, parked) {
  const cookie = await guest(soakName("b"), origin);
  const seat = { playerId: null, view: null, onReady: null };
  const socket = await openSocket(socketUrl, cookie);
  let failure = null;
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw));
    if (message.type === "error") {
      seat.failed = message.message;
      failure = message.message;
      if (seat.onReady) seat.onReady();
      return;
    }
    if (message.type === "welcome") {
      seat.playerId = message.playerId;
      if (seat.onReady) seat.onReady();
      return;
    }
    if (message.type !== "state") return;
    seat.view = message.view;
    if (seat.onReady) seat.onReady();
  });
  const ready = waitSeat(seat);
  socket.send(JSON.stringify({ type: "reconnect", token: parked.token }));
  await ready;
  if (failure) throw new Error(failure);
  if (seat.playerId !== parked.playerId) throw new Error("Reconnect sat a different player after the restart.");
  if (turnKey(seat.view) !== parked.key) throw new Error("The restored table was not on the computer's turn.");
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (turnKey(seat.view) !== parked.key) {
      try {
        socket.close();
      } catch {
        // already closed
      }
      try {
        parked.socket?.close();
      } catch {
        // already closed
      }
      return;
    }
    await sleep(50);
  }
  throw new Error("Stalled on a restored computer turn.");
}

function humanSummary(data) {
  const lines = [
    `Soak ${data.url}`,
    `${data.matches.length} matches, ${data.hands} hands, ${data.knocks} knocks, ${data.locks} locks, ${data.dominoes} dominoes, ${data.gameWins} game wins`,
    `durations: ${data.durationsMs.map((ms) => `${(ms / 1000).toFixed(1)}s`).join(", ") || "none"}`,
    `reconnect: ${data.reconnect}`,
    `empty-boneyard knocks: ${data.emptyBoneyardKnocks ?? 0}`,
    `bot knock: ${data.botKnock ?? "not run"}`,
    `bot restore: ${data.botRestore ?? "not run"}`,
    `ui: ${data.ui?.summary ?? "not run"}`,
    `failures: ${data.failures.length}`,
  ];
  for (const failure of data.failures) {
    lines.push(`- ${failure.message}${failure.replay ? ` (${failure.replay})` : ""}`);
  }
  return lines.join("\n");
}

async function cleanup() {
  const response = await fetch(new URL("/api/soak/cleanup", pageUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ runId }),
  });
  if (response.status >= 500) throw new Error(`Cleanup returned ${response.status}.`);
  if (!response.ok) throw new Error(`Cleanup returned ${response.status}: ${await response.text()}`);
  return response.json();
}

async function guest(name, origin = pageUrl) {
  const response = await fetch(new URL("/api/guest", origin), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: name, soakRun: runId, age13: true }),
  });
  if (response.status >= 500) throw new Error(`Guest sign-in returned ${response.status}.`);
  if (!response.ok) throw new Error(`Guest sign-in returned ${response.status}: ${await response.text()}`);
  const cookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const lines = cookies.length > 0 ? cookies : [response.headers.get("set-cookie") ?? ""];
  for (const line of lines) {
    const match = /uhoh_session=([^;]+)/.exec(line);
    if (match) return `uhoh_session=${match[1]}`;
  }
  throw new Error("Guest sign-in did not set a session.");
}

function soakName(seat) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let tail = "";
  for (let i = 0; i < 6; i += 1) tail += alphabet[Math.floor(Math.random() * alphabet.length)];
  return `soak-${seat}${tail}`.slice(0, 16);
}

async function playMatch(mode, index, options) {
  const seats = [];
  for (let seat = 0; seat < mode.seats; seat += 1) {
    const name = soakName(seat);
    seats.push({
      name,
      cookie: await guest(name),
      playerId: null,
      token: null,
      view: null,
      socket: null,
      pausing: false,
      resumes: 0,
      acted: new Set(),
      ...createSeatSync(),
    });
  }

  const log = {
    players: [],
    config: {
      boneyardMode: mode.boneyardMode,
      seriesLength: mode.seriesLength,
      targetScore: 150,
    },
    hands: [],
    failure: null,
  };
  const stats = { hands: 0, knocks: 0, locks: 0, dominoes: 0, gameWins: 0, room: "", reconnected: false };
  const seenDeals = new Set();
  const seenEnds = new Set();
  let prevScores = {};
  let prevGames = null;
  let prevPlaySeq = 0;
  let prevGame = 0;
  let checkedSig = "";
  let lastActivity = Date.now();
  let done = false;
  let failure = null;
  let continueKey = "";
  let actions = 0;
  let reconnectStarted = false;
  let hold = false;
  let healing = false;

  const fail = (message) => {
    if (failure) return;
    failure = message;
    log.failure = message;
    const file = path.join(outDir, `replay-${Date.now()}-m${index + 1}.json`);
    writeFileSync(file, `${JSON.stringify(log, null, 2)}\n`);
    const error = new Error(message);
    error.replay = file;
    failureError = error;
  };
  let failureError = null;

  const onMessage = (seat, socket, raw) => {
    if (seat.socket !== socket) return;
    lastActivity = Date.now();
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      fail("The server sent a message that could not be read.");
      return;
    }
    if (message.type === "error") {
      if (/The table lost this seat/i.test(message.message) && (seat.resumes ?? 0) < 2) {
        seat.resumes = (seat.resumes ?? 0) + 1;
        void resumeDropped(seat).catch((error) => fail(error instanceof Error ? error.message : String(error)));
        return;
      }
      fail(`Server error: ${message.message}`);
      return;
    }
    const kind = ingest(seat, message);
    if (kind === "welcome") {
      seat.playerId = message.playerId;
      seat.token = message.token;
      if (seat.onReady) seat.onReady();
      return;
    }
    if (kind === "foreign") {
      fail("The server sent another player's hand.");
      return;
    }
    if (kind !== "queued" && kind !== "duplicate" && kind !== "lobby") return;
    seat.stateGen = (seat.stateGen ?? 0) + 1;
    seat.view = seat.latest;
    if (message.audit?.handSeed) noteSeed(message.view, message.audit.handSeed);
    if (seat.onReady) seat.onReady();
    try {
      step();
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  };

  // Keep every public update until all seats have it. A later turn must not
  // erase a scoring play that the slower sockets have not checked yet.
  function step() {
    while (true) {
      const fronts = alignedFronts(seats);
      if (!fronts) break;
      review(fronts[0], fronts);
      shiftFronts(seats);
    }
    if (hold) return;
    if (seats.every((seat) => seat.queue.length === 0)) {
      for (const player of seats) act(player);
    }
  }

  function noteSeed(view, seed) {
    const hand = ensureHand(view);
    if (hand.seed && hand.seed !== seed) throw new Error("The hand seed changed mid-hand.");
    hand.seed = seed;
  }

  function ensureHand(view) {
    let hand = log.hands.find((item) => item.gameNumber === view.gameNumber && item.handNumber === view.handNumber);
    if (!hand) {
      hand = { gameNumber: view.gameNumber, handNumber: view.handNumber, seed: null, actions: [] };
      log.hands.push(hand);
    }
    return hand;
  }

  function review(view, fronts) {
    const signature = publicSignature(view);
    if (signature === checkedSig) return;
    checkedSig = signature;
    if (!stats.room) stats.room = view.roomCode;
    if (log.players.length === 0 && view.players.length === mode.seats) {
      log.players = view.players.map((player) => ({ id: player.id, name: player.name }));
    }
    if (view.phase === "lobby") return;
    if (view.settings.targetScore !== 150) throw new Error(`Target is ${view.settings.targetScore}, expected 150.`);
    if (view.winsNeeded !== winsNeeded(view.settings.seriesLength)) {
      throw new Error("winsNeeded does not match the series length.");
    }
    const dealKey = `${view.gameNumber}-${view.handNumber}`;
    if (!seenDeals.has(dealKey)) {
      seenDeals.add(dealKey);
      stats.hands += 1;
      ensureHand(view);
      console.log(`  hand ${stats.hands} (game ${view.gameNumber}, hand ${view.handNumber})`);
    }
    const handLog = log.hands.find((item) => item.gameNumber === view.gameNumber && item.handNumber === view.handNumber);
    if (handLog && !handLog.seed) throw new Error("The soak table did not send the hand seed.");

    if (view.gameNumber !== prevGame) {
      prevScores = {};
      prevPlaySeq = 0;
      prevGame = view.gameNumber;
    }
    checkBoard(view);
    checkTiles(view, fronts);
    checkTurn(view);
    const endKey = view.lastHand ? `${view.lastHand.gameNumber}-${view.lastHand.handNumber}` : null;
    const endedNow = Boolean(endKey && !seenEnds.has(endKey));
    if (endedNow) {
      seenEnds.add(endKey);
      checkHandResult(view.lastHand, view.settings.targetScore);
      if (view.lastHand.reason === "locked") stats.locks += 1;
      if (view.lastHand.reason === "domino") stats.dominoes += 1;
      if (view.lastHand.gameWinnerId) stats.gameWins += 1;
      for (const player of view.players) {
        if (player.score !== view.lastHand.scoresAfter[player.id]) {
          throw new Error("The scoreboard disagrees with scoresAfter.");
        }
      }
    }
    for (const player of view.players) {
      if (player.score % 5 !== 0) throw new Error(`Score ${player.score} is not a multiple of 5.`);
      const move = scoreMove(player, view, prevScores[player.id] ?? 0, prevPlaySeq, endedNow);
      if (move.delta !== move.expected) {
        throw new Error(`Score moved by ${move.delta}, expected ${move.expected}.`);
      }
      prevScores[player.id] = player.score;
    }
    if (view.lastPlay && view.lastPlay.seq > prevPlaySeq) prevPlaySeq = view.lastPlay.seq;
    checkGames(view);
    if (view.boneyardCount === 0 && view.lastEvent?.kind === "knock") report.emptyBoneyardKnocks = (report.emptyBoneyardKnocks ?? 0) + 1;
    checkSeries(view);
    if (view.status === "complete" || view.phase === "over") done = true;
  }

  function checkBoard(view) {
    if (view.board?.center) {
      const pictures = [
        layoutBoard(view.board),
        layoutBoard(view.board, { width: 220, height: 640 }),
        layoutBoard(view.board, { width: 344, height: 720 }),
      ];
      if (pictures.some((layout) => layoutOverlaps(layout))) {
        throw new Error("A tile covers another tile.");
      }
      const layouts = [...pictures];
      try {
        layouts.push(layoutPinwheel(view.board));
      } catch {
        // A board the pinwheel will not draw still has to match in the fold layout.
      }
      for (const layout of layouts) {
        if (!adjacentHalvesMatch(view.board, layout)) {
          throw new Error("A tile's touching half does not match the pip it was played on.");
        }
      }
    }
    if (!view.board?.center) {
      if (view.openTotal !== 0) throw new Error("An empty board reported open points.");
      return;
    }
    const exposed = exposedTotal(view.board);
    if (view.openTotal !== exposed) {
      throw new Error(`openTotal ${view.openTotal} is not the exposed-end total ${exposed}.`);
    }
    if (view.lastPlay && view.lastPlay.awarded !== boardAward(view.lastPlay.total)) {
      throw new Error("The last play awarded points that are not the board award.");
    }
    if (view.lastEvent?.kind === "play" && view.openTotal !== view.lastPlay?.total) {
      throw new Error("The open total disagrees with the tile that was just played.");
    }
  }

  function checkTiles(view, fronts) {
    const ids = [];
    if (!handCountsMatch(fronts)) throw new Error("A hand count does not match the tiles dealt.");
    for (const seatView of fronts) ids.push(...seatView.you.hand.map((tile) => tile.id));
    if (view.board) ids.push(...tilesOnBoard(view.board));
    const unique = new Set(ids);
    if (unique.size !== ids.length) throw new Error("A tile appears more than once.");
    if (ids.length + view.boneyardCount !== 28) {
      throw new Error(`Tile count is ${ids.length} plus ${view.boneyardCount} in the boneyard, not 28.`);
    }
    const universe = new Set(allTileIds());
    for (const id of ids) {
      if (!universe.has(id)) throw new Error(`Unknown tile ${id}.`);
    }
  }

  function checkTurn(view) {
    if (view.phase === "between" || view.phase === "over" || view.phase === "lobby") return;
    const event = view.lastEvent;
    if (!event) return;
    if (event.kind === "timeout") throw new Error("A seat missed the turn clock.");
    if (event.kind === "play" || event.kind === "knock") {
      if (view.turnPlayerId !== nextSeat(view, event.playerId)) throw new Error("The turn skipped a seat.");
    }
    if (event.kind === "draw") {
      const stayed = view.turnPlayerId === event.playerId;
      const passed = view.turnPlayerId === nextSeat(view, event.playerId);
      if (stayed && view.phase !== "play") throw new Error("A draw kept the turn without a playable tile.");
      if (!stayed && !passed) throw new Error("The turn after a draw is wrong.");
    }
  }

  function checkGames(view) {
    const total = view.players.reduce((sum, player) => sum + player.gamesWon, 0);
    const closedThisGame = Boolean(view.lastHand?.gameWinnerId && view.lastHand.gameNumber === view.gameNumber);
    const expected = closedThisGame ? view.gameNumber : Math.max(0, view.gameNumber - 1);
    if (total !== expected) throw new Error(`Games won add up to ${total}, expected ${expected}.`);
    if (!prevGames) {
      prevGames = Object.fromEntries(view.players.map((player) => [player.id, player.gamesWon]));
      return;
    }
    for (const player of view.players) {
      const before = prevGames[player.id] ?? 0;
      if (player.gamesWon < before || player.gamesWon > before + 1) {
        throw new Error(`${player.name} games went from ${before} to ${player.gamesWon}.`);
      }
      if (player.gamesWon === before + 1 && view.lastHand?.gameWinnerId !== player.id) {
        throw new Error(`${player.name} gained a game without winning it.`);
      }
      if (player.gamesWon > view.winsNeeded) throw new Error(`${player.name} has more games than the series needs.`);
      prevGames[player.id] = player.gamesWon;
    }
  }

  function checkSeries(view) {
    const need = winsNeeded(view.settings.seriesLength);
    const leaders = view.players.filter((player) => player.gamesWon >= need);
    if (view.status === "complete" || view.phase === "over") {
      if (leaders.length !== 1) throw new Error("The series ended without a single winner.");
      if (view.seriesWinnerId !== leaders[0].id) throw new Error("seriesWinnerId is not the player who won enough games.");
      return;
    }
    if (leaders.length > 0) throw new Error("A player reached the series win and the match kept going.");
  }

  function checkHandResult(hand, target) {
    if (hand.reason === "domino") {
      if (hand.winnerIds.length !== 1) throw new Error("A domino had more than one winner.");
      const awards = scoreDomino(hand.pipCounts, hand.winnerIds[0]);
      if (!sameMap(awards, hand.leftoverAwards)) throw new Error("The domino award does not match the remaining pips.");
      if (hand.nextLeaderId !== hand.winnerIds[0]) throw new Error("The domino winner does not lead the next hand.");
    } else if (hand.reason === "locked") {
      const hands = {};
      for (const remaining of hand.remaining) hands[remaining.playerId] = remaining.tiles.map((tile) => tile.id);
      const locked = scoreLocked(hands);
      if (!sameIds(locked.winnerIds, hand.winnerIds)) throw new Error("The lock winner is not the low hand.");
      if (locked.nextLeaderId !== hand.nextLeaderId) throw new Error("The next leader after a lock is wrong.");
      if (!sameMap(locked.awards, hand.leftoverAwards)) throw new Error("The lock award does not match the rules.");
      if (!sameMap(locked.pipCounts, hand.pipCounts)) throw new Error("The lock pip counts do not match the remaining tiles.");
    } else if (hand.reason === "score") {
      for (const award of Object.values(hand.leftoverAwards)) {
        if (award !== 0) throw new Error("A target-score hand also paid leftover pips.");
      }
      if (!hand.gameWinnerId) throw new Error("The target was crossed and no game winner was named.");
    } else {
      throw new Error(`Unknown hand result ${hand.reason}.`);
    }
    for (const score of Object.values(hand.scoresAfter)) {
      if (score % 5 !== 0) throw new Error("A score after the hand is not a multiple of 5.");
    }
    if (gameWinnerId(hand.scoresAfter, target) !== hand.gameWinnerId) {
      throw new Error("gameWinnerId does not match the target rule.");
    }
  }

  function act(seat) {
    const view = seat.view;
    if (hold || !view || seat.pausing || failure) return;
    if (view.phase === "between") {
      if (seat !== seats[0]) return;
      const key = view.lastHand ? `${view.lastHand.gameNumber}-${view.lastHand.handNumber}` : "";
      if (!key || key === continueKey) return;
      continueKey = key;
      seat.socket.send(JSON.stringify({ type: "continue" }));
      return;
    }
    if (view.turnPlayerId !== seat.playerId) return;
    if (view.phase !== "play" && view.phase !== "draw" && view.phase !== "knock") return;
    const key = turnActionKey(view);
    if (seat.acted.has(key)) return;
    const intent = chooseIntent(view);
    seat.acted.add(key);
    ensureHand(view).actions.push({ playerId: seat.playerId, intent });
    actions += 1;
    if (intent.type === "knock") stats.knocks += 1;
    seat.socket.send(JSON.stringify({ type: "intent", intent }));
  }

  function chooseIntent(view) {
    if (view.phase === "play") {
      const play = view.legalPlays[0];
      if (!play || view.legalPlays.some((item) => !item.tileId || !item.endId)) {
        throw new Error("The turn to play had no legal tile.");
      }
      return { type: "play", tileId: play.tileId, endId: play.endId };
    }
    if (view.phase === "draw") {
      if (view.legalPlays.length > 0 || !view.canDraw) throw new Error("A draw was offered while a tile could be played.");
      return { type: "draw" };
    }
    if (view.legalPlays.length > 0 || view.canDraw || !view.canKnock) {
      throw new Error("A knock was offered while a tile could be played.");
    }
    return { type: "knock" };
  }

  const wire = (seat, socket) => {
    socket.on("message", (raw) => onMessage(seat, socket, raw));
    socket.on("error", () => {
      if (seat.socket !== socket || seat.pausing || done || failure) return;
    });
    socket.on("close", (event) => {
      if (seat.socket !== socket || seat.pausing || done || failure) return;
      const code = event && typeof event === "object" && "code" in event ? event.code : event;
      const reason = event && typeof event === "object" && "reason" in event ? event.reason : "";
      const detail = `${code || "no code"}${reason ? ` ${reason}` : ""}`;
      if ((seat.resumes ?? 0) < 2 && seat.token) {
        seat.resumes = (seat.resumes ?? 0) + 1;
        console.log(`  a seat socket closed (${detail}). Sitting back down.`);
        void resumeDropped(seat).catch((error) => fail(error instanceof Error ? error.message : String(error)));
        return;
      }
      fail(`The socket closed before the match finished (${detail}).`);
    });
  };

  try {
    seats[0].socket = await openSocket(wsUrl, seats[0].cookie);
    wire(seats[0], seats[0].socket);
    seats[0].socket.send(
      JSON.stringify({
        type: "create",
        name: seats[0].name,
        playerCount: mode.seats,
        boneyardMode: mode.boneyardMode,
        seriesLength: mode.seriesLength,
        casual: true,
      }),
    );
    await waitReady(seats[0], 1);
    const code = seats[0].view?.roomCode;
    if (!code) throw new Error("The table did not send a room code.");
    stats.room = code;
    for (let seat = 1; seat < seats.length; seat += 1) {
      const player = seats[seat];
      player.socket = await openSocket(wsUrl, player.cookie);
      wire(player, player.socket);
      player.socket.send(JSON.stringify({ type: "join", code, name: player.name }));
      await waitReady(player, 1);
    }
    seats[0].socket.send(JSON.stringify({ type: "start" }));

    const deadline = Date.now() + 60 * 60 * 1000;
    while (!done && !failure) {
      if (Date.now() > deadline) fail("The match ran longer than 60 minutes.");
      nudgeQuietTurn();
      if (Date.now() - lastActivity > args.stallMs) {
        const frozen = seats.map((seat) => seat.view).find(Boolean);
        if (frozen?.boneyardCount === 0 && frozen.lastEvent?.kind === "knock") {
          fail("Stalled after a knock with an empty boneyard.");
        }
        const owed = seats.find((seat) => owedIntent(seat.view));
        const intent = owed ? owedIntent(owed.view) : null;
        const who = owed && intent ? ` ${owed.name} was owed a ${intent.type}${intent.tileId ? ` of ${intent.tileId}` : ""}.` : "";
        fail(`No state change for more than ${Math.round(args.stallMs / 1000)}s.${who}`);
      }
      if (
        options.reconnect &&
        !reconnectStarted &&
        actions >= 6 &&
        seats.every((seat) => seat.queue.length === 0 && seat.view) &&
        seats[1].view.turnPlayerId !== seats[1].playerId &&
        (seats[1].view.phase === "play" || seats[1].view.phase === "draw" || seats[1].view.phase === "knock")
      ) {
        reconnectStarted = true;
        hold = true;
        try {
          await reconnect(seats[1]);
          stats.reconnected = true;
        } finally {
          hold = false;
        }
        step();
      }
      await sleep(40);
    }
  } catch (error) {
    if (!failure) fail(error instanceof Error ? error.message : String(error));
  } finally {
    for (const seat of seats) {
      seat.pausing = true;
      try {
        seat.socket?.close();
      } catch {
        // already closed
      }
    }
  }
  if (failureError) throw failureError;
  return stats;

  // A move the harness already sent that never changed the table, or a turn
  // that was visible and never sent. Ask once more before the stall clock.
  function nudgeQuietTurn() {
    if (hold || healing || failure || done) return;
    const quiet = Date.now() - lastActivity;
    if (!seats.every((seat) => seat.queue.length === 0)) {
      if (quiet < 1_500) return;
      const behind = seats.find((seat) => seat.queue.length === 0) ?? seats[0];
      healing = true;
      void resumeDropped(behind)
        .catch((error) => fail(error instanceof Error ? error.message : String(error)))
        .finally(() => {
          healing = false;
        });
      return;
    }
    try {
      for (const seat of seats) {
        const view = seat.view;
        if (!view) continue;
        if (!seat.acted.has(turnActionKey(view))) {
          act(seat);
          continue;
        }
        if (!shouldResendTurn(view, seat.acted, quiet, seat.nudged)) continue;
        const key = turnActionKey(view);
        seat.nudged = key;
        seat.acted.delete(key);
        act(seat);
        return;
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }

  async function resumeDropped(seat) {
    hold = true;
    try {
      await reconnect(seat);
      const deadline = Date.now() + 5_000;
      let aligned = false;
      while (Date.now() < deadline) {
        const sigs = seats.map((player) => (player.latest ? publicSignature(player.latest) : ""));
        aligned = sigs.every((sig) => sig && sig === sigs[0]);
        if (aligned) break;
        await sleep(40);
      }
      if (!aligned) throw new Error("The seats did not meet again after the socket dropped.");
      const view = seats.map((player) => player.latest).find(Boolean);
      if (view) {
        for (const player of view.players) prevScores[player.id] = player.score;
        prevPlaySeq = view.lastPlay?.seq ?? prevPlaySeq;
        prevGame = view.gameNumber;
        if (view.lastHand) seenEnds.add(`${view.lastHand.gameNumber}-${view.lastHand.handNumber}`);
        checkedSig = "";
      }
      for (const player of seats) {
        player.queue = [];
        player.acted?.clear();
        player.nudged = "";
        if (!player.latest) continue;
        player.view = player.latest;
        player.tailSig = publicSignature(player.latest);
        player.queue = [player.latest];
      }
    } finally {
      hold = false;
    }
    step();
  }

  async function reconnect(seat) {
    const expected = seat.playerId;
    const token = seat.token;
    const welcomeAt = seat.welcomeGen + 1;
    seat.pausing = true;
    const previous = seat.socket;
    seat.socket = null;
    previous?.close();
    await sleep(80);
    const next = await openSocket(wsUrl, seat.cookie);
    seat.socket = next;
    wire(seat, next);
    const ready = waitReady(seat, welcomeAt);
    seat.pausing = false;
    next.send(JSON.stringify({ type: "reconnect", token }));
    await ready;
    if (seat.playerId !== expected) throw new Error("Reconnect sat a different player.");
  }

  function waitReady(seat, welcomeAt) {
    const seenStates = seat.stateGen ?? 0;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The table did not send a welcome.")), 15_000);
      const finish = () => {
        if (seat.welcomeGen !== welcomeAt) return;
        if ((seat.stateGen ?? 0) <= seenStates) return;
        if (!seat.playerId || !seat.view) return;
        clearTimeout(timer);
        seat.onReady = null;
        resolve(seat);
      };
      seat.onReady = finish;
      finish();
    });
  }
}

function nextSeat(view, playerId) {
  const ids = view.players.map((player) => player.id);
  const index = ids.indexOf(playerId);
  if (index < 0) throw new Error("The turn names a player who is not at the table.");
  return ids[(index + 1) % ids.length];
}

function sameMap(left, right) {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) if ((left[key] ?? 0) !== (right[key] ?? 0)) return false;
  return true;
}

function sameIds(left, right) {
  return [...left].sort().join() === [...right].sort().join();
}

function replayFile(file) {
  const log = JSON.parse(readFileSync(file, "utf8"));
  let match = createMatch(log.players, log.config);
  for (const hand of log.hands) {
    if (!hand.seed) {
      console.error("Replay log is missing a hand seed.");
      return 1;
    }
    match = beginHand(match, shuffleWithSeed(Buffer.from(hand.seed, "hex")));
    for (const action of hand.actions) {
      const result = applyIntent(match, action.playerId, action.intent);
      if (!result.ok) {
        console.error(`Replay stopped: ${result.error ?? "illegal move"}`);
        return 1;
      }
      match = result.match;
    }
  }
  console.log(`Replayed ${log.hands.length} hands. Phase ${match.phase}.`);
  return 0;
}

async function takeUiTurn(page) {
  const skip = page.locator("[data-action=skip-feel], [data-action=skip-win]");
  if (await skip.count()) await skip.first().click().catch(() => undefined);
  const playable = page.locator(".hand-tile[data-playable=true]");
  if (await playable.count()) {
    await playable.first().click();
    const end = page.locator("[data-end-id][data-hot=true]");
    if (await end.count()) await end.first().click();
    return;
  }
  if (await page.locator("[data-action=draw]").count()) {
    await page.locator("[data-action=draw]").first().click();
    return;
  }
  if (await page.locator("[data-action=knock]").count()) {
    await page.locator("[data-action=knock]").first().click();
    return;
  }
  if (await page.locator("[data-action=continue]").count()) await page.locator("[data-action=continue]").first().click();
}

function auditTokenSlots() {
  const pad = 0.6;
  const hit = (a, b) => a.left < b.right - pad && a.right > b.left + pad && a.top < b.bottom - pad && a.bottom > b.top + pad;
  const boxOf = (node) => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
  };
  const kindOf = (node) =>
    typeof node.className === "string" && node.className ? node.className.split(" ")[0] : node.getAttribute("data-board-tile") || node.tagName;
  const gapFor = (count, span, tile, gap = 3) => {
    if (count <= 1 || span <= tile) return gap;
    const natural = count * tile + (count - 1) * gap;
    if (natural <= span) return gap;
    return (span - tile) / (count - 1) - tile;
  };
  const blockersNow = () => [
    ...document.querySelectorAll(".sliver, .hand-tile, [data-board-tile], .seat-chip, .cpu-tag, .seat-pips, .game-pips, [data-turn-pill], .talk-line"),
  ];
  const checkSlots = (label, placeToken) => {
    const slots = [...document.querySelectorAll("[data-token-slot]")];
    const edges = slots.map((slot) => slot.getAttribute("data-edge") || "bottom").sort();
    if (slots.length < 2) {
      return {
        ok: false,
        reason: "Every seat needs a token slot.",
        count: slots.length,
        edges,
        label,
        href: location.href,
        text: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 240),
        errs: window.__errs || [],
      };
    }
    const blockers = blockersNow();
    for (const slot of slots) {
      const box = boxOf(slot);
      const edge = slot.getAttribute("data-edge") || "bottom";
      if (box.width < 18 || box.height < 28) return { ok: false, reason: "A token slot lost its reserved size.", edge, box, label };
      const slivers = slot.closest(".edge")?.querySelector(".edge-slivers");
      if (slivers) {
        const column = slivers.getBoundingClientRect();
        const sharesX = box.left < column.right - pad && box.right > column.left + pad;
        const sharesY = box.top < column.bottom - pad && box.bottom > column.top + pad;
        if ((edge === "left" || edge === "right") && sharesX && box.bottom > column.top + pad) {
          return { ok: false, reason: "The side slot hangs into the tile column.", edge, box, label };
        }
        if (edge === "top" && sharesY && box.top < column.bottom - pad) {
          return { ok: false, reason: "The top slot hangs into the tile row.", edge, box, label };
        }
      }
      if (edge === "bottom") {
        const hand = document.querySelector(".hand");
        if (hand && box.bottom > hand.getBoundingClientRect().top + pad) {
          return { ok: false, reason: "The bottom slot hangs into your hand.", edge, box, label };
        }
      }
      for (const node of blockers) {
        const other = boxOf(node);
        if (other.width < 2 || other.height < 2) continue;
        if (!hit(box, other)) continue;
        return { ok: false, reason: "The token slot covers a tile or a badge.", edge, kind: kindOf(node), box, other, label };
      }
    }
    const token = placeToken ? document.querySelector("[data-token=last-domino]") : null;
    if (token) {
      const holder = token.getAttribute("data-holder");
      const slot = holder ? document.querySelector(`[data-token-slot="${CSS.escape(holder)}"]`) : null;
      if (!slot) return { ok: false, reason: "The token has no slot.", holder, label };
      const tokenBox = boxOf(token);
      const slotBox = boxOf(slot);
      const dx = Math.abs((tokenBox.left + tokenBox.right) / 2 - (slotBox.left + slotBox.right) / 2);
      const dy = Math.abs((tokenBox.top + tokenBox.bottom) / 2 - (slotBox.top + slotBox.bottom) / 2);
      if (dx > 4 || dy > 4) return { ok: false, reason: "The token is not sitting in its slot.", holder, dx, dy, label };
      for (const node of blockers) {
        const other = boxOf(node);
        if (other.width < 2 || other.height < 2) continue;
        if (hit(tokenBox, other)) return { ok: false, reason: "The token covers a tile or a badge.", holder, kind: kindOf(node), box: tokenBox, other, label };
      }
    }
    return { ok: true, edges };
  };
  const live = checkSlots("live", true);
  if (!live.ok) return live;
  // Extra tiles are clones. The real nodes stay, so the table can still be clicked after this check.
  const restores = [];
  for (const edge of document.querySelectorAll(".edge")) {
    const slivers = edge.querySelector(".edge-slivers");
    const sample = slivers?.querySelector(".sliver");
    if (!slivers || !sample) continue;
    const side = edge.getAttribute("data-edge") || "left";
    const head = edge.querySelector(".edge-head");
    const along = side === "top" ? sample.getBoundingClientRect().width : sample.getBoundingClientRect().height;
    const reserve = side === "top" || !head ? 0 : head.getBoundingClientRect().height + 6;
    const span = side === "top" ? edge.clientWidth : Math.max(0, edge.clientHeight - reserve);
    const originals = [...slivers.querySelectorAll(".sliver")];
    const saved = originals.map((node) => node.getAttribute("style"));
    const count = Math.max(12, originals.length);
    const gap = gapFor(count, span, Math.max(1, along), 3);
    originals.forEach((node, index) => {
      if (index === 0) return;
      if (side === "top") node.style.marginLeft = `${gap}px`;
      else node.style.marginTop = `${gap}px`;
    });
    const extras = [];
    for (let index = originals.length; index < count; index += 1) {
      const node = sample.cloneNode(true);
      if (side === "top") node.style.marginLeft = `${gap}px`;
      else node.style.marginTop = `${gap}px`;
      slivers.appendChild(node);
      extras.push(node);
    }
    restores.push(() => {
      for (const node of extras) node.remove();
      originals.forEach((node, index) => {
        const style = saved[index];
        if (style == null) node.removeAttribute("style");
        else node.setAttribute("style", style);
      });
    });
  }
  const hand = document.querySelector(".hand");
  const handTile = hand?.querySelector(".hand-tile");
  if (hand && handTile) {
    const have = hand.querySelectorAll(".hand-tile").length;
    const extras = [];
    for (let index = have; index < 12; index += 1) {
      const node = handTile.cloneNode(true);
      hand.appendChild(node);
      extras.push(node);
    }
    const lifted = hand.querySelector(".hand-tile");
    const liftedStyle = lifted?.getAttribute("style");
    if (lifted) lifted.style.transform = "translateY(-8px)";
    restores.push(() => {
      for (const node of extras) node.remove();
      if (!lifted) return;
      if (liftedStyle == null) lifted.removeAttribute("style");
      else lifted.setAttribute("style", liftedStyle);
    });
  }
  const grown = checkSlots("grown-12", false);
  for (const restore of restores.reverse()) restore();
  if (!grown.ok) return grown;
  const counts = [...document.querySelectorAll("[data-tiles]")].map((node) => Number(node.getAttribute("data-tiles")));
  const yours = document.querySelectorAll(".hand-tile").length;
  return {
    ok: true,
    edges: live.edges,
    counts,
    yours,
    summary: `slots ${live.edges.join("+")} opponent ${counts.join("/") || "-"} you ${yours} grown-12`,
  };
}

async function openComputerTable(page, origin, count) {
  await page.context().clearCookies();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.locator("[data-screen=splash], .arcade-home .arcade-name input").first().waitFor({ timeout: 15_000 });
  const splash = page.locator("[data-screen=splash]");
  if (await splash.count()) {
    await splash.click({ timeout: 10_000 });
    await splash.waitFor({ state: "hidden", timeout: 10_000 });
  }
  const name = page.locator(".arcade-name input");
  try {
    await name.fill("soak-ui", { timeout: 10_000 });
  } catch (error) {
    const text = await page.locator("body").innerText().catch(() => "");
    throw new Error(`${error instanceof Error ? error.message.split("\n")[0] : error} BODY ${text.slice(0, 240).replace(/\s+/g, " ")}`);
  }
  const age = page.locator("[data-action=age-13]");
  if (await age.count()) await age.click();
  await page.locator("[data-action=solo]").click();
  await page.locator("[data-screen=mode] button", { hasText: new RegExp(`^${count}$`) }).click();
  await page.locator("[data-action=start-solo]").click();
  await page.waitForSelector(".token-slot", { timeout: 25_000 });
  await page.waitForSelector(".hand-tile", { timeout: 25_000 });
}

async function checkTokenSlots(page, outDir, label, { full = false } = {}) {
  const notes = [];
  for (const size of TOKEN_VIEWPORTS) {
    await page.setViewportSize({ width: size.width, height: size.height });
    // The chain eases for 480ms after a resize. Measuring during that glide
    // sees a tile still crossing a slot it will leave.
    await settleCamera(page);
    let audit = await page.evaluate(auditTokenSlots);
    if (!audit.ok) {
      const saved = await saveUiFailure(page, outDir, audit);
      throw new Error(`${label} ${size.name}: ${audit.reason} Screenshot: ${saved.shot} Details: ${saved.dump}`);
    }
    notes.push(`${size.name} ${audit.summary}${full ? " full-deal" : ""}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  return notes.join("; ");
}

async function stressFoldCover(browser, origin) {
  const notes = [];
  for (let hand = 1; hand <= 2; hand += 1) {
    const page = await browser.newPage({ viewport: { width: 344, height: 882 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.addInitScript(() => {
      const rewrite = (data) => {
        if (typeof data !== "string" || !data.includes('"lastPlay"')) return data;
        try {
          const msg = JSON.parse(data);
          const play = msg.view && msg.view.lastPlay;
          if (!play || !play.tileId) return data;
          const award = window.__bigAward;
          if (award && play.seq !== window.__bigSeq) {
            window.__bigSeq = play.seq;
            window.__bigHeld = award;
            window.__bigAward = 0;
          }
          if (play.seq === window.__bigSeq && window.__bigHeld) {
            play.awarded = window.__bigHeld;
            return JSON.stringify(msg);
          }
          return data;
        } catch {
          return data;
        }
      };
      const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");
      Object.defineProperty(WebSocket.prototype, "onmessage", {
        configurable: true,
        enumerable: desc.enumerable,
        get() { return desc.get.call(this); },
        set(fn) { desc.set.call(this, (event) => fn({ data: rewrite(event.data) })); },
      });
    });
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
    if (await page.locator("[data-screen=splash]").count()) await page.locator("[data-screen=splash]").click();
    await page.locator(".arcade-name input").fill(`fold-${hand}`);
    if (await page.locator("[data-action=age-13]").count()) await page.locator("[data-action=age-13]").click();
    await page.locator("[data-action=solo]").click();
    await page.locator("[data-screen=mode] button", { hasText: /^4$/ }).click();
    await page.locator("[data-action=start-solo]").click();
    await page.waitForSelector(".token-slot", { timeout: 25_000 });
    for (const score of [20, 25, 30]) {
      await page.evaluate((next) => { window.__bigAward = next; window.__bigHeld = 0; }, score);
      let shown = false;
      for (let watch = 0; watch < 40 && !shown; watch += 1) {
        shown = await page.evaluate((next) => {
          const title = document.querySelector(`[data-uhoh="title"][data-awarded="${next}"]`);
          const video = document.querySelector("[data-uhoh=blast-video]");
          return Boolean(title) && video instanceof HTMLVideoElement && video.currentTime > 0.04;
        }, score);
        if (shown) break;
        await page.evaluate(() => {
          if (!window.__bigAward) return;
          document.querySelector(".hint-dismiss")?.click();
          const playable = document.querySelector(".hand-tile[data-playable=true]");
          const selected = document.querySelector(".hand-tile.selected");
          if (!selected && playable instanceof HTMLElement) playable.click();
          else {
            const hot = document.querySelector("[data-end-id][data-hot=true]");
            if (hot instanceof HTMLElement) hot.click();
            else if (playable instanceof HTMLElement) playable.click();
            else document.querySelector("[data-action=draw], [data-action=knock], [data-action=continue]")?.click();
          }
        });
        await page.waitForTimeout(150);
      }
      if (!shown) throw new Error(`Fold cover hand ${hand} never showed +${score}`);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(200);
      await page.setViewportSize({ width: 344, height: 882 });
      await page.waitForTimeout(400);
      const snap = await page.evaluate(() => ({
        slots: document.querySelectorAll("[data-token-slot]").length,
        text: (document.body.innerText || "").replace(/\s+/g, " ").trim().slice(0, 80),
      }));
      if (snap.slots < 4) {
        throw new Error(`Fold cover hand ${hand} lost its seats during +${score}: ${JSON.stringify(snap)}`);
      }
      notes.push(`hand ${hand} +${score} slots ${snap.slots}`);
      await page.waitForFunction(() => !document.querySelector("[data-uhoh=title]"), { timeout: 5000 }).catch(() => undefined);
    }
    const noisy = errors.filter((line) => /185|Maximum update depth/i.test(line));
    if (noisy.length > 0) throw new Error(`Fold cover hand ${hand} hit the update loop: ${noisy[0]}`);
    await page.close();
  }
  return `fold cover loop ${notes.join(", ")}`;
}

async function checkBigScores(browser, origin, outDir) {
  const notes = [];
  const pageErrors = [];
  const installRewrite = async (page) => page.addInitScript(() => {
    const rewrite = (data) => {
      if (typeof data !== "string" || !data.includes('"lastPlay"')) return data;
      try {
        const msg = JSON.parse(data);
        const play = msg.view && msg.view.lastPlay;
        if (!play || !play.tileId) return data;
        const award = window.__bigAward;
        if (award && play.seq !== window.__bigSeq) {
          window.__bigSeq = play.seq;
          window.__bigHeld = award;
          window.__bigAward = 0;
        }
        if (play.seq === window.__bigSeq && window.__bigHeld) {
          play.awarded = window.__bigHeld;
          const scorer = (msg.view.players || []).find((player) => player.id === play.playerId);
          if (scorer && window.__bigFx) scorer.effectId = window.__bigFx;
          window.__seenAwards = (window.__seenAwards || []).concat(play.awarded).slice(-6);
          return JSON.stringify(msg);
        }
        return data;
      } catch {
        return data;
      }
    };
    const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");
    Object.defineProperty(WebSocket.prototype, "onmessage", {
      configurable: true,
      enumerable: desc.enumerable,
      get() { return desc.get.call(this); },
      set(fn) {
        desc.set.call(this, (event) => fn({ data: rewrite(event.data) }));
      },
    });
  });
  const passes = Math.max(1, Number(process.env.SOAK_PASSES) || 1);
  const only = (process.env.SOAK_VIEWPORTS || "").split(",").map((name) => name.trim()).filter(Boolean);
  const sizes = only.length > 0 ? BIG_SCORE_SIZES.filter((size) => only.includes(size.name)) : BIG_SCORE_SIZES;
  if (sizes.length === 0) throw new Error(`SOAK_VIEWPORTS matched nothing: ${only.join(", ")}`);
  for (let pass = 0; pass < passes; pass += 1) {
  for (const size of sizes) {
    const onlyFx = (process.env.SOAK_EFFECTS || "").split(",").map((name) => name.trim()).filter(Boolean);
    const effects = onlyFx.length > 0 ? onlyFx : ["glass", "fire", "lightning", "money", "confetti", "tumble", "quake", "trophy", "fireworks", "legend", "explosion"];
    for (const fx of effects) {
      const page = await browser.newPage({ viewport: { width: size.width, height: size.height } });
      page.on("pageerror", (error) => pageErrors.push(String(error)));
      page.on("console", (message) => {
        if (message.type() === "error") pageErrors.push(message.text());
      });
      await installRewrite(page);
      await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.locator("[data-screen=splash], .arcade-home .arcade-name input").first().waitFor({ timeout: 15_000 });
      if (await page.locator("[data-screen=splash]").count()) await page.locator("[data-screen=splash]").click();
      await page.locator(".arcade-name input").fill(`soak-${fx}`);
      if (await page.locator("[data-action=age-13]").count()) await page.locator("[data-action=age-13]").click();
      await page.locator("[data-action=solo]").click();
      await page.locator("[data-screen=mode] button", { hasText: /^2$/ }).click();
      await page.locator("[data-action=start-solo]").click();
      await page.waitForSelector(".hand-tile", { timeout: 25_000 });
      await settleCamera(page);
    const scores = fx === "glass" || fx === "lightning" || fx === "explosion" ? [20, 25, 30] : [20, 25];
    for (const score of scores) {
      await page.evaluate(({ next, effect }) => { window.__bigAward = next; window.__bigFx = effect; window.__bigHeld = 0; window.__momentLog = []; window.__holdMoment = true; }, { next: score, effect: fx });
      let shown = null;
      let lastProbe = null;
      let seenProbe = null;
      // A play can land on the last look, with the clip mounted and currentTime
      // still 0. Those extra looks are for the clock, not another tile.
      let extra = 0;
      for (let watch = 0; watch < 40 + extra && !shown; watch += 1) {
        const armed = await page.evaluate(() => Boolean(window.__bigAward));
        if (armed) {
          await page.evaluate(() => {
            document.querySelector(".hint-dismiss")?.click();
            const playable = document.querySelector(".hand-tile[data-playable=true]");
            const selected = document.querySelector(".hand-tile.selected");
            if (!selected && playable instanceof HTMLElement) playable.click();
            else {
              const hot = document.querySelector("[data-end-id][data-hot=true]");
              if (hot instanceof HTMLElement) hot.click();
              else if (playable instanceof HTMLElement) playable.click();
              else {
                const draw = document.querySelector("[data-action=draw], [data-action=knock], [data-action=continue]");
                if (draw instanceof HTMLElement) draw.click();
              }
            }
          });
        }
        lastProbe = await page.evaluate((next) => {
          const title = document.querySelector(`[data-uhoh="title"][data-awarded="${next}"]`);
          const video = document.querySelector("[data-uhoh=blast-video]");
          const shatter = document.querySelector("[data-uhoh=shatter]");
          const time = video instanceof HTMLVideoElement ? video.currentTime : 0;
          const played = time > 0.04;
          const felt = document.querySelector(".table-scroll");
          const snap = { moment: felt?.getAttribute("data-moment") || "", award: felt?.getAttribute("data-live-award") || "", phase: document.documentElement.dataset.uhohPhase || "", time: Number(time.toFixed(2)) };
          window.__momentLog = (window.__momentLog || []).concat(snap).slice(-8);
          if (!title || (!played && !shatter)) {
            return { ok: false, award: window.__bigAward, held: window.__bigHeld, seq: window.__bigSeq, seen: window.__seenAwards || [], glass: Boolean(shatter), video: Boolean(video), time: snap.time, phase: snap.phase, titles: [...document.querySelectorAll("[data-uhoh=title]")].map((node) => node.getAttribute("data-awarded")), moment: snap.moment, liveAward: snap.award, log: window.__momentLog, anchor: felt?.getAttribute("data-anchor") || "", lastTile: felt?.getAttribute("data-last-tile") || "", tiles: document.querySelectorAll("[data-board-tile]").length };
          }
          const opacity = Number(getComputedStyle(title).opacity);
          const box = title.getBoundingClientRect();
          const hits = [...document.querySelectorAll("[data-board-tile], .edge-badge, .seat-chip")].filter((node) => {
            const other = node.getBoundingClientRect();
            if (other.width < 2 || other.height < 2) return false;
            return box.left < other.right - 2 && box.right > other.left + 2 && box.top < other.bottom - 2 && box.bottom > other.top + 2;
          }).map((node) => node.getAttribute("data-board-tile") || node.className);
          const z = Number(getComputedStyle(title).zIndex);
          const blast = document.querySelector("[data-uhoh=blast]");
          const tap = blast ? getComputedStyle(blast).pointerEvents : "none";
          // The clip is on screen immediately. The "+N" fades in on the
          // moment's own timing, and a later real play may replace it.
          const titleUp = opacity >= 0.5 || (played && box.width >= 40);
          const clear = opacity < 0.5 || hits.length === 0;
          return { ok: played && titleUp && clear && z >= 80 && box.width >= 40 && tap === "none", opacity, z, hits, time: snap.time, tap, w: Math.round(box.width), h: Math.round(box.height) };
        }, score);
        if (lastProbe && (lastProbe.titles?.length || lastProbe.glass || lastProbe.video || lastProbe.moment)) seenProbe = lastProbe;
        const waitingOnClock = Boolean(
          lastProbe && lastProbe.ok === false && lastProbe.video && (lastProbe.titles?.length ?? 0) > 0 && lastProbe.time < 0.05 && !lastProbe.glass,
        );
        if (waitingOnClock && extra < 12) extra += 1;
        if (lastProbe && lastProbe.ok) shown = lastProbe;
        else await page.waitForTimeout(waitingOnClock ? 100 : 200);
      }
      if (!shown) {
        const waiting = Boolean(seenProbe && seenProbe.video && (seenProbe.titles?.length ?? 0) > 0 && seenProbe.time < 0.05);
        const reason = waiting
          ? "clip was on screen but had not started"
          : seenProbe?.hits?.length
            ? "score is covering a tile"
            : "animation is hidden or covering a tile";
        throw new Error(`The ${fx} ${score} ${reason} at ${size.name}: ${JSON.stringify(seenProbe || lastProbe)}`);
      }
      await page.evaluate(() => {
        const video = document.querySelector("[data-uhoh=blast-video]");
        const blast = document.querySelector("[data-uhoh=blast]");
        if (!(video instanceof HTMLVideoElement)) return Promise.resolve();
        // Legend holds on the crest after the burst. The still is that hold, not the 1.2s mark.
        const mid = blast?.getAttribute("data-fx") === "legend" ? 1.35 : 0.45;
        const seek = video.currentTime < mid - 0.05
          ? new Promise((resolve) => {
              const done = () => {
                video.removeEventListener("seeked", done);
                resolve();
              };
              video.addEventListener("seeked", done);
              video.currentTime = mid;
            })
          : Promise.resolve();
        return seek.then(() => {
          video.pause();
        });
      });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (!process.env.SOAK_PASSES && score === 20 && (size.name === "390x844" || size.name === "904x1060" || fx === "legend")) {
        const label = size.name.split("x")[0];
        const shot = fx === "quake" ? "earthquake" : fx;
        // The clip fades itself out on a 1.2s clock. Hold it open for this still,
        // taken before the pixel checks, so the picture is the middle of the burst.
        await page.screenshot({
          path: path.join(artifactDir(), `fx-${shot}-${label}.png`),
          style: "[data-uhoh=blast]{animation:none !important;opacity:1 !important}",
        });
      }
      const shots = await blastShots(page);
      if (!shots.ok) throw new Error(`The ${fx} clip draws a square on the felt at ${size.name}: ${JSON.stringify(shots)}`);
      const hand = await handStill(page, shots);
      if (!hand.ok) throw new Error(`The ${fx} clip covers the hand at ${size.name}: ${JSON.stringify(hand)}`);
      const seam = await feltSeam(page, shots);
      if (!seam.ok) throw new Error(`The ${fx} clip draws a square on the felt at ${size.name}: ${JSON.stringify(seam)}`);
      notes.push(`${size.name} ${fx} +${score}`);
      await page.evaluate(() => { window.__holdMoment = false; });
      await page.waitForFunction(() => !document.querySelector("[data-uhoh=title]"), { timeout: 5000 }).catch(() => undefined);
    }
      await page.close();
    }
  }
  }
  const noisy = pageErrors.filter((line) => !/favicon|Failed to load resource|ResizeObserver loop/i.test(line));
  if (noisy.length > 0) throw new Error(`Console errors during 20+ scores: ${noisy.slice(0, 3).join(" | ")}`);
  return `big scores ${notes.join(", ")}`;
}

function rawRgb(file) {
  const result = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { maxBuffer: 16_000_000 });
  return result.stdout;
}

function videoBlackAt(buf, view, x, y) {
  if (!buf || x < 0 || y < 0 || x >= view.width || y >= view.height) return false;
  const index = (y * view.width + x) * 3;
  return buf[index] <= 18 && buf[index + 1] <= 18 && buf[index + 2] <= 18;
}

async function traySentinels(page) {
  return page.evaluate(() => {
    const tray = document.querySelector(".hand-tray");
    if (!tray) return [];
    const box = tray.getBoundingClientRect();
    const y = Math.round(box.bottom - 3);
    return [Math.round(box.left + 8), Math.round(box.right - 8)].map((x) => ({ x, y }));
  });
}

// Hiding the <video> with visibility leaves Chrome's overlay up for a frame.
// That frame is video-black (RGB 16) outside the round mask, so the hand and
// the felt look covered. The screenshot stylesheet removes the clip for that
// shot only, and a video-black tray corner means the overlay is still there.
async function captureBlast(page, file, { hide, sentinels }) {
  const view = page.viewportSize();
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (attempt > 0) await page.waitForTimeout(40);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: file, style: hide ? HIDE_BLAST : HIDE_CHROME });
    if (blankShot(file, view)) continue;
    const buf = rawRgb(file);
    if (sentinels.some((point) => videoBlackAt(buf, view, point.x, point.y))) continue;
    return true;
  }
  return false;
}

// Fire, glass, and the other heavy bursts shake .table-scroll for 400ms.
// The seam photos are taken while that shake is still running. The cloth
// moves between the hidden shot and the shown shot, so a sample on the
// steep edge of the felt reads a different green. The tray does not shake,
// which is why the outside pixel stays #2a2a2a. Screen blend cannot darken
// a channel, and the failing sample's red dropped, so that shift is the
// moving cloth, not a box painted by the clip. Hold the table still before
// measuring the rect and before either photo.
async function restTable(page) {
  await page.evaluate(() => {
    // The mask is a circle that is clear past 62% of the corner radius
    // (~0.44 of the box). A sample just past that fade is cloth the circle
    // does not paint. On a phone the box is wider than the felt, so the old
    // edge pair falls off the cloth, or onto the tray once the shake shifts
    // the box. The corner of the felt is still inside that box, which is
    // where a square edge would show.
    window.__clipSeamPoint = (blast, felt) => {
      const v = blast.getBoundingClientRect();
      const f = felt.getBoundingClientRect();
      const cx = (v.left + v.right) / 2;
      const cy = (v.top + v.bottom) / 2;
      const size = Math.max(v.width, v.height);
      // 62% of the corner radius is ~0.44 of the box. Stay just past that fade.
      const clear = size * 0.46;
      const onFelt = (point) => point.x > f.left + 4 && point.x < f.right - 4 && point.y > f.top + 4 && point.y < f.bottom - 4;
      const cloth = (point) => {
        const hit = document.elementFromPoint(point.x, point.y);
        if (!hit || !hit.closest(".table-scroll")) return false;
        if (hit.closest(".board-tile, .domino, .end-cap, .hand-tile, .edge, .cam-edge, .ghost-slot, .seat-chip, .talk-line")) return false;
        return true;
      };
      const midX = Math.min(f.right - 6, Math.max(f.left + 6, cx));
      const midY = Math.min(f.bottom - 6, Math.max(f.top + 6, cy));
      const pairs = [
        [{ x: v.left + 16, y: midY }, { x: v.left - 4, y: midY }],
        [{ x: v.right - 16, y: midY }, { x: v.right + 4, y: midY }],
        [{ x: midX, y: v.top + 16 }, { x: midX, y: v.top - 4 }],
        [{ x: midX, y: v.bottom - 16 }, { x: midX, y: v.bottom + 4 }],
      ];
      const found = pairs.find(([inside, outside]) => onFelt(inside) && onFelt(outside) && cloth(inside) && cloth(outside));
      if (found) return { inside: found[0], outside: found[1] };
      const xs = [f.left + 14, (f.left + f.right) / 2, f.right - 14];
      for (let y = f.top + 12; y < f.bottom - 12; y += 16) {
        for (const x of xs) {
          const point = { x, y };
          if (!onFelt(point) || !cloth(point)) continue;
          if (point.x <= v.left + 8 || point.x >= v.right - 8 || point.y <= v.top + 8 || point.y >= v.bottom - 8) continue;
          if (Math.hypot(point.x - cx, point.y - cy) <= clear) continue;
          return { inside: point, corner: true };
        }
      }
      return { covered: true };
    };
    if (document.getElementById("soak-rest-table")) return;
    const style = document.createElement("style");
    style.id = "soak-rest-table";
    style.textContent = ".table-scroll{animation:none !important;}";
    document.head.appendChild(style);
  });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function blastShots(page) {
  await restTable(page);
  const geometry = await page.evaluate(() => {
    const video = document.querySelector("[data-uhoh=blast-video]");
    const blast = document.querySelector("[data-uhoh=blast]");
    const felt = document.querySelector(".table-scroll");
    if (!(video instanceof HTMLVideoElement) || !(blast instanceof HTMLElement) || !felt) return null;
    const rects = [...document.querySelectorAll(".hand-tile .domino, .bone-pile")].map((node) => {
      const box = node.getBoundingClientRect();
      return { x: Math.round(box.left), y: Math.round(box.top), w: Math.round(box.width), h: Math.round(box.height) };
    }).filter((box) => box.w > 4 && box.h > 4);
    const tray = document.querySelector(".hand-tray");
    const trayBox = tray ? tray.getBoundingClientRect() : null;
    const sentinels = trayBox ? [Math.round(trayBox.left + 8), Math.round(trayBox.right - 8)].map((x) => ({ x, y: Math.round(trayBox.bottom - 3) })) : [];
    return { rects, sentinels, points: window.__clipSeamPoint(blast, felt) };
  });
  if (!geometry) return { ok: false, reason: "The filmed clip was gone." };
  const stamp = Date.now();
  const bare = path.join("/tmp", `blast-bare-${stamp}.png`);
  const live = path.join("/tmp", `blast-live-${stamp}.png`);
  if (!(await captureBlast(page, bare, { hide: true, sentinels: geometry.sentinels }))) return { ok: false, reason: "The hidden clip left a black ring." };
  if (!(await captureBlast(page, live, { hide: false, sentinels: geometry.sentinels }))) return { ok: false, reason: "The clip left a black ring on the hand." };
  return { ok: true, bare, live, rects: geometry.rects, points: geometry.points };
}

async function handStill(page, shots = null) {
  const pair = shots ?? await blastShots(page);
  if (!pair.ok) return pair;
  const rects = pair.rects ?? await page.evaluate(() => {
    return [...document.querySelectorAll(".hand-tile .domino, .bone-pile")].map((node) => {
      const box = node.getBoundingClientRect();
      return { x: Math.round(box.left), y: Math.round(box.top), w: Math.round(box.width), h: Math.round(box.height) };
    }).filter((box) => box.w > 4 && box.h > 4);
  });
  if (rects.length < 2) return { ok: false, reason: "The hand or the draw pile is missing." };
  const { bare, live } = pair;
  const view = page.viewportSize();
  const before = rawRgb(bare);
  const after = rawRgb(live);
  let delta = 0;
  let samples = 0;
  let covered = 0;
  for (const rect of rects) {
    for (let y = rect.y; y < rect.y + rect.h; y += 2) {
      if (y < 0 || y >= view.height) continue;
      for (let x = rect.x; x < rect.x + rect.w; x += 2) {
        if (x < 0 || x >= view.width) continue;
        const index = (y * view.width + x) * 3;
        const lift = Math.max(
          Math.abs(before[index] - after[index]),
          Math.abs(before[index + 1] - after[index + 1]),
          Math.abs(before[index + 2] - after[index + 2]),
        );
        samples += 1;
        if (lift > delta) delta = lift;
        if (lift > 24) covered += 1;
      }
    }
  }
  // The opaque disc covers a wide run of the hand. One pip shifting between
  // the two shots moves only a few samples.
  return { ok: covered < 80 && samples > 20, delta, covered, samples };
}

function blankShot(file, view) {
  const buf = rawRgb(file);
  if (!buf || buf.length < view.width * view.height * 3) return true;
  const spots = [[24, 24], [Math.floor(view.width / 2), 80], [40, view.height - 40]];
  let dark = 0;
  for (const [x, y] of spots) {
    const index = (y * view.width + x) * 3;
    if (buf[index] < 6 && buf[index + 1] < 6 && buf[index + 2] < 6) dark += 1;
  }
  return dark === spots.length;
}

async function feltSeam(page, shots = null) {
  await restTable(page);
  const readPoints = () => page.evaluate(() => {
    const video = document.querySelector("[data-uhoh=blast-video]");
    const blast = document.querySelector("[data-uhoh=blast]");
    const felt = document.querySelector(".table-scroll");
    if (!(video instanceof HTMLVideoElement) || !(blast instanceof HTMLElement) || !felt) return null;
    return window.__clipSeamPoint(blast, felt);
  });
  let points = shots?.points ?? await readPoints();
  if (!points) {
    await page.waitForTimeout(150);
    points = await readPoints();
  }
  if (!points) {
    const state = await page.evaluate(() => ({
      felt: Boolean(document.querySelector(".table-scroll")),
      shatter: Boolean(document.querySelector("[data-uhoh=shatter]")),
    }));
    if (!state.felt) return { ok: false, reason: "The felt is missing." };
    if (state.shatter) return { ok: false, reason: "The filmed clip fell back to canvas." };
    return { ok: false, reason: "The filmed clip was gone." };
  }
  if (points.covered) return { ok: true, covered: true };
  const pair = shots ?? await blastShots(page);
  if (!pair.ok) return pair;
  const { bare, live } = pair;
  const sides = points.outside ? ["inside", "outside"] : ["inside"];
  const deltas = sides.map((side) => {
    const point = points[side];
    const before = rgbAt(bare, point.x, point.y);
    const after = rgbAt(live, point.x, point.y);
    // The table is held still, so the cloth pixel should match. A square
    // either lifts a channel (screen blend) or replaces the cloth (a black
    // frame read as a box). Either one moves a channel by more than this.
    const delta = Math.max(
      Math.abs(after[0] - before[0]),
      Math.abs(after[1] - before[1]),
      Math.abs(after[2] - before[2]),
    );
    return { side, delta, before, after };
  });
  const delta = Math.max(...deltas.map((item) => item.delta));
  // A real square moves the cloth by well more than this. With the shake
  // frozen, a one-pixel camera slip stays under it.
  return { ok: delta <= 8, delta, deltas, points };
}

function rgbAt(file, x, y) {
  const result = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-vf", `crop=1:1:${Math.max(0, Math.floor(x))}:${Math.max(0, Math.floor(y))}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { maxBuffer: 64 });
  const buf = result.stdout;
  if (!buf || buf.length < 3) return [0, 0, 0];
  return [buf[0], buf[1], buf[2]];
}

async function uiSmoke(origin, outDir = "soak-reports") {
  let chromium;
  try {
    const imported = await import("playwright-core");
    chromium = imported.chromium ?? imported.default?.chromium;
  } catch {
    chromium = null;
  }
  if (!chromium) throw new Error("Playwright is not installed. npm install --no-save playwright-core, or pass --no-ui.");
  const chrome = [process.env.CHROME_PATH, "/opt/google/chrome/chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(
    (candidate) => candidate && existsSync(candidate),
  );
  if (!chrome) throw new Error("Chrome was not found. Set CHROME_PATH, or pass --no-ui.");
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const errors = [];
  try {
    if (process.env.SOAK_FX_ONLY === "1") {
      const bigScores = await checkBigScores(browser, origin, outDir);
      return { ok: true, skipped: false, summary: bigScores };
    }
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.addInitScript(() => {
      localStorage.clear();
      sessionStorage.clear();
      window.__errs = [];
      window.addEventListener("error", (event) => window.__errs.push(String(event.message)));
    });
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const slotNotes = [];
    for (const count of [2, 3]) {
      await openComputerTable(page, origin, count);
      slotNotes.push(await checkTokenSlots(page, outDir, `${count} players`, { full: true }));
    }
    await openComputerTable(page, origin, 4);
    slotNotes.push(await checkTokenSlots(page, outDir, "4 players", { full: true }));
    // The human holds the opening tile about a third of the time. The felt stays empty until that tile is played.
    const ready = page.locator(
      ".table-scroll [data-board-tile], .hand-tile[data-playable=true], [data-action=draw], [data-action=knock]",
    );
    await ready.first().waitFor({ timeout: 25_000 });
    if ((await page.locator(".table-scroll [data-board-tile]").count()) === 0) await takeUiTurn(page);
    await page.waitForSelector(".table-scroll [data-board-tile]", { timeout: 25_000 });
    const pop = await probeWinnerPop(page);
    if (!pop.ok) {
      const saved = await saveUiFailure(page, outDir, pop);
      throw new Error(`${pop.reason} Screenshot: ${saved.shot} Details: ${saved.dump}`);
    }
    const tally = await page.evaluate(auditGameTally);
    if (!tally.ok) {
      const saved = await saveUiFailure(page, outDir, tally);
      throw new Error(`${tally.reason} Screenshot: ${saved.shot} Details: ${saved.dump}`);
    }
    for (let step = 0; step < 10; step += 1) {
      await takeUiTurn(page);
      await page.waitForTimeout(350);
    }
    // The new chain is on screen immediately, and the camera eases onto it for
    // 360ms. A landing hop can also carry the last tile onto a badge. Both are
    // gone once the picture settles, which is the frame this check is about.
    await settleCamera(page);
    const audit = await page.evaluate(auditTable);
    if (!audit.ok) {
      const saved = await saveUiFailure(page, outDir, audit);
      throw new Error(`${audit.reason} Screenshot: ${saved.shot} Details: ${saved.dump}`);
    }
    await page.setViewportSize({ width: 344, height: 882 });
    await settleCamera(page);
    const cover = await page.evaluate(auditTable);
    if (!cover.ok) {
      const saved = await saveUiFailure(page, outDir, cover);
      throw new Error(`Fold cover: ${cover.reason} Screenshot: ${saved.shot} Details: ${saved.dump}`);
    }
    await page.setViewportSize({ width: FOLD_INNER.width, height: FOLD_INNER.height });
    await settleCamera(page);
    const inner = await page.evaluate(auditTable);
    if (!inner.ok) {
      const saved = await saveUiFailure(page, outDir, inner);
      const body = await page.evaluate(() => ({ text: (document.body?.innerText || "").slice(0, 180), errs: window.__errs || [] })).catch(() => ({}));
      throw new Error(`Fold inner: ${inner.reason} ${JSON.stringify(body)} page ${errors.slice(-3).join(" | ")} Screenshot: ${saved.shot} Details: ${saved.dump}`);
    }
    const playedSlots = await checkTokenSlots(page, outDir, "4 players after play");
    const foldCover = await stressFoldCover(browser, origin);
    const bigScores = await checkBigScores(browser, origin, outDir);
    const noisy = errors.filter((line) => !/favicon|Failed to load resource|ResizeObserver loop/i.test(line));
    if (noisy.length > 0) throw new Error(`Console errors: ${noisy.slice(0, 3).join(" | ")}`);
    return { ok: true, skipped: false, summary: `${slotNotes.join(" | ")}; ${pop.summary}; ${tally.summary}; ${audit.summary}; cover ${cover.summary}; inner ${inner.summary}; ${playedSlots}; ${foldCover}; ${bigScores}` };
  } finally {
    await browser.close();
  }
}

async function settleCamera(page) {
  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const moving = () => {
      const nodes = document.querySelectorAll(".board-scaler, .board-stage, .board-tile, .table-scroll");
      for (const node of nodes) {
        for (const anim of node.getAnimations()) {
          const iterations = anim.effect?.getComputedTiming?.().iterations ?? 1;
          if (anim.playState === "running" && iterations !== Infinity) return true;
        }
      }
      return false;
    };
    const started = performance.now();
    while (performance.now() - started < 2500) {
      if (!moving()) {
        await sleep(60);
        if (!moving()) return;
      }
      await sleep(40);
    }
  });
}

async function saveUiFailure(page, outDir, audit) {
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const shot = path.join(outDir, `ui-overlap-${stamp}.png`);
  const dump = path.join(outDir, `ui-overlap-${stamp}.json`);
  await page.screenshot({ path: shot });
  writeFileSync(dump, JSON.stringify(audit, null, 2));
  return { shot, dump };
}

async function probeWinnerPop(page) {
  const control = ".hand-tile[data-playable=true], [data-action=draw], [data-action=knock], [data-action=continue]";
  const before = await page.locator(control).count();
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("uhoh-winner-pop", { detail: { kind: "game" } }));
  });
  const pop = page.locator("[data-winner-pop]");
  try {
    await pop.waitFor({ state: "attached", timeout: 2_000 });
  } catch {
    return { ok: false, reason: "The winner pop did not appear." };
  }
  // Game pop reaches its hold at 360ms and stays there until 1400ms.
  await page.waitForTimeout(480);
  const audit = await page.evaluate(auditWinnerPop);
  if (!audit.ok) return audit;
  try {
    await pop.waitFor({ state: "detached", timeout: 2_400 });
  } catch {
    return { ok: false, reason: "The winner pop stayed on screen and would block the next hand.", ...audit };
  }
  const after = await page.locator(control).count();
  if (before > 0 && after === 0) return { ok: false, reason: "The winner pop removed the turn control.", ...audit };
  return audit;
}

function auditGameTally() {
  const target = document.querySelector("[data-series-target]");
  const needed = Number(target?.getAttribute("data-series-target"));
  if (!needed) return { ok: false, reason: "The series target is not on screen." };
  const label = target.textContent ?? "";
  if (!label.includes(`to ${needed}`)) return { ok: false, reason: "The series target text does not match the count." };
  const chips = [...document.querySelectorAll(".seat-chip[data-player-id]")];
  if (chips.length < 2) return { ok: false, reason: "The game tally is missing a seat." };
  const counts = [];
  for (const chip of chips) {
    const mark = chip.querySelector("[data-games-won]");
    if (!mark) return { ok: false, reason: "A seat has no games tally." };
    const won = Number(mark.getAttribute("data-games-won"));
    const need = Number(mark.getAttribute("data-games-needed"));
    const text = (mark.textContent ?? "").replace(/\s+/g, "");
    if (need !== needed) return { ok: false, reason: "A seat's series target disagrees with the table." };
    if (text !== `${won}/${need}`) return { ok: false, reason: "The games label does not match the game-win count." };
    counts.push(won);
  }
  return { ok: true, summary: `games ${counts.join("-")} first to ${needed} on ${chips.length} seats` };
}

function auditWinnerPop() {
  const pop = document.querySelector("[data-winner-pop]");
  if (!pop) return { ok: false, reason: "The winner pop left before the hold could be measured." };
  const style = getComputedStyle(pop);
  if (style.pointerEvents !== "none") return { ok: false, reason: "The winner pop blocks taps." };
  const round = (value) => Math.round(value * 10) / 10;
  const plain = (box) => ({
    left: round(box.left),
    top: round(box.top),
    right: round(box.right),
    bottom: round(box.bottom),
    width: round(box.width),
    height: round(box.height),
  });
  const union = (a, b) => ({
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  });
  let box = pop.getBoundingClientRect();
  for (const extra of pop.querySelectorAll(".avatar-pose, .avatar-frame")) {
    const part = extra.getBoundingClientRect();
    if (part.width > 2 && part.height > 2) box = union(box, part);
  }
  box = { ...box, width: box.right - box.left, height: box.bottom - box.top };
  const overlaps = (a, b) => a.left < b.right - 0.6 && a.right > b.left + 0.6 && a.top < b.bottom - 0.6 && a.bottom > b.top + 0.6;
  const hits = [];
  for (const node of document.querySelectorAll(
    "[data-board-tile], .hand-tile, .edge-badge, .seat-chip, .edge-slivers, .hand-tray, .playbar",
  )) {
    if (node.closest(".winner-pop")) continue;
    const other = node.getBoundingClientRect();
    if (other.width < 2 || other.height < 2) continue;
    if (!overlaps(box, other)) continue;
    const tile = node.getAttribute("data-board-tile");
    const classes = typeof node.className === "string" ? node.className : "";
    hits.push(tile ? `tile ${tile}` : classes || node.tagName);
  }
  if (hits.length > 0) {
    return {
      ok: false,
      reason: "The winner pop covers a tile, the rack, or a badge.",
      hits: hits.slice(0, 8),
      pop: plain(box),
    };
  }
  const tile = document.querySelector(".table-scroll [data-board-tile]");
  if (tile) {
    const tileBox = tile.getBoundingClientRect();
    const hit = document.elementFromPoint(tileBox.left + tileBox.width / 2, tileBox.top + tileBox.height / 2);
    if (hit && pop.contains(hit)) return { ok: false, reason: "The winner pop blocks a board tile.", pop: plain(box) };
  }
  return {
    ok: true,
    summary: `winner pop ${Math.round(box.width)}x${Math.round(box.height)} clear of tiles`,
  };
}

function auditTable() {
  const felt = document.querySelector(".table-scroll");
  if (!felt) return { ok: false, reason: "The table is not on screen." };
  const round = (value) => Math.round(value * 10) / 10;
  const plain = (box) => ({
    left: round(box.left),
    top: round(box.top),
    right: round(box.right),
    bottom: round(box.bottom),
    width: round(box.width),
    height: round(box.height),
  });
  const camera = {};
  for (const name of felt.getAttributeNames()) {
    if (name.startsWith("data-")) camera[name] = felt.getAttribute(name);
  }
  const scaler = felt.querySelector(".board-scaler");
  const stage = felt.querySelector(".board-stage");
  const motion = {
    camera: felt.getAttribute("data-camera"),
    running: [...felt.querySelectorAll(".board-scaler, .board-stage, .board-tile")].some((node) =>
      node.getAnimations().some((anim) => {
        const iterations = anim.effect?.getComputedTiming?.().iterations ?? 1;
        return anim.playState === "running" && iterations !== Infinity;
      }),
    ),
    scaler: scaler ? getComputedStyle(scaler).transform : null,
    stage: stage ? getComputedStyle(stage).transform : null,
  };
  const safe = felt.getBoundingClientRect();
  const tiles = [...felt.querySelectorAll("[data-board-tile]")];
  const evidence = { felt: plain(safe), camera, motion, tiles: tiles.length };
  if (tiles.length === 0) return { ok: false, reason: "No board tiles to measure.", ...evidence };
  const zones = [...document.querySelectorAll(".edge-badge, .edge-slivers, .playbar, .hand-tray, .seat-pips")].map((node) => {
    const edge = node.closest("[data-edge]")?.getAttribute("data-edge") ?? "";
    const classes = typeof node.className === "string" ? node.className : "";
    return { selector: [edge && `edge-${edge}`, classes].filter(Boolean).join(" "), box: node.getBoundingClientRect() };
  });
  const overlaps = (a, b) => a.left < b.right - 0.6 && a.right > b.left + 0.6 && a.top < b.bottom - 0.6 && a.bottom > b.top + 0.6;
  for (const tile of tiles) {
    const box = tile.getBoundingClientRect();
    const tileId = tile.getAttribute("data-board-tile");
    const inside =
      box.left >= safe.left - 0.6 && box.top >= safe.top - 0.6 && box.right <= safe.right + 0.6 && box.bottom <= safe.bottom + 0.6;
    if (!inside) {
      return { ok: false, reason: "A tile sits outside the felt.", tile: { id: tileId, rect: plain(box) }, ...evidence };
    }
    const hit = zones.find((zone) => overlaps(box, zone.box));
    if (hit) {
      return {
        ok: false,
        reason: "A tile sits under a seat badge or the rack.",
        tile: { id: tileId, rect: plain(box) },
        zone: { selector: hit.selector, rect: plain(hit.box) },
        zones: zones.map((zone) => ({ selector: zone.selector, rect: plain(zone.box) })),
        ...evidence,
      };
    }
  }
  const rail = document.querySelector(".edge-top");
  const badge = rail?.querySelector(".edge-badge");
  if (!badge) return { ok: false, reason: "The top seat is missing, so the talk line was not checked.", ...evidence };
  const bubble = document.createElement("p");
  bubble.className = "talk-line";
  bubble.textContent = "Boneyard called. They want their luck back.";
  badge.appendChild(bubble);
  const bubbleBox = bubble.getBoundingClientRect();
  const badgeBox = badge.getBoundingClientRect();
  const onTile = tiles.some((tile) => overlaps(bubbleBox, tile.getBoundingClientRect()));
  const inBadge =
    bubbleBox.left >= badgeBox.left - 1 &&
    bubbleBox.right <= badgeBox.right + 1 &&
    bubbleBox.top >= badgeBox.top - 1 &&
    bubbleBox.bottom <= badgeBox.bottom + 1;
  bubble.remove();
  if (!inBadge || onTile) {
    return {
      ok: false,
      reason: "The talk line covers a board tile.",
      bubble: plain(bubbleBox),
      badge: plain(badgeBox),
      ...evidence,
    };
  }
  const tokens = [...document.querySelectorAll("[data-control='token']")];
  const turnChip = document.querySelector(".seat-chip.turn");
  if (document.querySelector(".bot-mark")) {
    return { ok: false, reason: "A seat still wears a second domino.", ...evidence };
  }
  if (tokens.length > 1) {
    return { ok: false, reason: "The table should show at most one control token.", count: tokens.length, ...evidence };
  }
  if (turnChip && !document.querySelector("[data-turn-pill]")) {
    return { ok: false, reason: "Whose turn it is should be the turn pill.", ...evidence };
  }
  if (turnChip && !turnChip.querySelector(".timer-ring")) {
    return { ok: false, reason: "Whose turn it is should show the portrait countdown ring.", ...evidence };
  }
  if (tokens.length === 1) {
    const token = tokens[0];
    const holder = token.getAttribute("data-holder");
    const home = holder ? document.querySelector(`.seat-chip[data-player-id="${CSS.escape(holder)}"]`) : null;
    if (!home) {
      return { ok: false, reason: "The control token is not on a seated player.", holder, ...evidence };
    }
    const tokenBox = token.getBoundingClientRect();
    const covered = tiles.find((tile) => overlaps(tokenBox, tile.getBoundingClientRect()));
    const talkHit = [...document.querySelectorAll(".talk-line")].find((line) => overlaps(tokenBox, line.getBoundingClientRect()));
    const sliverHit = [...document.querySelectorAll(".sliver")].find((sliver) => overlaps(tokenBox, sliver.getBoundingClientRect()));
    if (covered || talkHit || sliverHit) {
      return {
        ok: false,
        reason: "The control marker covers a tile.",
        token: plain(tokenBox),
        tile: covered ? covered.getAttribute("data-board-tile") : null,
        ...evidence,
      };
    }
  }
  const eastStack = document.querySelector(".opponent-chip[data-edge='right']");
  if (eastStack) {
    const clipped = (node) => {
      if (!node || node.getClientRects().length === 0) return null;
      const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!text) return null;
      const box = node.getBoundingClientRect();
      if (box.width < 2) return null;
      const cut = node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1;
      const covered = overlaps(box, eastStack.getBoundingClientRect());
      if (!cut && !covered) return null;
      return { text, cut, covered, rect: plain(box) };
    };
    const turnClip = clipped(document.querySelector(".your-turn"));
    if (turnClip) {
      return { ok: false, reason: "The turn pill is truncated beside the east stack.", turn: turnClip, ...evidence };
    }
    const scoreClip = clipped(document.querySelector(".status-math"));
    if (scoreClip) {
      return { ok: false, reason: "The score line is truncated beside the east stack.", score: scoreClip, ...evidence };
    }
  }
  for (const bar of document.querySelectorAll(".edge-badge, .you-float .seat-chip")) {
    const box = bar.getBoundingClientRect();
    if (box.width < 2) continue;
    if (box.left < -1 || box.right > window.innerWidth + 1) {
      return { ok: false, reason: "A seat bar leaves the screen.", bar: plain(box), ...evidence };
    }
    const avatar = bar.querySelector(".avatar")?.getBoundingClientRect();
    const col = bar.querySelector(".game-col, .chip-text")?.getBoundingClientRect();
    const talk = bar.querySelector(".talk-line")?.getBoundingClientRect();
    if (!avatar || !col || avatar.width < 2 || col.width < 2) continue;
    const parts = [avatar, col, talk].filter((part) => part && part.width > 2);
    const content = Math.max(...parts.map((part) => part.right)) - Math.min(...parts.map((part) => part.left));
    if (box.width - content > 36) {
      return {
        ok: false,
        reason: "A seat bar sticks out past the score.",
        bar: plain(box),
        content: Math.round(content),
        ...evidence,
      };
    }
  }
  return { ok: true, summary: `${tiles.length} tiles inside the safe rect, talk clear of the chain, turn on the ring and pill` };
}

function openSocket(url, cookie) {
  const headers = { Cookie: cookie };
  // Node 22 has a global WebSocket that accepts a cookie header. Node 20 does not, so it uses `ws`.
  // SOAK_WS=ws forces that package on either runtime.
  const usePackage = process.env.SOAK_WS === "ws" || typeof WebSocket !== "function";
  if (usePackage) {
    return import("ws").then(
      ({ default: WS }) =>
        new Promise((resolve, reject) => {
          const sock = new WS(url, { headers });
          const fail = () => reject(new Error("The socket failed."));
          sock.once("open", () => resolve(adaptWs(sock)));
          sock.once("error", fail);
        }),
    );
  }
  return new Promise((resolve, reject) => {
    const sock = new WebSocket(url, { headers });
    sock.addEventListener("open", () => resolve(adaptGlobal(sock)), { once: true });
    sock.addEventListener("error", () => reject(new Error("The socket failed.")), { once: true });
  });
}

function adaptGlobal(sock) {
  return {
    send(text) {
      sock.send(text);
    },
    close() {
      sock.close();
    },
    on(type, fn) {
      if (type === "message") {
        sock.addEventListener("message", (event) => fn(typeof event.data === "string" ? event.data : String(event.data)));
      } else if (type === "close") {
        sock.addEventListener("close", (event) => fn({ code: event.code, reason: event.reason }));
      } else if (type === "error") {
        sock.addEventListener("error", () => fn({ code: "error" }));
      }
    },
  };
}

function adaptWs(sock) {
  return {
    send(text) {
      sock.send(text);
    },
    close() {
      sock.close();
    },
    on(type, fn) {
      sock.on(type, (data, reason) => {
        if (type === "message") fn(data.toString());
        else if (type === "close") fn({ code: data, reason: reason ? reason.toString() : "" });
        else fn(data);
      });
    },
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(argv) {
  const parsed = { url: "", matches: 8, seats: 4, noUi: false, uiOnly: false, stallMs: 20_000, out: "soak-reports", replay: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = argv[i + 1];
    if (token === "--no-ui") parsed.noUi = true;
    else if (token === "--ui-only") parsed.uiOnly = true;
    else if (token === "--url") parsed.url = next ?? "";
    else if (token === "--matches") parsed.matches = Number(next);
    else if (token === "--seats") parsed.seats = Number(next);
    else if (token === "--stall-ms") parsed.stallMs = Number(next);
    else if (token === "--out") parsed.out = next ?? parsed.out;
    else if (token === "--replay") parsed.replay = next ?? "";
    else continue;
    if (token !== "--no-ui" && token !== "--ui-only") i += 1;
  }
  if (!Number.isFinite(parsed.matches) || parsed.matches < 1) parsed.matches = 8;
  if (!Number.isFinite(parsed.seats)) parsed.seats = 4;
  if (!Number.isFinite(parsed.stallMs) || parsed.stallMs < 1000) parsed.stallMs = 20_000;
  return parsed;
}


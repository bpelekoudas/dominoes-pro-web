import { describe, expect, it } from "vitest";
import { handTally } from "./feel/tally.js";
import { scoreMathFlagOn, scoreMathOn, viewerTierId, visibleOpenEquation } from "./score-math.js";
import { shownTallyLines } from "./feel/tally.js";

const ABOVE = ["shuffler", "clacker", "hustler", "shark", "boss", "big-shot", "legend"] as const;

const domino = handTally({
  reason: "domino",
  pipCounts: { you: 0, rio: 12, sam: 9, jordan: 6 },
  winnerIds: ["you"],
  awards: { you: 25, rio: 0, sam: 0, jordan: 0 },
});

const locked = handTally({
  reason: "locked",
  pipCounts: { a: 18, b: 11, c: 7 },
  winnerIds: ["c"],
  awards: { a: 0, b: 0, c: 25 },
});

function tableView(viewerId: string, ranks: Record<string, string | null>) {
  return {
    yourId: viewerId,
    openEquation: "5 + 10 = 15",
    players: Object.entries(ranks).map(([id, tierId]) => ({
      id,
      isYou: id === viewerId,
      rank: tierId ? { tierId } : null,
    })),
  };
}

function shown(viewerId: string, ranks: Record<string, string | null>, flag: boolean) {
  const view = tableView(viewerId, ranks);
  const tier = viewerTierId(view);
  return {
    equation: visibleOpenEquation(view.openEquation, tier, flag),
    tally: shownTallyLines(domino, scoreMathOn(tier, flag)),
    locked: shownTallyLines(locked, scoreMathOn(tier, flag)),
  };
}

describe("score arithmetic by viewer tier", () => {
  it("shows the open-ends equation and the hand addition to a rookie", () => {
    const paint = shown("ada", { ada: "rookie", bo: "legend" }, true);
    expect(paint.equation).toBe("5+10=15");
    expect(paint.tally).toEqual(domino.lines);
    expect(paint.tally[0]).toBe("12 + 9 + 6");
    expect(paint.locked).toEqual(locked.lines);
    expect(paint.locked.some((line) => line.includes("+"))).toBe(true);
  });

  it("hides the arithmetic from shuffler and every tier above", () => {
    for (const tier of ABOVE) {
      const paint = shown("ada", { ada: tier, bo: "rookie" }, true);
      expect(paint.equation, tier).toBeNull();
      expect(paint.tally, tier).toEqual(["25"]);
      expect(paint.tally.join(" "), tier).not.toContain("+");
      expect(paint.locked.join(" "), tier).not.toContain("+");
      expect(paint.locked, tier).toContain("7 LOW HAND");
      expect(paint.locked, tier).toContain("25");
    }
  });

  it("treats a missing rank as rookie", () => {
    expect(scoreMathFlagOn(undefined)).toBe(true);
    expect(scoreMathFlagOn(false)).toBe(false);
    const guest = shown("ada", { ada: null, bo: "shark" }, true);
    expect(guest.equation).toBe("5+10=15");
    expect(viewerTierId(tableView("ada", { ada: null }))).toBeNull();
    expect(scoreMathOn(undefined, true)).toBe(true);
    expect(scoreMathOn("  ", true)).toBe(true);
    expect(scoreMathOn("Rookie", true)).toBe(true);
    expect(visibleOpenEquation(null, "rookie", true)).toBeNull();
    expect(visibleOpenEquation("", "rookie", true)).toBeNull();
  });

  it("hides the math for every tier when the master flag is off", () => {
    expect(shown("ada", { ada: "rookie", bo: "rookie" }, false).equation).toBeNull();
    expect(shown("ada", { ada: null }, false).equation).toBeNull();
    expect(shown("ada", { ada: "shuffler" }, false).equation).toBeNull();
    expect(shown("ada", { ada: "legend" }, false).tally).toEqual(["25"]);
    expect(scoreMathOn("rookie", false)).toBe(false);
  });

  it("uses the viewer's current tier at a mixed table, not anyone else's", () => {
    const ranks = { ada: "rookie", bo: "shuffler", cy: "legend" };
    const rookie = shown("ada", ranks, true);
    const shuffler = shown("bo", ranks, true);
    const legend = shown("cy", ranks, true);
    expect(rookie.equation).toBe("5+10=15");
    expect(rookie.tally).toEqual(["12 + 9 + 6", "27", "25"]);
    expect(shuffler.equation).toBeNull();
    expect(shuffler.tally).toEqual(["25"]);
    expect(legend.equation).toBeNull();
    expect(legend.tally).toEqual(["25"]);
    expect(tableView("ada", ranks).openEquation).toBe(tableView("bo", ranks).openEquation);
  });

  it("reads the live tier on the seat, not a peak stored beside it", () => {
    const stillRookie = {
      yourId: "you",
      players: [{ id: "you", isYou: true, rank: { tierId: "rookie", peakTierId: "hustler" } }],
    };
    const crossed = {
      yourId: "you",
      players: [{ id: "you", isYou: true, rank: { tierId: "shuffler", peakTierId: "shuffler" } }],
    };
    expect(viewerTierId(stillRookie)).toBe("rookie");
    expect(scoreMathOn(viewerTierId(stillRookie), true)).toBe(true);
    expect(scoreMathOn(viewerTierId(crossed), true)).toBe(false);
    const exact = handTally({
      reason: "domino",
      pipCounts: { you: 0, them: 10, other: 10 },
      winnerIds: ["you"],
      awards: { you: 20, them: 0, other: 0 },
    });
    expect(exact.lines).toEqual(["10 + 10", "20"]);
    expect(shownTallyLines(exact, false)).toEqual(["20"]);
  });
});

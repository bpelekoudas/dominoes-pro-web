/**
 * Honest end-of-hand math. The engine rounds one combined pot to the nearest 5,
 * and a locked tie splits only the other players' pips, then rounds each exact share the same way.
 * There is no partnership mode: the award sits on the winning player, or on
 * each tied player when a lock splits.
 */
export interface TallyPart {
  id: string;
  pips: number;
}

export interface HandTally {
  parts: TallyPart[];
  raw: number;
  awarded: number;
  equation: string;
  low: number | null;
  tied: boolean;
  lines: readonly string[];
}

export function handTally(input: {
  reason: "domino" | "locked" | "score";
  pipCounts: Record<string, number>;
  winnerIds: readonly string[];
  awards: Record<string, number>;
}): HandTally {
  const winners = new Set(input.winnerIds);
  // Seat order, so the line reads the way the hands were just shown.
  const everyone = Object.entries(input.pipCounts).map(([id, pips]) => ({ id, pips }));
  const parts = input.reason === "locked" ? everyone : everyone.filter((part) => !winners.has(part.id));
  const pot = input.reason === "locked"
    ? everyone.filter((part) => !winners.has(part.id)).reduce((sum, part) => sum + part.pips, 0)
    : parts.reduce((sum, part) => sum + part.pips, 0);
  const awarded = Object.values(input.awards).reduce((sum, value) => sum + (value > 0 ? value : 0), 0);
  const equation = (input.reason === "locked" ? everyone : parts).map((part) => String(part.pips)).join(" + ");
  const low = input.reason === "locked" ? Math.min(...everyone.map((part) => part.pips)) : null;
  const tied = input.winnerIds.length > 1;
  const lines: string[] = [];
  if (equation) lines.push(equation.replaceAll(" + ", " + "));
  if (input.reason === "locked" && low != null) lines.push(tied ? `${low} TIED` : `${low} LOW HAND`);
  else lines.push(String(pot));
  if (awarded !== pot) lines.push(String(awarded));
  return { parts, raw: pot, awarded, equation, low, tied, lines };
}

/**
 * What this viewer may read at the end of the hand.
 * Rookies get the addition and the raw sum. Everyone else keeps the award
 * and the low-hand or tie call, and loses the arithmetic.
 */
export function shownTallyLines(tally: HandTally, showEquation: boolean): readonly string[] {
  if (showEquation) return tally.lines;
  const award = String(tally.awarded);
  return tally.lines.filter((line) => line === award || line.includes("LOW HAND") || line.includes("TIED"));
}

/**
 * Score arithmetic is a Rookie aid. The global showScoreMath flag is the
 * master switch. When it is on, the addition still shows only to the viewer
 * whose current tier is Rookie. A missing rank counts as Rookie, which is
 * also every guest. Peak tier is not consulted.
 */

export function scoreMathFlagOn(flag: boolean | undefined): boolean {
  return flag !== false;
}

export function readScoreMathFlag(): boolean {
  if (typeof window === "undefined") return true;
  return scoreMathFlagOn(window.__UHOH__?.showScoreMath);
}

/** Current tier on this viewer's seat. Empty when the seat has no rank. */
export function viewerTierId(view: {
  yourId: string;
  players: ReadonlyArray<{ id: string; isYou: boolean; rank: { tierId: string } | null }>;
}): string | null {
  const you =
    view.players.find((player) => player.isYou) ??
    view.players.find((player) => player.id === view.yourId) ??
    null;
  const tier = you?.rank?.tierId?.trim() ?? "";
  return tier || null;
}

/**
 * Math shows only when the master flag is on and this viewer is still Rookie.
 * Anyone at Shuffler or above sees none. An unknown tier counts as Rookie.
 */
export function scoreMathOn(tierId: string | null | undefined, flag?: boolean): boolean {
  const enabled = scoreMathFlagOn(flag ?? readScoreMathFlag());
  if (!enabled) return false;
  const tier = tierId?.trim().toLowerCase() ?? "";
  return tier === "" || tier === "rookie";
}

/** The open-ends line, with spaces removed, or nothing for this viewer. */
export function visibleOpenEquation(
  equation: string | null | undefined,
  tierId: string | null | undefined,
  flag?: boolean,
): string | null {
  if (!scoreMathOn(tierId, flag)) return null;
  const text = equation?.replaceAll(" ", "").trim() ?? "";
  return text || null;
}

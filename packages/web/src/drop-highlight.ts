import { straightBox, type BoardLayout, type LayoutBox, type PlacedEnd, type PlacedTile } from "../../rules/src/layout.js";

/** Screen box. `left` and `top` are the outer edge. */
export interface PxBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Inner edge of the copper, in the same space as the boxes. */
export interface CopperBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface DropSeat {
  id: string;
  /** Where the next tile would sit if the felt were unbounded. */
  natural: PxBox;
  /** The open end this play extends, so a fallback stays beside that tile. */
  anchor: PxBox;
}

/** A highlight thinner than this is a sliver. The play-direction remainder can be this thin. */
const MIN_EDGE = 4;
/** Air between a highlight and a placed tile, and inside the copper. */
const GAP = 1;

function rightOf(box: PxBox): number {
  return box.left + box.width;
}

function bottomOf(box: PxBox): number {
  return box.top + box.height;
}

function areaOf(box: PxBox): number {
  return Math.max(0, box.width) * Math.max(0, box.height);
}

/** True when the boxes share more than `pad` pixels on both axes. */
export function boxesOverlapPx(a: PxBox, b: PxBox, pad = 0.6): boolean {
  return a.left < rightOf(b) - pad
    && rightOf(a) > b.left + pad
    && a.top < bottomOf(b) - pad
    && bottomOf(a) > b.top + pad;
}

function clipToBounds(box: PxBox, bounds: CopperBounds, inset: number): PxBox | null {
  const left = Math.max(box.left, bounds.left + inset);
  const top = Math.max(box.top, bounds.top + inset);
  const right = Math.min(rightOf(box), bounds.right - inset);
  const bottom = Math.min(bottomOf(box), bounds.bottom - inset);
  if (right - left < 1 || bottom - top < 1) return null;
  return { left, top, width: right - left, height: bottom - top };
}

function insideCopper(box: PxBox, bounds: CopperBounds): boolean {
  return box.left >= bounds.left - 0.4
    && box.top >= bounds.top - 0.4
    && rightOf(box) <= bounds.right + 0.4
    && bottomOf(box) <= bounds.bottom + 0.4;
}

/** Rectangles of `box` that sit fully outside `block`. */
function outsidePieces(box: PxBox, block: PxBox): PxBox[] {
  const pieces: PxBox[] = [];
  if (box.left < block.left) {
    pieces.push({ left: box.left, top: box.top, width: block.left - box.left, height: box.height });
  }
  const blockRight = rightOf(block);
  if (rightOf(box) > blockRight) {
    pieces.push({ left: blockRight, top: box.top, width: rightOf(box) - blockRight, height: box.height });
  }
  if (box.top < block.top) {
    pieces.push({ left: box.left, top: box.top, width: box.width, height: block.top - box.top });
  }
  const blockBottom = bottomOf(block);
  if (bottomOf(box) > blockBottom) {
    pieces.push({ left: box.left, top: blockBottom, width: box.width, height: bottomOf(box) - blockBottom });
  }
  return pieces.filter((piece) => piece.width >= 1 && piece.height >= 1);
}

function inflate(box: PxBox, pad: number): PxBox {
  return { left: box.left - pad, top: box.top - pad, width: box.width + pad * 2, height: box.height + pad * 2 };
}

/**
 * The largest piece of `box` that misses every tile.
 * Tiles are grown by `gap` so the highlight does not sit against a pip.
 */
function clearOfTiles(box: PxBox, tiles: readonly PxBox[], gap: number): PxBox | null {
  let current: PxBox | null = box;
  const blocks = tiles.map((tile) => inflate(tile, gap));
  for (let pass = 0; pass < blocks.length + 1 && current; pass += 1) {
    let next: PxBox = current;
    for (const block of blocks) {
      if (!boxesOverlapPx(next, block, 0)) continue;
      const pieces = outsidePieces(next, block);
      if (pieces.length === 0) return null;
      pieces.sort((a, b) => areaOf(b) - areaOf(a));
      next = pieces[0]!;
    }
    if (
      Math.abs(next.left - current.left) < 0.05
      && Math.abs(next.top - current.top) < 0.05
      && Math.abs(next.width - current.width) < 0.05
      && Math.abs(next.height - current.height) < 0.05
    ) {
      return next;
    }
    current = next;
  }
  return current;
}

type Side = "n" | "e" | "s" | "w";

function sideOf(anchor: PxBox, natural: PxBox): Side {
  const dx = natural.left + natural.width / 2 - (anchor.left + anchor.width / 2);
  const dy = natural.top + natural.height / 2 - (anchor.top + anchor.height / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "e" : "w";
  return dy >= 0 ? "s" : "n";
}

/**
 * Free rectangle on one side of the anchor, inside the copper, off every tile.
 * The long side follows the anchor. The depth stops at the first tile or the copper.
 */
function sidePocket(
  anchor: PxBox,
  side: Side,
  tiles: readonly PxBox[],
  bounds: CopperBounds,
  want: PxBox,
): PxBox | null {
  const horizontal = side === "e" || side === "w";
  const inner = {
    left: bounds.left + GAP,
    top: bounds.top + GAP,
    right: bounds.right - GAP,
    bottom: bounds.bottom - GAP,
  };
  const cross0 = horizontal ? anchor.top : anchor.left;
  const cross1 = horizontal ? bottomOf(anchor) : rightOf(anchor);
  let limit = side === "e" ? inner.right : side === "w" ? inner.left : side === "s" ? inner.bottom : inner.top;
  const edge = side === "e" ? rightOf(anchor) + GAP
    : side === "w" ? anchor.left - GAP
      : side === "s" ? bottomOf(anchor) + GAP
        : anchor.top - GAP;
  for (const tile of tiles) {
    const start = horizontal ? tile.top - GAP : tile.left - GAP;
    const end = horizontal ? bottomOf(tile) + GAP : rightOf(tile) + GAP;
    if (end <= cross0 + 0.5 || start >= cross1 - 0.5) continue;
    // Only a tile past this edge can close the pocket. The anchor itself sits behind it.
    if (side === "e" && tile.left > edge) limit = Math.min(limit, tile.left - GAP);
    else if (side === "w" && rightOf(tile) < edge) limit = Math.max(limit, rightOf(tile) + GAP);
    else if (side === "s" && tile.top > edge) limit = Math.min(limit, tile.top - GAP);
    else if (side === "n" && bottomOf(tile) < edge) limit = Math.max(limit, bottomOf(tile) + GAP);
  }
  const room = side === "w" || side === "n" ? edge - limit : limit - edge;
  if (room < MIN_EDGE) return null;
  const depth = Math.min(horizontal ? want.width : want.height, room);
  const wantCross = horizontal ? want.height : want.width;
  const mid = (cross0 + cross1) / 2;
  let c0 = Math.max(horizontal ? inner.top : inner.left, mid - wantCross / 2);
  let c1 = Math.min(horizontal ? inner.bottom : inner.right, mid + wantCross / 2);
  if (c1 - c0 < MIN_EDGE) return null;
  const box: PxBox = horizontal
    ? { left: side === "e" ? edge : edge - depth, top: c0, width: depth, height: c1 - c0 }
    : { left: c0, top: side === "s" ? edge : edge - depth, width: c1 - c0, height: depth };
  const cleared = clearOfTiles(box, tiles, 0);
  if (!cleared || cleared.width < MIN_EDGE || cleared.height < MIN_EDGE) return null;
  if (tiles.some((tile) => boxesOverlapPx(cleared, tile))) return null;
  return cleared;
}

function readable(box: PxBox | null): box is PxBox {
  return box != null && Math.min(box.width, box.height) >= MIN_EDGE;
}

function overlapsAny(box: PxBox, tiles: readonly PxBox[]): boolean {
  return tiles.some((tile) => boxesOverlapPx(box, tile));
}

/**
 * Park every drop highlight inside the copper, off placed tiles, and off
 * the other highlights.
 *
 * The camera fits the tiles that are already down. The next tile's box
 * therefore hangs past the copper on a full chain. Sliding that whole box
 * back inside lands it on the tile it was meant to sit beside. Clip to the
 * free part of the real slot instead, and only then look beside the end.
 */
export function seatDropHighlights(input: {
  seats: readonly DropSeat[];
  tiles: readonly PxBox[];
  bounds: CopperBounds;
}): Array<PxBox & { id: string }> {
  const seated: Array<PxBox & { id: string; anchor: PxBox }> = [];
  for (const seat of input.seats) {
    const obstacles = [...input.tiles, ...seated];
    let box = clipToBounds(seat.natural, input.bounds, GAP);
    if (box) box = clearOfTiles(box, obstacles, GAP);
    const blocked = readable(box) && overlapsAny(box, obstacles);
    if (!readable(box) || blocked) {
      const first = sideOf(seat.anchor, seat.natural);
      const order: Side[] = [first, ...(["n", "e", "s", "w"] as const).filter((side) => side !== first)];
      box = null;
      for (const side of order) {
        const pocket = sidePocket(seat.anchor, side, obstacles, input.bounds, seat.natural);
        if (!pocket) continue;
        box = pocket;
        if (side === first) break;
      }
    }
    if (!box) continue;
    const fitted = clipToBounds(box, input.bounds, 0);
    if (!fitted || !readable(fitted) || !insideCopper(fitted, input.bounds)) continue;
    if (obstacles.some((tile) => boxesOverlapPx(fitted, tile))) continue;
    seated.push({ id: seat.id, anchor: seat.anchor, ...fitted });
  }
  return seated.map(({ id, left, top, width, height }) => ({ id, left, top, width, height }));
}

function overlapsLayout(box: LayoutBox, tiles: readonly LayoutBox[]): boolean {
  return tiles.some((tile) =>
    box.x < tile.x + tile.w - 0.5
    && box.x + box.w > tile.x + 0.5
    && box.y < tile.y + tile.h - 0.5
    && box.y + box.h > tile.y + 0.5,
  );
}

function tipIsCrosswise(tip: PlacedTile): boolean {
  return tip.direction === "north" || tip.direction === "south" ? tip.w > tip.h : tip.h > tip.w;
}

/**
 * Layout box for the highlight on one open end.
 * A double keeps the straight join. Anything else uses the layout's own
 * preview, which is where the next tile actually lands. A straight guess
 * that covers a tile already down is not used.
 */
export function slotBoxForEnd(layout: BoardLayout, end: PlacedEnd, isDouble: boolean): LayoutBox {
  const tiles = layout.tiles;
  const tip = [...tiles].reverse().find((tile): tile is PlacedTile => tile.arm === end.id);
  const preview = layout.previews[end.id];
  if (!tip) {
    const center = tiles[0];
    if (!center) return end;
    if (preview && !overlapsLayout(preview, tiles)) return preview;
    const straight = straightBox(center, end.id, isDouble);
    if (!overlapsLayout(straight, tiles)) return straight;
    return preview ?? end;
  }
  if (isDouble || tipIsCrosswise(tip)) {
    const straight = straightBox(tip, tip.direction, isDouble);
    if (!overlapsLayout(straight, tiles)) return straight;
  }
  if (preview && !overlapsLayout(preview, tiles)) return preview;
  const straight = straightBox(tip, tip.direction, false);
  if (!overlapsLayout(straight, tiles)) return straight;
  return preview ?? end;
}

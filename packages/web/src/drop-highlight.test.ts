import { describe, expect, it } from "vitest";
import { emptyBoard, placeTile, type BoardState } from "../../rules/src/board.js";
import { tileById } from "../../rules/src/tiles.js";
import { layoutPinwheel } from "../../rules/src/pinwheel.js";
import {
  boardShift,
  chainViewShift,
  clampGhostToFelt,
  frameInsets,
  renderedTileRect,
  settledHandCamera,
} from "./board-scale.js";
import { boxesOverlapPx, seatDropHighlights, slotBoxForEnd, type PxBox } from "./drop-highlight.js";

function boardFrom(steps: ReadonlyArray<readonly [string, string]>): BoardState {
  let board = emptyBoard();
  for (const [end, id] of steps) board = placeTile(board, end, tileById(id));
  return board;
}

const LONG: ReadonlyArray<readonly [string, string]> = [
  ["lead", "6-6"], ["west", "1-6"], ["east", "2-6"], ["north", "3-6"], ["south", "4-6"],
  ["north", "0-3"], ["north", "0-1"], ["north", "1-2"], ["south", "0-4"], ["south", "0-2"], ["south", "2-3"],
  ["north", "2-4"], ["north", "4-4"], ["east", "2-2"], ["south", "1-3"], ["south", "1-1"],
  ["west", "1-4"], ["west", "3-4"], ["west", "3-5"], ["west", "0-5"], ["west", "0-6"], ["west", "5-6"], ["west", "1-5"],
];

const SPINNER: ReadonlyArray<readonly [string, string]> = [
  ["lead", "6-6"], ["west", "5-6"], ["east", "4-6"], ["north", "3-6"], ["south", "2-6"],
  ["west", "5-5"], ["east", "4-4"], ["north", "3-3"], ["south", "2-2"],
  ["west", "4-5"], ["east", "3-4"], ["north", "1-3"], ["south", "1-2"],
];

const CORNER: ReadonlyArray<readonly [string, string]> = [
  ["lead", "6-6"],
  ["west", "0-6"], ["west", "0-1"], ["west", "1-2"], ["west", "2-3"], ["west", "3-4"], ["west", "4-5"], ["west", "5-5"],
  ["east", "1-6"], ["east", "1-1"], ["east", "1-3"], ["east", "3-5"],
  ["north", "2-6"], ["north", "2-4"], ["north", "1-4"],
  ["south", "3-6"], ["south", "0-3"], ["south", "0-4"],
];

const FELTS = [
  { name: "390x844", w: 390, h: 558 },
  { name: "412x915", w: 412, h: 628 },
  { name: "344x882", w: 344, h: 596 },
  { name: "904x1080", w: 904, h: 820 },
] as const;

function project(felt: { w: number; h: number }, box: { x: number; y: number; w: number; h: number }, scale: number, shift: { x: number; y: number }): PxBox {
  const rect = renderedTileRect(felt, box, scale, shift);
  return { left: rect.left, top: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top };
}

function seatBoard(steps: ReadonlyArray<readonly [string, string]>, felt: { w: number; h: number }, isDouble: boolean) {
  const board = boardFrom(steps);
  const frame = frameInsets("TBL-013", felt);
  const cam = settledHandCamera({
    board,
    felt,
    screenWidth: felt.w,
    frame,
    keepOuts: [],
    previous: null,
    heldLimits: null,
    committed: null,
  });
  const shift = {
    x: chainViewShift(cam.layout.tiles, cam.scale).x + boardShift(cam.edge).x,
    y: chainViewShift(cam.layout.tiles, cam.scale).y + boardShift(cam.edge).y,
  };
  const tiles = cam.layout.tiles.map((tile) => project(felt, tile, cam.scale, shift));
  const bounds = {
    left: cam.edge.left,
    top: cam.edge.top,
    right: felt.w - cam.edge.right,
    bottom: felt.h - cam.edge.bottom,
  };
  const seats = cam.layout.ends.map((end) => {
    const natural = slotBoxForEnd(cam.layout, end, isDouble);
    return {
      id: end.id,
      natural: project(felt, natural, cam.scale, shift),
      anchor: project(felt, end, cam.scale, shift),
    };
  });
  return { seats, tiles, bounds, seated: seatDropHighlights({ seats, tiles, bounds }) };
}

describe("drop highlight seating", () => {
  it("clips a ghost that hangs past the copper instead of sliding it onto the tile", () => {
    const tile = { left: 100, top: 80, width: 40, height: 80 };
    const natural = { left: 142, top: 100, width: 80, height: 40 };
    const bounds = { left: 0, top: 0, right: 180, bottom: 400 };
    const slid = clampGhostToFelt(natural, bounds);
    expect(boxesOverlapPx(slid, tile)).toBe(true);
    const seated = seatDropHighlights({
      seats: [{ id: "east", natural, anchor: tile }],
      tiles: [tile],
      bounds,
    });
    expect(seated).toHaveLength(1);
    const box = seated[0]!;
    expect(box.left + box.width).toBeLessThanOrEqual(bounds.right);
    expect(box.left).toBeGreaterThan(tile.left + tile.width);
    expect(boxesOverlapPx(box, tile)).toBe(false);
  });

  it("keeps a clear highlight on its slot", () => {
    const natural = { left: 200, top: 160, width: 70, height: 36 };
    const anchor = { left: 120, top: 160, width: 70, height: 36 };
    const [box] = seatDropHighlights({
      seats: [{ id: "east", natural, anchor }],
      tiles: [anchor],
      bounds: { left: 0, top: 0, right: 400, bottom: 600 },
    });
    expect(box).toBeDefined();
    expect(Math.abs(box!.left - natural.left)).toBeLessThan(2);
    expect(Math.abs(box!.top - natural.top)).toBeLessThan(2);
    expect(boxesOverlapPx(box!, anchor)).toBe(false);
  });

  it("separates two highlights that would share one corner", () => {
    const west = { left: 40, top: 100, width: 36, height: 72 };
    const east = { left: 70, top: 100, width: 36, height: 72 };
    const seated = seatDropHighlights({
      seats: [
        { id: "west", natural: { left: 10, top: 80, width: 80, height: 40 }, anchor: west },
        { id: "east", natural: { left: 50, top: 80, width: 80, height: 40 }, anchor: east },
      ],
      tiles: [west, east],
      bounds: { left: 0, top: 0, right: 240, bottom: 320 },
    });
    expect(seated.length).toBe(2);
    expect(boxesOverlapPx(seated[0]!, seated[1]!)).toBe(false);
    for (const box of seated) {
      expect(boxesOverlapPx(box, west)).toBe(false);
      expect(boxesOverlapPx(box, east)).toBe(false);
    }
  });

  it("finds a free side when the natural slot is covered by a tile", () => {
    const tip = { left: 80, top: 80, width: 72, height: 36 };
    const blocker = { left: 154, top: 80, width: 72, height: 36 };
    const natural = { left: 150, top: 70, width: 72, height: 36 };
    const [box] = seatDropHighlights({
      seats: [{ id: "east", natural, anchor: tip }],
      tiles: [tip, blocker],
      bounds: { left: 0, top: 0, right: 400, bottom: 400 },
    });
    expect(box).toBeDefined();
    expect(boxesOverlapPx(box!, tip)).toBe(false);
    expect(boxesOverlapPx(box!, blocker)).toBe(false);
    expect(box!.left + box!.width).toBeLessThanOrEqual(400);
  });

  for (const felt of FELTS) {
    for (const [name, steps] of [["long", LONG], ["spinner", SPINNER], ["corner", CORNER]] as const) {
      for (const isDouble of [false, true]) {
        it(`seats ${name} ${isDouble ? "double" : "tile"} highlights on ${felt.name}`, () => {
          const { seated, tiles, bounds, seats } = seatBoard(steps, felt, isDouble);
          expect(seats.length).toBeGreaterThan(0);
          expect(seated.length).toBe(seats.length);
          for (const box of seated) {
            expect(box.left, box.id).toBeGreaterThanOrEqual(bounds.left - 0.5);
            expect(box.top, box.id).toBeGreaterThanOrEqual(bounds.top - 0.5);
            expect(box.left + box.width, box.id).toBeLessThanOrEqual(bounds.right + 0.5);
            expect(box.top + box.height, box.id).toBeLessThanOrEqual(bounds.bottom + 0.5);
            for (const tile of tiles) expect(boxesOverlapPx(box, tile), box.id).toBe(false);
          }
          for (let i = 0; i < seated.length; i += 1) {
            for (let j = i + 1; j < seated.length; j += 1) {
              expect(boxesOverlapPx(seated[i]!, seated[j]!), `${seated[i]!.id} ${seated[j]!.id}`).toBe(false);
            }
          }
        });
      }
    }
  }
});

import { expect, test } from "vitest";
import {
  kitCountError,
  kitCountsOpen,
  kitsDistributed,
} from "../src/data/kit-counts";

test("kits distributed is the difference, and unknown until both counts are in", () => {
  expect(kitsDistributed({ kitsStart: 20, kitsLeft: 14 })).toBe(6);
  expect(kitsDistributed({ kitsStart: 20, kitsLeft: 20 })).toBe(0);
  expect(kitsDistributed({ kitsStart: 5, kitsLeft: 0 })).toBe(5);
  expect(kitsDistributed({ kitsStart: 20, kitsLeft: null })).toBeNull();
  expect(kitsDistributed({ kitsStart: null, kitsLeft: null })).toBeNull();
});

test("kits left needs a start count that covers it", () => {
  expect(kitCountError({ kitsStart: 20, kitsLeft: 20 })).toBe("");
  expect(kitCountError({ kitsStart: null, kitsLeft: null })).toBe("");
  expect(kitCountError({ kitsStart: 20, kitsLeft: 21 })).not.toBe("");
  expect(kitCountError({ kitsStart: null, kitsLeft: 0 })).not.toBe("");
});

test("counting opens 12 hours before the start", () => {
  const hour = 3600000;
  expect(kitCountsOpen(13 * hour, 0)).toBe(false);
  expect(kitCountsOpen(12 * hour, 0)).toBe(true);
  expect(kitCountsOpen(-hour, 0)).toBe(true);
});

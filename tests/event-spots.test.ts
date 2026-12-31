import { expect, test } from "vitest";
import { emptySpots } from "../src/data/event-spots";

const patrol = {
  spots: 8,
  confirmed: 0,
  medicConfirmed: 0,
  minMedicSpots: 2,
};

test("empty spots split into open and still-reserved places", () => {
  expect(emptySpots(patrol)).toEqual({ open: 6, medic: 2 });
  expect(emptySpots({ ...patrol, minMedicSpots: 0 })).toEqual({
    open: 8,
    medic: 0,
  });
});

test("a booked medic fills their reserved place", () => {
  expect(emptySpots({ ...patrol, confirmed: 5, medicConfirmed: 1 })).toEqual({
    open: 2,
    medic: 1,
  });
});

test("empty spots never exceed what is left", () => {
  const none = { open: 0, medic: 0 };
  expect(emptySpots({ ...patrol, confirmed: 8 })).toEqual(none);
  expect(emptySpots({ ...patrol, confirmed: 9 })).toEqual(none);
  expect(emptySpots({ ...patrol, confirmed: 7 })).toEqual({
    open: 0,
    medic: 1,
  });
});

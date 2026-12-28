import { expect, test } from "vitest";
import { emptySpots } from "../src/data/event-spots";

const patrol = {
  spots: 8,
  confirmed: 0,
  medicConfirmed: 0,
  newVolunteerConfirmed: 0,
  includesOrientation: 0,
  minMedicSpots: 2,
  minNewVolunteerSpots: 2,
};

test("empty spots split into open and still-reserved places", () => {
  expect(emptySpots(patrol)).toEqual({ open: 6, medic: 2, newVolunteer: 0 });
  expect(emptySpots({ ...patrol, includesOrientation: 1 })).toEqual({
    open: 4,
    medic: 2,
    newVolunteer: 2,
  });
});

test("a booked medic or new volunteer fills their reserved place", () => {
  expect(
    emptySpots({
      ...patrol,
      includesOrientation: 1,
      confirmed: 5,
      medicConfirmed: 1,
      newVolunteerConfirmed: 3,
    }),
  ).toEqual({ open: 2, medic: 1, newVolunteer: 0 });
});

test("empty spots never exceed what is left", () => {
  const none = { open: 0, medic: 0, newVolunteer: 0 };
  expect(emptySpots({ ...patrol, confirmed: 8 })).toEqual(none);
  expect(emptySpots({ ...patrol, confirmed: 9 })).toEqual(none);
  expect(
    emptySpots({ ...patrol, includesOrientation: 1, confirmed: 7 }),
  ).toEqual({ open: 0, medic: 1, newVolunteer: 0 });
});

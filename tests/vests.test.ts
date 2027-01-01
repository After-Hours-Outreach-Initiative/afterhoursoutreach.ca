import { expect, test } from "vitest";
import { vestsToBring } from "../src/data/vests";

test("says how many vests to bring and when there aren't enough", () => {
  expect(vestsToBring(0, 0, 5)).toBe("No spare vests needed");
  expect(vestsToBring(1, 1, 5)).toBe("Bring 1 vest · 1 new volunteer");
  expect(vestsToBring(3, 2, 5)).toBe("Bring 3 vests · 2 new volunteers");
  expect(vestsToBring(5, 0, 5)).toBe("Bring 5 vests");
  expect(vestsToBring(6, 0, 5)).toBe("Bring 6 vests · Only 5 available");
});

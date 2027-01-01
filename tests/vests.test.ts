import { expect, test } from "vitest";
import { vestSummary } from "../src/data/vests";

test("says how many people have no vest, how many are spare and how many short", () => {
  expect(vestSummary(0, 4)).toBe("Everyone has a vest");
  expect(vestSummary(3, 4)).toBe("3 without a vest · 4 spare");
  expect(vestSummary(4, 4)).toBe("4 without a vest · 4 spare");
  expect(vestSummary(6, 4)).toBe("6 without a vest · 4 spare · 2 short");
});

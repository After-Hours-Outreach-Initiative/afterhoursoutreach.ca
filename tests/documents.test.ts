import { expect, test } from "vitest";
import { documentsFor } from "../src/data/documents";

const names = (viewer: Parameters<typeof documentsFor>[0]) =>
  documentsFor(viewer).flatMap(({ links }) => links.map(({ name }) => name));

test("only the accounts the folder is shared with see Receipts", () => {
  const shared = documentsFor({
    id: "wXvTXZXaOYAdOD9SlxZD1eoyNHNjEVmc",
    role: "organizer",
  })
    .flatMap(({ links }) => links)
    .find(({ name }) => name === "Receipts")!.viewers!;
  expect(shared).toHaveLength(2);
  for (const id of shared) {
    expect(names({ id, role: "organizer" })).toEqual([
      "Log an expense",
      "View all expenses",
      "Receipts",
    ]);
    expect(names({ id, role: "volunteer" })).toEqual([]);
  }
  expect(names({ id: "another-organizer", role: "organizer" })).toEqual([
    "Log an expense",
    "View all expenses",
  ]);
});

import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import {
  forgetUndoDraft,
  storedUndoDraft,
  storeUndoDraft,
} from "../src/scripts/undo-drafts";

let stored: Map<string, string>;
const draft = (place: string) => ({
  formId: "event-editor-1-save",
  values: [["meetingPoint", place]] as [string, string][],
});

beforeEach(() => {
  stored = new Map();
  vi.useFakeTimers();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a waiting edit's form outlives its page, until it is undone or made", () => {
  storeUndoDraft("first", draft("Library"));
  storeUndoDraft("second", draft("Park"));
  assert.deepEqual(storedUndoDraft("first")?.values, draft("Library").values);
  forgetUndoDraft("first");
  assert.equal(storedUndoDraft("first"), undefined);
  assert.equal(storedUndoDraft("second")?.formId, "event-editor-1-save");
  forgetUndoDraft("second");
  assert.equal(stored.size, 0);
});

test("a waiting edit's form outlasts its timer but is not kept for long", () => {
  storeUndoDraft("edit", draft("Library"));
  vi.advanceTimersByTime(6 * 60_000);
  assert.ok(storedUndoDraft("edit"));
  vi.advanceTimersByTime(5 * 60_000);
  assert.equal(storedUndoDraft("edit"), undefined);
});

test("blocked or damaged browser storage never stops an undo", () => {
  stored.set("aho:undo-drafts:v1", "not json");
  assert.equal(storedUndoDraft("edit"), undefined);
  vi.stubGlobal("sessionStorage", undefined);
  storeUndoDraft("edit", draft("Library"));
  assert.equal(storedUndoDraft("edit"), undefined);
  forgetUndoDraft("edit");
});

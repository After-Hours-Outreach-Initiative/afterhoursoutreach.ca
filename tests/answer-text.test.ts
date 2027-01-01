import assert from "node:assert/strict";
import { test } from "vitest";
import { answerGroups } from "../src/data/answer-merge";
import { applicationDraftAnswersSchema } from "../src/data/application-draft";
import { answerLabel, answerText } from "../src/data/answer-text";

test("every answer that can differ between devices has a readable label", () => {
  const fields = Object.keys(applicationDraftAnswersSchema.parse({}));
  for (const field of new Set([...fields, ...answerGroups.flat()]))
    // The legacy free-text certification has no control and is never edited.
    if (field !== "certification")
      assert.notEqual(answerLabel(field), field, field);
});

test("answers read as they do on the form, not as stored values", () => {
  assert.deepEqual(answerText("teams", ["outreach", "medic"]), [
    "Outreach",
    "Medic",
  ]);
  assert.deepEqual(answerText("training", ["none"]), ["No relevant training"]);
  assert.equal(answerText("teams", []), "None selected");
  assert.equal(answerText("phone", " 604-555-0122 "), "604-555-0122");
  assert.equal(answerText("pronouns", ""), "Not provided");
  assert.equal(answerText("pronouns", undefined), "Not provided");
});

test("dates are written out, including unfinished ones", () => {
  assert.equal(answerText("birthDate", "1991-05-23"), "May 23, 1991");
  assert.equal(answerText("birthDate", '["3","5","1991"]'), "May 3, 1991");
  assert.equal(answerText("birthDate", '["23","",""]'), "Day 23");
  assert.equal(answerText("birthDate", '["","4","19"]'), "Month 4, year 19");
  assert.equal(answerText("experience", "[sic]"), "[sic]");
});

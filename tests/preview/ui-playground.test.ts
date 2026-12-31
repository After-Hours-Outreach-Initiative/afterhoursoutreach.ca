import { test } from "vitest";
import { assertHostedUiPlaygroundAbsent } from "../helpers/ui-playground-hosted";
import { builtWorker } from "../helpers/built-worker";

test("Preview Worker excludes the local UI playground", async () => {
  await assertHostedUiPlaygroundAbsent(
    builtWorker("dist-preview/server/wrangler.json"),
  );
});

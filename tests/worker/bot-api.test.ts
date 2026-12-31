import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createTestHarness } from "wrangler";
import { createSignInOTP } from "../helpers/email-otp";

const secret = "bot-api-test-auth-secret-1234567890123456789";
const origin = "https://afterhoursoutreach.ca";
const guild = "100000000000000002";
const member = "200000000000000001";

async function start(APP_ENV: string) {
  const server = createTestHarness({
    workers: [
      {
        configPath: "dist/server/wrangler.json",
        vars: {
          APP_ENV,
          AUTH_BASE_URL: "https://afterhoursoutreach.ca",
          DISCORD_GUILD_ID: guild,
        },
        secrets: {
          BETTER_AUTH_SECRET: secret,
        },
      },
      {
        config: {
          name: "ahoi-bot",
          main: "tests/helpers/bot-caller.js",
          compatibility_date: "2026-10-01",
          services: [
            {
              binding: "SITE",
              service: "afterhoursoutreach-ca",
              entrypoint: "BotApi",
            },
          ],
        },
      },
    ],
  });
  await server.listen();
  const site = server.getWorker<Env>("afterhoursoutreach-ca");
  await site.applyD1Migrations("DB");
  const call = async (...request: unknown[]) =>
    (await (
      await server.getWorker("ahoi-bot").fetch("https://bot.test/", {
        method: "POST",
        body: JSON.stringify(request),
      })
    ).json()) as { value?: any; error?: string };
  return { server, site, call, DB: (await site.getEnv()).DB };
}

test("the built Worker exposes the bot contract over a service binding only", async () => {
  const { server, site, call, DB } = await start("production");
  try {
    assert.deepEqual(await call("getChannel"), { value: { patrols: [] } });
    const startsAt = Date.now() + 24 * 60 * 60_000;
    await DB.batch([
      DB.prepare(
        "INSERT INTO user (id,name,email,email_verified,created_at,updated_at) VALUES ('alice','Alice','alice@example.org',1,0,0)",
      ),
      DB.prepare(
        "INSERT INTO session (id,user_id,token,expires_at,created_at,updated_at) VALUES ('s','alice','t',?,0,0)",
      ).bind(startsAt),
      DB.prepare(
        `INSERT INTO profile (user_id,first_name,last_name,preferred_name,phone,birth_date,emergency_contact_name,
        emergency_contact_phone,emergency_contact_relationship,heard_about_us,motivation,teams,
        medical_certification,training_experience,registered_at,updated_at,naloxone_completed_at)
        VALUES ('alice','Alice','Smith','','555','2000-01-01','C','555','F','F','H','[]','None','None',0,0,1)`,
      ),
      DB.prepare(
        "INSERT INTO volunteer_status (user_id,registration_approved,updated_at) VALUES ('alice',1,0)",
      ),
      DB.prepare(
        "INSERT INTO discord_link (user_id,discord_id,username,guild_id,consented_at,next_attempt_at) VALUES ('alice',?,'alice',?,0,0)",
      ).bind(member, guild),
      DB.prepare(
        `INSERT INTO event (id,type,starts_at,meeting_point,spots,open,created_by,created_at,updated_at)
        VALUES ('next','patrol',?,'Oppenheimer Park',4,1,'alice',1,1)`,
      ).bind(startsAt),
    ]);
    const joined = await call("join", "next", member);
    assert.equal(joined.value?.status, "joined", JSON.stringify(joined));
    const { value } = await call("getChannel");
    assert.deepEqual(value.patrols[0].people, [
      { name: "Alice S.", medic: false },
    ]);
    assert.equal((await call("leave", "next", member)).value.status, "left");

    // Changes made on the website tell the bot, whose failures never matter.
    const post = (path: string, body: object, cookie = "") =>
      site.fetch(origin + path, {
        method: "POST",
        headers: { origin, cookie, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const session = await post(
      "/api/v1/auth/sign-in/email-otp",
      await createSignInOTP(DB, secret, "alice@example.org"),
    );
    const cookie = session.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const notified = async () => (await call("notified")).value as number;
    assert.equal(await notified(), 0);
    for (const [index, action] of ["join", "cancel"].entries()) {
      const response = await post(
        "/api/v1/events/action",
        { action, id: "next" },
        cookie,
      );
      assert.equal(response.status, 200, await response.clone().text());
      await vi.waitFor(async () => assert.equal(await notified(), index + 1));
      await call("down");
    }
    assert.equal(
      (await post("/api/v1/events/action", { action: "x", id: "next" }, cookie))
        .status,
      400,
    );
    assert.equal(await notified(), 2);

    // Bad input is refused, and failures never describe the database.
    assert.match((await call("join", "next", "alice")).error!, /Invalid/);
    assert.match((await call("join", { id: 1 }, member)).error!, /Invalid/);
    assert.ok((await call("deleteEverything")).error);
    await DB.prepare("ALTER TABLE discord_link RENAME TO gone").run();
    assert.equal(
      (await call("join", "next", member)).error,
      "The website could not complete this request.",
    );
  } finally {
    await server.close();
  }
});

test("a preview refuses the bot instead of reporting an empty channel", async () => {
  const { server, call } = await start("preview");
  try {
    for (const request of [
      ["getChannel"],
      ["join", "next", member],
      ["leave", "next", member],
    ])
      assert.match(
        (await call(...request)).error!,
        /not available in previews/,
      );
  } finally {
    await server.close();
  }
});

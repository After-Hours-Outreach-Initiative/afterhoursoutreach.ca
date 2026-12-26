import type { AuthBindings } from "./auth";
import {
  applicationReminderEmail,
  emailSenders,
} from "../data/email-templates";
import { buildMode, developmentBuild } from "./build-env";
import {
  claimApplicationReminder,
  deleteExpiredDrafts,
  finishApplicationReminder,
  pendingApplicationReminders,
  queueApplicationReminders,
} from "./db/application-reminders";
import { emailBudgetRemaining, takeEmailBudget } from "./db/rate-limits";
import { sendEmail, type EmailSender } from "./email";

const batchSize = 5;
/** Leave half the daily email budget for sign-in codes and event mail. */
const reservedEmails = 100;

/** Production-only cron work. Development/preview runs never send or delete. */
export async function processApplicationReminders(
  bindings: AuthBindings,
  daily: boolean,
  sender: EmailSender | undefined = bindings.EMAIL,
  now = Date.now(),
) {
  if (
    developmentBuild() ||
    buildMode() === "preview" ||
    bindings.APP_ENV !== "production"
  )
    return { skipped: true };
  if (!sender || !bindings.BETTER_AUTH_SECRET || !bindings.AUTH_BASE_URL)
    throw new Error("Application reminder email is not configured");
  const { origin, protocol } = new URL(bindings.AUTH_BASE_URL);
  if (protocol !== "https:")
    throw new Error("Application reminder email requires HTTPS");
  const db = bindings.DB;
  const deleted = daily ? await deleteExpiredDrafts(db, now) : 0;
  const queued = daily ? await queueApplicationReminders(db, now) : 0;
  let sent = 0;
  let failed = 0;
  for (const row of await pendingApplicationReminders(db, now, batchSize)) {
    if (
      (await emailBudgetRemaining(db, bindings.BETTER_AUTH_SECRET)) <=
      reservedEmails
    )
      break;
    if (sent + failed > 0)
      await new Promise((resolve) => setTimeout(resolve, 600));
    // Before the claim: a claimed reminder counts as sent if this run stops.
    await takeEmailBudget(db, bindings.BETTER_AUTH_SECRET);
    const token = crypto.randomUUID();
    const claimed = await claimApplicationReminder(db, row, token, now);
    if (!claimed) continue;
    const outcome = await sendEmail(sender, {
      from: emailSenders.notifications,
      to: [row.email],
      ...applicationReminderEmail(
        claimed.finishBy ? { finishBy: claimed.finishBy } : "naloxone",
        origin,
      ),
    });
    await finishApplicationReminder(db, row, token, outcome, now);
    if (outcome === "sent") sent++;
    else failed++;
    if (outcome === "limited") break;
  }
  return { queued, sent, failed, deleted };
}

/** Catch-safe, so this never starves another job. Logs aggregate counts only. */
export async function runApplicationReminderJob(
  bindings: AuthBindings,
  daily: boolean,
) {
  try {
    console.log(
      JSON.stringify({
        event: "application_reminders",
        ...(await processApplicationReminders(bindings, daily)),
      }),
    );
  } catch {
    console.error(JSON.stringify({ event: "application_reminders_failed" }));
  }
}

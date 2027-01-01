import { authClient, showSecondFactor } from "./auth-client";
import { signOut } from "./sign-out";
import { initEmailSignIn } from "./email-sign-in";
import { rememberSuccessfulSignIn } from "./sign-in-history";
import { loadActionPage } from "./action-page";
import {
  applicationDisplayName,
  profileReadOnlyFields,
  type ApplicationAnswers,
} from "../data/application";
import { accountGreeting, signInDestination } from "../data/account-navigation";
import {
  applicationSubmissionValues,
  initApplicationReview,
} from "./application-review";
import { initApplicationSections } from "./application-sections";
import { initPageContents } from "./page-contents";
import { syncApplicationProgress } from "./application-progress";
import { initPhoneInputs } from "./phone-input";
import { initDateInputs } from "./date-input";
import {
  clearApplicationDraft,
  clearSyncedApplicationDrafts,
  initApplicationDraft,
} from "./application-draft";
import type { SignInEmail } from "../server/auth/services";
import {
  accountErrorMessage,
  clearFormMessage,
  initAccountFormChanges,
  initMedicCertifications,
  initMotivationWordLimit,
  initReferralSources,
  initRelevantTraining,
  showFormMessage as message,
} from "./account-forms";
import { formatVestInterest } from "../data/vests";
import { onPageLoad } from "./page-lifecycle";
onPageLoad((page) => {
  if (!document.querySelector("[data-account-layout]")) return;

  const isCurrent = () => !page.signal.aborted;

  const applicationDrafts = new WeakMap<
    HTMLFormElement,
    NonNullable<ReturnType<typeof initApplicationDraft>>
  >();

  // Volunteer profile and session-ID endpoints are application APIs, not auth routes.
  async function post(path: string, body: object) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
    const result: {
      message?: string;
      next?: string;
      answers?: ApplicationAnswers;
      latest?: ApplicationAnswers;
      draftChanged?: boolean;
      alreadySubmitted?: boolean;
      interestedAt?: number | null;
    } = await response.json();
    if (!response.ok)
      throw Object.assign(
        new Error(result.message || "The request failed. Please try again."),
        result,
      );
    document.dispatchEvent(new Event("app-data-changed"));
    return result;
  }

  function form(
    selector: string,
    submit: (
      element: HTMLFormElement,
      values: FormData,
    ) => Promise<void | ApplicationAnswers>,
  ) {
    const initialized = new WeakMap<
      HTMLFormElement,
      ReturnType<typeof initAccountFormChanges> | undefined
    >();
    const initialize = (element: HTMLFormElement) => {
      if (!initialized.has(element)) {
        // Restore before conditional-field initialization can clear hidden answers.
        const draft = initApplicationDraft(element);
        if (draft) applicationDrafts.set(element, draft);
        else if (element.dataset.profileUserId)
          clearApplicationDraft(element.dataset.profileUserId);
        initPhoneInputs(element);
        initDateInputs(element);
        initMedicCertifications(element, page.signal);
        initRelevantTraining(element);
        initReferralSources(element);
        initMotivationWordLimit(element);
        initApplicationSections(element);
        initApplicationReview(element);
        draft?.start();
        initialized.set(
          element,
          element.hasAttribute("data-save-changes")
            ? initAccountFormChanges(element)
            : undefined,
        );
      }
      return initialized.get(element);
    };
    document.querySelectorAll<HTMLFormElement>(selector).forEach(initialize);
    // Refreshed settings and session rows must keep working without re-running scripts.
    page.onDocument("submit", async (event) => {
      const element = event.target;
      if (!(element instanceof HTMLFormElement) || !element.matches(selector))
        return;
      event.preventDefault();
      if (element.dataset.submitting) return;
      const changes = initialize(element);
      if (changes && !changes.submitButton()) return;
      const button =
        event.submitter instanceof HTMLButtonElement
          ? event.submitter
          : (changes?.submitButton() ??
            element.querySelector<HTMLButtonElement>('button[type="submit"]'));
      if (
        button?.matches(":disabled") ||
        button?.closest("[hidden]") ||
        element.closest("[hidden]")
      )
        return;
      clearFormMessage(element);
      element.dataset.submitting = "true";
      changes?.update();
      const emailCancel = element
        .closest("[data-email-settings]")
        ?.querySelector<HTMLButtonElement>("[data-email-cancel]");
      if (emailCancel) emailCancel.disabled = true;
      const values = element.hasAttribute("data-application")
        ? applicationSubmissionValues(element)
        : (changes?.values() ?? new FormData(element));
      const label = button?.textContent;
      element.setAttribute("aria-busy", "true");
      if (button) {
        button.disabled = true;
        if (button.dataset.loadingLabel) {
          button.textContent = button.dataset.loadingLabel;
          button.setAttribute("aria-busy", "true");
        }
      }
      try {
        const answers = await submit(element, values);
        changes?.markSaved(values, answers ?? undefined);
      } catch (error) {
        changes?.conflicted(error);
        message(element, accountErrorMessage(error));
      } finally {
        delete element.dataset.submitting;
        element.removeAttribute("aria-busy");
        if (button) {
          button.disabled = false;
          button.removeAttribute("aria-busy");
          if (button.dataset.loadingLabel) button.textContent = label ?? "";
        }
        changes?.update();
        if (emailCancel) emailCancel.disabled = false;
      }
    });
  }

  function finish(result: object) {
    // The client plugin has already displayed the challenge. Do not navigate away.
    if ("twoFactorRedirect" in result && result.twoFactorRedirect === true)
      return;
    rememberSuccessfulSignIn(result);
    location.assign(
      "next" in result && result.next === "/events"
        ? result.next
        : signInDestination,
    );
  }

  const pendingFactor = new URLSearchParams(location.search).has(
    "second-factor",
  );

  if (pendingFactor) showSecondFactor();

  for (const flow of document.querySelectorAll<HTMLElement>(
    "[data-account-contents-flow]",
  ))
    page.cleanup(initPageContents(flow));

  initEmailSignIn(finish);

  page.onDocument("account-content-updated", () => initEmailSignIn(finish));

  form("[data-second-factor]", async (_element, values) => {
    const backup = values.has("backup");
    const body = { code: String(values.get("code")) };
    finish(
      backup
        ? await authClient.twoFactor.verifyBackupCode(body)
        : await authClient.twoFactor.verifyTotp(body),
    );
  });

  form("[data-account-profile]", async (element, values) => {
    const draft = applicationDrafts.get(element);
    let result: Awaited<ReturnType<typeof post>>;
    try {
      const draftState = await draft?.beforeSubmit();
      // Reconciliation may have merged remote answers while awaiting autosave.
      // Never submit the snapshot captured before that wait.
      if (draft) values = applicationSubmissionValues(element);
      const body = Object.fromEntries(
        [...values].filter(
          ([key]) =>
            key !== "teams" &&
            key !== "certifications" &&
            key !== "training" &&
            key !== "relevantExperience" &&
            key !== "heardAboutUsSources" &&
            key !== "codeOfConductAccepted" &&
            (element.hasAttribute("data-application") ||
              !profileReadOnlyFields.some((field) => field === key)),
        ),
      );
      const payload = {
        ...body,
        teams: values.getAll("teams"),
        certifications: values.getAll("certifications"),
        training: values.getAll("training"),
        relevantExperience: values.getAll("relevantExperience"),
        applicationUserId: element.dataset.profileUserId,
        intent: draft ? "submit" : "edit",
        ...(draft
          ? { draft: draftState }
          : {
              baseline: JSON.parse(element.dataset.profileBaseline ?? "null"),
            }),
        ...(element.hasAttribute("data-application") && {
          heardAboutUsSources: values.getAll("heardAboutUsSources"),
          heardAboutUsOther: values
            .getAll("heardAboutUsSources")
            .includes("other")
            ? String(values.get("heardAboutUsOther") ?? "")
            : "",
          codeOfConductAccepted: values.get("codeOfConductAccepted") === "true",
        }),
      };
      // Submitted answers become immutable. Freeze application controls only for
      // the final request so typing cannot be discarded by its success redirect.
      // Profile editors remain editable and rebase newer input on acknowledgement.
      const frozen = draft
        ? [...element.querySelectorAll<HTMLFieldSetElement>("fieldset")].map(
            (field) => ({ field, disabled: field.disabled }),
          )
        : [];
      for (const { field } of frozen) field.disabled = true;
      try {
        result = await post("/api/v1/account/profile", payload);
      } finally {
        if (!draft?.isStopped())
          for (const { field, disabled } of frozen) field.disabled = disabled;
      }
      if (draft && result.alreadySubmitted)
        throw new Error(draft.submissionFound());
      draft?.submitted();
    } catch (error) {
      draft?.resume();
      if ((error as { draftChanged?: boolean })?.draftChanged)
        await draft?.refresh();
      throw error;
    }
    if (!isCurrent()) return result.answers;
    // Use acknowledged, normalized names, including merges from another device.
    const nameAnswers = result.answers ?? {
      firstName: String(values.get("firstName") ?? ""),
      middleNames: String(values.get("middleNames") ?? ""),
      lastName: String(values.get("lastName") ?? ""),
      preferredName: String(values.get("preferredName") ?? ""),
    };
    for (const menuName of document.querySelectorAll<HTMLElement>(
      "[data-account-menu-name]",
    ))
      menuName.textContent =
        applicationDisplayName(nameAnswers) || "Your account";
    const name = accountGreeting(nameAnswers);
    for (const greeting of document.querySelectorAll<HTMLElement>(
      "[data-account-greeting]",
    )) {
      greeting.textContent = name;
      greeting
        .closest("summary")
        ?.setAttribute(
          "aria-label",
          name === "Account" ? "Account" : `Account for ${name}`,
        );
    }
    if (element.hasAttribute("data-application")) {
      location.assign(result.next ?? "/events");
    }
    return result.answers;
  });

  form("[data-naloxone-confirm]", async (element, values) => {
    const controls = element.querySelector<HTMLFieldSetElement>("fieldset")!;
    const checkbox =
      element.querySelector<HTMLInputElement>('[name="completed"]')!;
    controls.disabled = true;
    let saved = false;
    try {
      const result = await post("/api/v1/account/naloxone", {
        userId: element.dataset.naloxoneUserId,
        completed: values.get("completed") === "true",
      });
      saved = true;
      checkbox.checked = true;
      message(element, result.message!, "success");
      const page = await loadActionPage();
      if (!isCurrent()) return;
      // The portal owns both progress and event-access transitions. Standalone
      // account content can refresh progress without a second portal update.
      if (document.querySelector("[data-event-browser]"))
        document.dispatchEvent(
          new CustomEvent("application-progress-updated", { detail: page }),
        );
      else syncApplicationProgress(page);
    } finally {
      // Keep saved controls disabled even when refresh fails and the shared form
      // cleanup clears the submit button's own temporary disabled attribute.
      controls.disabled = saved;
    }
  });

  function closeEmailEditor(settings: HTMLElement) {
    const restoreFocus =
      settings.contains(document.activeElement) ||
      document.activeElement === document.body;
    for (const element of settings.querySelectorAll<HTMLFormElement>(
      "[data-email-change-request], [data-email-change-confirm]",
    )) {
      element.reset();
      clearFormMessage(element);
    }
    const confirm = settings.querySelector<HTMLFormElement>(
      "[data-email-change-confirm]",
    );
    if (confirm) {
      confirm.hidden = true;
      confirm.querySelector<HTMLInputElement>('[name="newEmail"]')!.value = "";
    }
    settings.querySelector<HTMLElement>("[data-email-editor]")!.hidden = true;
    const edit =
      settings.querySelector<HTMLButtonElement>("[data-email-edit]")!;
    edit.hidden = false;
    edit.setAttribute("aria-expanded", "false");
    if (restoreFocus) edit.focus({ preventScroll: true });
  }

  for (const settings of document.querySelectorAll<HTMLElement>(
    "[data-email-settings]",
  )) {
    const edit =
      settings.querySelector<HTMLButtonElement>("[data-email-edit]")!;
    edit.disabled = false;
    edit.addEventListener("click", () => {
      clearFormMessage(settings);
      settings.querySelector<HTMLElement>("[data-email-editor]")!.hidden =
        false;
      edit.hidden = true;
      edit.setAttribute("aria-expanded", "true");
      (
        settings.querySelector<HTMLInputElement>('[name="newEmail"]') ??
        settings.querySelector<HTMLButtonElement>("[data-sign-out] button")
      )?.focus();
    });
    settings
      .querySelector("[data-email-cancel]")!
      .addEventListener("click", () => {
        if (settings.querySelector("[data-submitting]")) return;
        closeEmailEditor(settings);
        clearFormMessage(settings);
      });
  }

  form("[data-email-change-request]", async (element, values) => {
    const newEmail = String(values.get("newEmail") ?? "")
      .trim()
      .toLowerCase();
    const result: { success: boolean; localEmail?: SignInEmail } =
      await authClient.emailOtp.requestEmailChange({ newEmail });
    if (!result.success) throw new Error("Could not request an email change.");
    const confirm = element
      .closest("[data-email-settings]")!
      .querySelector<HTMLFormElement>("[data-email-change-confirm]")!;
    confirm.reset();
    clearFormMessage(confirm);
    confirm.querySelector<HTMLInputElement>('[name="newEmail"]')!.value =
      newEmail;
    confirm.hidden = false;
    message(
      element,
      `If ${newEmail} is available, a verification code has been sent. Enter it below.`,
      "success",
    );
    const code = confirm.querySelector<HTMLInputElement>('[name="code"]')!;
    code.focus();
    if (
      (import.meta.env.DEV || import.meta.env.MODE === "preview") &&
      result.localEmail
    ) {
      const { localEmailDialog } =
        await import("../dev/scripts/local-email-dialog");
      const outcome = await localEmailDialog({
        title: `${import.meta.env.DEV ? "Local" : "Preview"} email-change code`,
        emails: [
          {
            to: result.localEmail.email,
            subject: `${result.localEmail.code} is your email change code`,
            body: `Your verification code is ${result.localEmail.code}. It expires in ten minutes. Your email address has not changed yet.`,
          },
        ],
        actions: [{ value: "fill", label: "Fill verification code" }],
      });
      if (outcome === "fill") code.value = result.localEmail.code;
      code.focus();
    }
  });

  form("[data-email-change-confirm]", async (element, values) => {
    const newEmail = String(values.get("newEmail"));
    await authClient.emailOtp.changeEmail({
      newEmail,
      otp: String(values.get("code")),
    });
    document.dispatchEvent(new Event("app-data-changed"));
    for (const address of document.querySelectorAll<HTMLElement>(
      "[data-account-email]",
    ))
      address.textContent = newEmail;
    const settings = element.closest<HTMLElement>("[data-email-settings]")!;
    closeEmailEditor(settings);
    message(
      settings,
      "Email address changed. Use your new address the next time you sign in.",
      "success",
    );
  });

  async function signOutWith(action: () => Promise<unknown>) {
    const application = document.querySelector<HTMLFormElement>(
      "[data-account-profile][data-application]",
    );
    const draft = application ? applicationDrafts.get(application) : undefined;
    if (draft && !(await draft.beforeSignOut())) return;
    try {
      await action();
    } catch (error) {
      draft?.resume();
      throw error;
    }
    draft?.signedOut();
    location.assign("/volunteer/sign-in");
  }

  form("[data-sign-out]", () => signOutWith(signOut));

  form("[data-sign-out-everywhere]", () =>
    signOutWith(async () => {
      await post("/api/v1/account/session", {});
      clearSyncedApplicationDrafts();
    }),
  );

  form("[data-delete-account]", async (element, values) => {
    const userId = element.dataset.deleteUserId!;
    const result = await post("/api/v1/account/delete", {
      userId,
      email: String(values.get("email") ?? ""),
      confirm: values.get("confirm") === "on",
    });
    // Deletion intentionally discards unsynced answers too, unlike signing out.
    clearApplicationDraft(userId);
    location.replace(result.next ?? "/volunteer/sign-in?deleted");
  });

  form("[data-vest-interest-form]", async (element) => {
    const { interestedAt } = await post("/api/v1/account/vest", {
      userId: element.dataset.userId,
      interested: element.dataset.interested === "true",
    });
    const panel = element.closest("[data-vest-interest]")!;
    panel.querySelector<HTMLElement>("[data-vest-interest-ask]")!.hidden =
      typeof interestedAt === "number";
    if (typeof interestedAt === "number")
      panel.querySelector("[data-vest-interest-date]")!.textContent =
        formatVestInterest(interestedAt);
    for (const other of panel.querySelectorAll<HTMLFormElement>(
      "[data-vest-interest-form]",
    )) {
      other.hidden = other === element;
      if (!other.hidden) other.querySelector("button")!.focus();
    }
  });

  form("[data-vest-stock]", async (element, values) => {
    const result = await post("/api/v1/organizer/vests", {
      spare: Number(values.get("spare")),
      forSale: Number(values.get("forSale")),
    });
    message(element, result.message!, "success");
  });

  form("[data-account-notifications]", async (element, values) => {
    const result = await post("/api/v1/account/notifications", {
      userId: element.dataset.userId,
      applicationReviewEmails: values.has("applicationReviewEmails"),
    });
    message(element, result.message ?? "Email notifications saved.", "success");
  });
});

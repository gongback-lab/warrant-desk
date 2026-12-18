// Mounts the assistant inside the page. Load it with:
//   <script type="module" src="site.js"></script>
// The page needs the mount markup from the assistant section in index.html.
//
// The assistant runs entirely in this tab, on the visitor's own model key. Before one of
// this page's irreversible actions runs, the visitor gets this page's dialog, which shows
// the real details and runs the site's own check first.
import { App } from "./app.js";

/**
 * Boots the browser runtime in the page's assistant section.
 */
export class AssistantMount {
  /** The first chat message once the visitor has a key. */
  static GREETING = "I can write a warrant for an agent — which agent, which shop, how much and for how long — and check or revoke one you already signed. Nothing is signed until you confirm it.";

  /** The confirmation dialog's words for each irreversible action. */
  static DIALOGS = {
    "issue_warrant": {
      title: "Sign this warrant?",
      sentence: "Your browser will sign it with the key it keeps for this site. The private key never leaves the browser, and a merchant can check the signature without asking us.",
      confirm: "Sign the warrant",
      decline: "Don't sign",
    },
    "revoke_warrant": {
      title: "Revoke this warrant?",
      sentence: "Shops will refuse it from now on. Revoking cannot be undone; a new warrant can be signed at any time.",
      confirm: "Revoke it",
      decline: "Keep it",
    },
    "pay_with_warrant": {
      title: "Pay this basket with the warrant?",
      sentence: "The till checks the warrant and then spends its ID at this merchant, so the same warrant cannot be presented twice. This demo charges no money.",
      confirm: "Pay with the warrant",
      decline: "Don't pay",
    },
  };

  /**
   * Boot the runtime and report the result in the status line.
   *
   * :return: The runtime engine, or null when boot failed.
   */
  static async start() {
    const status = document.querySelector("#assistant-status");
    const siteBase = new URL("./", import.meta.url).href;
    try {
      // Load the runtime here, so a missing or broken runtime is reported too.
      const { boot } = await import("./runtime/index.js");
      const booted = await boot("#agent-app", {
        originUrl: siteBase,
        sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
      });
      AssistantMount.engine = booted.engine;
      AssistantMount.defaultReview = booted.engine.onActionConfirm;
      booted.engine.onActionConfirm = AssistantMount.review;
      AssistantMount.defaultConsent = booted.engine.onConsent;
      booted.engine.onConsent = AssistantMount.consent;
      const needsKey = AssistantMount.needsKey(booted.engine);
      status.textContent = needsKey
        ? "The assistant needs your AI provider key. Add it in AI model settings below."
        : "The assistant is connected to this page.";
      if (!needsKey) {
        AssistantMount.greet();
      }
      return booted.engine;
    } catch (error) {
      // The page must keep working without the assistant.
      status.textContent = "The assistant could not load. You can still use the page directly.";
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  /**
   * Tell whether the chat needs the visitor's key before it can answer.
   *
   * :param engine: The runtime's engine.
   * :return: True when the site uses a real model, does not pay for it, and has no key.
   */
  static needsKey(engine) {
    return !engine.mockLLM
      && !engine.publisherFundedLLM
      && (!engine.byokKey || engine.byokKey === "demo");
  }

  /** Replace the runtime's general first chat message with GREETING. */
  static greet() {
    const first = document.querySelector("#ns-msgs .ns-msg.bot");
    if (first) {
      first.textContent = AssistantMount.GREETING;
    }
  }

  /**
   * Ask the visitor to confirm actions before they run.
   *
   * :param items: The actions waiting for confirmation, each with action, origin, effect
   *   and arguments.
   * :return: True when the visitor confirms.
   * :raises Error: The site's reason, when its own check refuses the action, or when a
   *   chat form bundles one of this page's DIALOGS actions with other actions.
   */
  static async review(items) {
    let confirmed = false;
    const pageOrigin = new URL(document.URL).origin;
    // This page's dialog shows one action with its details and runs the site's own check.
    // A chat form that bundles such an action with others would skip both, so nothing runs.
    if (items.length > 1) {
      for (const item of items) {
        if (item.origin === pageOrigin && Object.hasOwn(AssistantMount.DIALOGS, item.action)) {
          throw new Error(`Nothing ran. "${AssistantMount.DIALOGS[item.action].confirm}" needs its own confirmation, so ask the assistant to do that on its own.`);
        }
      }
    }
    // A partner's action can have one of these names. It gets the runtime's dialog, which
    // names the partner's origin, and this page's check never runs.
    const own = items.length === 1 && items[0].origin === pageOrigin;
    if (own && Object.hasOwn(AssistantMount.DIALOGS, items[0].action)) {
      const content = AssistantMount.dialogContent(items[0]);
      if (content.refusal) {
        throw new Error(content.refusal);
      }
      confirmed = await new Promise(AssistantMount.openDialog.bind(null, content));
    } else {
      confirmed = await AssistantMount.defaultReview(items);
    }
    AssistantMount.keepFocusInChat();
    return confirmed;
  }

  /**
   * Ask the visitor, with the runtime's consent card, whether to contact a partner site.
   */
  static async consent(info) {
    const answer = AssistantMount.defaultConsent(info);
    AssistantMount.focusConsentCard();
    const decision = await answer;
    AssistantMount.keepFocusInChat();
    return decision;
  }

  /** Name the newest consent card after its title, for screen readers. */
  static focusConsentCard() {
    const cards = document.querySelectorAll("#ns-msgs .ns-consent");
    const card = cards[cards.length - 1];
    const title = card ? card.querySelector(".ns-consent-title") : null;
    if (!title) {
      return;
    }
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", title.textContent);
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest("#agent-app")) {
      return;
    }
    title.tabIndex = -1;
    title.focus();
  }

  /**
   * Work out what the dialog says for one action: its words from DIALOGS, the readable
   * details and the exact call.
   *
   * :param item: An action waiting for confirmation.
   * :return: The title, sentence, button labels, details, exact call and any refusal.
   */
  static dialogContent(item) {
    let details = {};
    try {
      details = AssistantMount.reviewDetails(item.action, item.arguments) || {};
    } catch (error) {
      console.error("Could not add details to the confirmation dialog", error);
    }
    return {
      ...AssistantMount.DIALOGS[item.action],
      details: details,
      refusal: details.refusal,
      exact: `${item.action} on ${item.origin} (${item.effect})\n${JSON.stringify(item.arguments, null, 2)}`,
    };
  }

  /**
   * Give the readable details of one irreversible action from the page's own read-only
   * operations, so no rule is copied here. When the site would refuse the call, return
   * {refusal: reason} and no dialog opens.
   *
   * :param action: The action name.
   * :param args: The action's arguments.
   * :return: Details by label, {refusal: reason}, or {}.
   */
  static reviewDetails(action, args) {
    if (action === "issue_warrant") {
      const check = App.page.checkIssue(args);
      if (!check.ok) {
        return { refusal: check.reason };
      }
      return check.details;
    }
    if (action === "revoke_warrant") {
      const state = App.page.getState();
      const warrant = state.warrants.find((entry) => entry.jti === args.jti);
      if (!warrant) {
        return { refusal: "No warrant in this browser has that ID." };
      }
      return {
        "Agent": warrant.agentName,
        "Merchant": warrant.merchants.join(", "),
        "Limit": `₩${Number(warrant.amountKrw).toLocaleString("en-US")}`,
        "Status now": warrant.status,
        "Expires": new Date(warrant.expiresAtMs).toLocaleString("en-GB"),
        ...(args.reason ? { "Reason": args.reason } : {}),
      };
    }
    if (action === "pay_with_warrant") {
      const state = App.page.getState();
      const checkout = state.checkout;
      if (checkout.totalKrw <= 0) {
        return { refusal: "The till is empty. Add something to the basket first." };
      }
      if (args.expectedTotalKrw !== undefined && Number(args.expectedTotalKrw) !== checkout.totalKrw) {
        return { refusal: `The basket total is now ₩${checkout.totalKrw.toLocaleString("en-US")}, not ₩${Number(args.expectedTotalKrw).toLocaleString("en-US")}. Read the till again.` };
      }
      const warrant = args.jti ? state.warrants.find((entry) => entry.jti === args.jti) : null;
      return {
        "Merchant": checkout.merchantName,
        "Items": checkout.lines.map((line) => `${line.quantity} × ${line.name}`).join(", "),
        "Total": `₩${checkout.totalKrw.toLocaleString("en-US")}`,
        ...(warrant ? { "Warrant": `${warrant.agentName}, limit ₩${Number(warrant.amountKrw).toLocaleString("en-US")}` } : {}),
      };
    }
    return {};
  }

  /**
   * Open the confirmation dialog.
   *
   * :param content: What the dialog says, from dialogContent().
   * :param resolve: Receives true when the visitor confirms, and false otherwise.
   */
  static openDialog(content, resolve) {
    const dialog = document.createElement("dialog");
    dialog.className = "assistant-review";
    dialog.setAttribute("aria-labelledby", "assistant-review-title");
    const heading = document.createElement("h2");
    heading.id = "assistant-review-title";
    heading.textContent = content.title;
    heading.tabIndex = -1;
    heading.autofocus = true;
    const sentence = document.createElement("p");
    sentence.textContent = content.sentence;
    dialog.append(heading, sentence);
    const exact = document.createElement("details");
    const exactLabel = document.createElement("summary");
    exactLabel.textContent = "Technical details";
    const exactText = document.createElement("pre");
    exactText.textContent = content.exact;
    exact.append(exactLabel, exactText);
    const entries = Object.entries(content.details);
    if (entries.length) {
      const list = document.createElement("dl");
      for (const [label, value] of entries) {
        const term = document.createElement("dt");
        term.textContent = label;
        const description = document.createElement("dd");
        description.textContent = String(value);
        list.append(term, description);
      }
      dialog.append(list);
    } else {
      // Without readable details, open the exact call, so the visitor still sees it.
      exact.open = true;
    }
    const confirmButton = document.createElement("button");
    confirmButton.textContent = content.confirm;
    confirmButton.addEventListener("click", dialog.close.bind(dialog, "confirm"));
    const declineButton = document.createElement("button");
    declineButton.className = "assistant-decline";
    declineButton.textContent = content.decline;
    declineButton.addEventListener("click", dialog.close.bind(dialog, "decline"));
    // Escape also closes the dialog, without "confirm".
    dialog.addEventListener("close", AssistantMount.finishDialog.bind(null, dialog, resolve));
    dialog.append(exact, confirmButton, declineButton);
    document.body.append(dialog);
    dialog.showModal();
  }

  /**
   * Remove the closed dialog and report the visitor's choice.
   */
  static finishDialog(dialog, resolve) {
    dialog.remove();
    resolve(dialog.returnValue === "confirm");
  }

  /** Put focus back in the chat input when a dialog or the consent card left it behind. */
  static keepFocusInChat() {
    if (document.activeElement === document.body || document.activeElement === null) {
      document.querySelector("#ns-input")?.focus();
    }
  }
}

// Boot only in a browser. Node tests import this file to check the dialog's words.
if (typeof window !== "undefined") {
  await AssistantMount.start();
}

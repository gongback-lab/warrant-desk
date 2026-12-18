// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
//
// Each action wraps a method on App.page, so the assistant and the page's own form share
// one set of rules. The runtime validates the arguments against inputSchema first, and
// asks the visitor to confirm an "irreversible" action before execute runs.
import { AGENTS, MERCHANTS, App } from "./app.js";

/** The durations the form offers, so the model cannot invent one. */
const DURATIONS = [1, 4, 24, 72, 168, 720];

/**
 * Describes the Warrant Desk's operations as actions the agents can call.
 */
export class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.readStateAction());
    actions.register(SiteActions.issueWarrantAction());
    actions.register(SiteActions.verifyWarrantAction());
    actions.register(SiteActions.revokeWarrantAction());
    actions.register(SiteActions.payWithWarrantAction());
  }

  /**
   * Read the desk's data and current state.
   *
   * :return: The action definition.
   */
  static readStateAction() {
    return {
      name: "get_desk_state",
      description: "Read the desk's actual data: the agents, the merchants with their items and prices, the till's basket and total, every warrant signed in this browser with its status (active, used, revoked or expired), this browser's issuer fingerprint, the limits, and the last warrant, verification and receipt. Call it before answering about any of these, and again in each turn that needs one: the visitor can also use the page.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: SiteActions.readState,
    };
  }

  /** Return a fresh copy of the page state. */
  static readState() {
    return App.page.getState();
  }

  /**
   * Sign a warrant with the visitor's browser key.
   *
   * :return: The action definition.
   */
  static issueWarrantAction() {
    return {
      name: "issue_warrant",
      description: "Sign a new warrant with the visitor's own browser key. Call it only when the visitor asks for a warrant. Ask for anything missing first: which agent, which merchant, the most it may spend in Korean won, how long it lasts, and whether it may be used once. Add a short note only if the visitor gave one. The browser asks the visitor to confirm the agent, merchant, limit, expiry and single use before it signs; the key never leaves the browser. Returns the warrant text and its ID.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["agentId", "merchantOrigin", "amountKrw", "durationHours", "singleUse"],
        properties: {
          agentId: {
            type: "string",
            enum: AGENTS.map((agent) => agent.id),
            description: "The agent the visitor is authorising, by its id from website_get_desk_state.",
          },
          merchantOrigin: {
            type: "string",
            enum: MERCHANTS.map((merchant) => merchant.origin),
            description: "The one merchant origin this warrant is good at, from website_get_desk_state.",
          },
          amountKrw: {
            type: "integer",
            minimum: 1,
            maximum: 500000,
            description: "The most it may spend, in whole Korean won.",
          },
          durationHours: {
            type: "integer",
            enum: DURATIONS,
            description: "How long the warrant lasts, in hours: one of the durations this page offers.",
          },
          singleUse: {
            type: "boolean",
            description: "True for one purchase only; false to allow repeat use until it expires. If the visitor did not say, use true.",
          },
          label: {
            type: "string",
            maxLength: 80,
            description: "A short note for the merchant, such as what the purchase is for. Leave it out when the visitor gave none.",
          },
        },
      },
      execute: SiteActions.issueWarrant,
    };
  }

  /** Sign the warrant through the page's own operation. */
  static issueWarrant(args) {
    return App.page.issueWarrant(args);
  }

  /**
   * Check a warrant the way a shop's till does.
   *
   * :return: The action definition.
   */
  static verifyWarrantAction() {
    return {
      name: "verify_warrant",
      description: "Check a warrant exactly as a shop's till does and report every check with its reason: the token's structure, the algorithm, the key's thumbprint, the signature, the version, the dates, the merchant, the limit against an amount, replay and revocation. Pass the warrant text the visitor pasted, or the ID of a warrant in this browser; the till's merchant and basket total apply unless you pass others. Never call a warrant valid from reading it: call this tool and report what it returns.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          token: {
            type: "string",
            description: "The warrant text, starting with eyJ. Leave it out when you give jti.",
          },
          jti: {
            type: "string",
            description: "The ID of a warrant signed in this browser, from website_get_desk_state.",
          },
          merchantOrigin: {
            type: "string",
            enum: MERCHANTS.map((merchant) => merchant.origin),
            description: "The merchant to check it for. Leave it out for the till's current merchant.",
          },
          amountKrw: {
            type: "integer",
            minimum: 0,
            maximum: 1000000,
            description: "The purchase amount to check the limit against. Leave it out for the till's basket total.",
          },
        },
      },
      execute: SiteActions.verifyWarrant,
    };
  }

  /** Verify through the page's own operation. */
  static verifyWarrant(args) {
    return App.page.verifyWarrant(args);
  }

  /**
   * Revoke a warrant in this ledger.
   *
   * :return: The action definition.
   */
  static revokeWarrantAction() {
    return {
      name: "revoke_warrant",
      description: "Revoke a warrant so that shops refuse it from now on. Call it only when the visitor asks to revoke, stop or cancel a warrant. Call website_get_desk_state first to find the warrant's ID when the visitor did not give one, and ask which warrant if more than one fits. The browser asks the visitor to confirm. Revoking cannot be undone. Returns the time it was revoked.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["jti"],
        properties: {
          jti: {
            type: "string",
            minLength: 8,
            description: "The warrant's ID, from website_get_desk_state.",
          },
          reason: {
            type: "string",
            maxLength: 120,
            description: "A short reason, in the visitor's words, if they gave one.",
          },
        },
      },
      execute: SiteActions.revokeWarrant,
    };
  }

  /** Revoke through the page's own operation. */
  static revokeWarrant(args) {
    return App.page.revokeWarrant(args);
  }

  /**
   * Charge the till to a warrant.
   *
   * :return: The action definition.
   */
  static payWithWarrantAction() {
    return {
      name: "pay_with_warrant",
      description: "Pay the till's basket with a warrant: checks it, then spends its ID at this merchant so it cannot be used again. Call it only when the visitor asks to pay or check out. In the same turn, call website_get_desk_state first and wait for its result, then pass the basket total as expectedTotalKrw: results from earlier turns are not kept, and the site refuses a total that has changed. The browser asks the visitor to confirm. Returns a receipt, or the failed checks with nothing charged.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["expectedTotalKrw"],
        properties: {
          token: {
            type: "string",
            description: "The warrant text. Leave it out when you give jti.",
          },
          jti: {
            type: "string",
            description: "The ID of a warrant signed in this browser, from website_get_desk_state.",
          },
          expectedTotalKrw: {
            type: "integer",
            minimum: 0,
            description: "The basket total the visitor saw, from website_get_desk_state in this turn.",
          },
        },
      },
      execute: SiteActions.payWithWarrant,
    };
  }

  /** Pay through the page's own operation. */
  static payWithWarrant(args) {
    return App.page.payWithWarrant(args);
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;

// app.js — the Warrant Desk page: the visitor's key, the issue form, the till and the
// ledger. Everything here runs in the visitor's browser; nothing is sent to a server.
//
// site-actions.js wraps these operations for the assistant, so the page's own buttons and
// the assistant share one set of rules.
import {
  LIMITS,
  WarrantFormatError,
  buildPayload,
  formatKrw,
  generateIssuerKey,
  keyThumbprint,
  signWarrant,
  summarize,
  verifyWarrant,
} from "./warrant.js";

/** The agents a visitor can hand a warrant to, and what each one does. */
export const AGENTS = Object.freeze([
  { id: "mira.shopping", name: "Mira · shopping agent", does: "Buys groceries and household goods" },
  { id: "wander.travel", name: "Wander · travel agent", does: "Books seats, rooms and tickets" },
  { id: "desk.assistant", name: "Desk assistant", does: "Runs errands from this page" },
]);

/** The demo merchants. Each one is a stand-in for a shop that would check warrants. */
export const MERCHANTS = Object.freeze([
  {
    origin: "https://marrow-market.example",
    name: "Marrow Market",
    note: "A corner shop: bread, oil, coffee",
    items: [
      { id: "sourdough", name: "Sourdough loaf", unitKrw: 6800 },
      { id: "olive-oil", name: "Olive oil, 500 ml", unitKrw: 18000 },
      { id: "coffee", name: "Coffee beans, 200 g", unitKrw: 15000 },
    ],
  },
  {
    origin: "https://little-oven.example",
    name: "Little Oven Pizza",
    note: "Dinner, pickup or delivery",
    items: [
      { id: "margherita", name: "Margherita, 12 in", unitKrw: 14000 },
      { id: "knots", name: "Garlic knots", unitKrw: 6500 },
      { id: "lemonade", name: "Basil lemonade", unitKrw: 4500 },
    ],
  },
  {
    origin: "https://tidewhistle.example",
    name: "Tidewhistle Guesthouse",
    note: "Rooms by the night",
    items: [
      { id: "room", name: "Room for one night", unitKrw: 96000 },
      { id: "breakfast", name: "Breakfast", unitKrw: 12000 },
    ],
  },
]);

const STORAGE_KEY = "warrant-desk:v1";
const KEY_DB_NAME = "warrant-desk-keys";
const KEY_DB_STORE = "issuer";

/** An in-memory store, used when the browser gives no storage (and by the tests). */
class MemoryStorage {
  constructor() {
    this.map = new Map();
  }

  getItem(name) {
    return this.map.has(name) ? this.map.get(name) : null;
  }

  setItem(name, value) {
    this.map.set(name, String(value));
  }
}

/**
 * The desk's own records: issued warrants, what each merchant has spent, and revocations.
 *
 * This is the issuer's and the merchant's own bookkeeping, not part of a warrant: a real
 * deployment would publish a revocation feed and keep spent IDs at the merchant.
 */
export class DeskStore {
  constructor(storage) {
    this.storage = storage || (typeof localStorage !== "undefined" ? localStorage : new MemoryStorage());
  }

  /** Read the records, filling in any part an older version did not write. */
  read() {
    let parsed = null;
    try {
      parsed = JSON.parse(this.storage.getItem(STORAGE_KEY) || "null");
    } catch {
      parsed = null;
    }
    const state = parsed && typeof parsed === "object" ? parsed : {};
    return {
      warrants: state.warrants && typeof state.warrants === "object" ? state.warrants : {},
      consumed: state.consumed && typeof state.consumed === "object" ? state.consumed : {},
      revoked: state.revoked && typeof state.revoked === "object" ? state.revoked : {},
      receipts: Array.isArray(state.receipts) ? state.receipts : [],
    };
  }

  /** Replace the records. */
  write(state) {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(state));
  }
}

/**
 * Keep the issuer's key in this browser.
 *
 * The private key is stored as a non-extractable CryptoKey in IndexedDB: it can sign, and
 * no script can read it back out. The public key and its thumbprint are kept as text so
 * the page can show them.
 */
export class IssuerKey {
  constructor() {
    this.cache = null;
    this.persisted = false;
  }

  /** Open the key database, or null when this browser has no IndexedDB. */
  static openDatabase() {
    if (typeof indexedDB === "undefined") {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const request = indexedDB.open(KEY_DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(KEY_DB_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    });
  }

  /** Read one record from the key database. */
  static async readRecord(database, name) {
    return new Promise((resolve) => {
      const transaction = database.transaction(KEY_DB_STORE, "readonly");
      const request = transaction.objectStore(KEY_DB_STORE).get(name);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => resolve(null);
    });
  }

  /** Write one record to the key database. */
  static async writeRecord(database, name, value) {
    return new Promise((resolve) => {
      const transaction = database.transaction(KEY_DB_STORE, "readwrite");
      transaction.objectStore(KEY_DB_STORE).put(value, name);
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => resolve(false);
    });
  }

  /**
   * Load the browser's key if it already exists, without making one.
   *
   * :return: The same shape as ensure(), or null when this browser has no key yet.
   */
  async peek() {
    if (this.cache) {
      return this.cache;
    }
    const database = await IssuerKey.openDatabase();
    if (!database) {
      return null;
    }
    const record = await IssuerKey.readRecord(database, KEY_DB_STORE);
    if (!record || !record.publicJwk) {
      return null;
    }
    this.cache = {
      privateKey: record.privateKey,
      publicJwk: record.publicJwk,
      fingerprint: await keyThumbprint(record.publicJwk),
      createdAt: record.createdAt,
      persisted: true,
    };
    this.persisted = true;
    return this.cache;
  }

  /**
   * Load the browser's key, or make the first one.
   *
   * :return: {publicJwk, fingerprint, createdAt, persisted}.
   */
  async ensure() {
    if (this.cache) {
      return this.cache;
    }
    const database = await IssuerKey.openDatabase();
    if (database) {
      const record = await IssuerKey.readRecord(database, KEY_DB_STORE);
      if (record && record.publicJwk) {
        const fingerprint = await keyThumbprint(record.publicJwk);
        this.cache = {
          privateKey: record.privateKey,
          publicJwk: record.publicJwk,
          fingerprint: fingerprint,
          createdAt: record.createdAt,
          persisted: true,
        };
        this.persisted = true;
        return this.cache;
      }
    }
    const generated = await generateIssuerKey();
    const fingerprint = await keyThumbprint(generated.publicJwk);
    const createdAt = new Date().toISOString();
    const record = { privateKey: generated.privateKey, publicJwk: generated.publicJwk, createdAt: createdAt };
    const saved = database ? await IssuerKey.writeRecord(database, KEY_DB_STORE, record) : false;
    this.cache = {
      privateKey: generated.privateKey,
      publicJwk: generated.publicJwk,
      fingerprint: fingerprint,
      createdAt: createdAt,
      persisted: saved,
    };
    this.persisted = saved;
    return this.cache;
  }
}

/**
 * The page object: the state the page shows and every operation on it.
 *
 * An operation refuses bad input by returning {ok: false, reason} and changing nothing. It
 * throws only when something unexpected breaks, which the assistant reports as an unknown
 * outcome.
 */
export class WarrantDeskPage {
  constructor(options = {}) {
    this.store = options.store || new DeskStore();
    this.key = options.key || new IssuerKey();
    this.now = options.now || (() => Date.now());
    this.checkout = { merchant: MERCHANTS[0].origin, carts: {} };
    this.lastIssued = null;
    this.lastVerification = null;
    this.lastReceipt = null;
  }

  /** The current time in milliseconds. */
  time() {
    return this.now();
  }

  /** The catalogue for one merchant, or null. */
  merchant(origin) {
    return MERCHANTS.find((entry) => entry.origin === origin) || null;
  }

  /** The agent record for one id, or null. */
  agent(id) {
    return AGENTS.find((entry) => entry.id === id) || null;
  }

  /** The till's lines for the current merchant: item, quantity and line total. */
  checkoutLines() {
    const merchant = this.merchant(this.checkout.merchant) || MERCHANTS[0];
    const cart = this.checkout.carts[merchant.origin] || {};
    const lines = merchant.items.map((item) => {
      const quantity = Number(cart[item.id] || 0);
      return { id: item.id, name: item.name, unitKrw: item.unitKrw, quantity: quantity, lineKrw: quantity * item.unitKrw };
    });
    const totalKrw = lines.reduce((total, line) => total + line.lineKrw, 0);
    return { merchant: merchant, lines: lines, totalKrw: totalKrw };
  }

  /** Set how many of one item the till holds. Page-only: no agent needs to fill a basket. */
  setQuantity(itemId, quantity) {
    const merchant = this.merchant(this.checkout.merchant) || MERCHANTS[0];
    const item = merchant.items.find((entry) => entry.id === itemId);
    if (!item) {
      return { ok: false, reason: `"${itemId}" is not one of ${merchant.name}'s items.` };
    }
    const count = Number(quantity);
    if (!Number.isInteger(count) || count < 0 || count > 20) {
      return { ok: false, reason: "Choose between 0 and 20 of an item." };
    }
    const cart = this.checkout.carts[merchant.origin] || {};
    cart[itemId] = count;
    this.checkout.carts[merchant.origin] = cart;
    return { ok: true, totalKrw: this.checkoutLines().totalKrw };
  }

  /** Choose which merchant's till is shown. Page-only. */
  setMerchant(origin) {
    if (!this.merchant(origin)) {
      return { ok: false, reason: "That merchant is not in this demo." };
    }
    this.checkout.merchant = origin;
    return { ok: true };
  }

  /** One warrant record as the page shows it, with its status worked out. */
  describeRecord(record, records) {
    const payload = record.payload || {};
    const summary = summarize(payload) || {};
    const nowSeconds = Math.floor(this.time() / 1000);
    const ledger = records || this.store.read();
    const consumed = (ledger.consumed || {})[record.jti] || null;
    const revoked = (ledger.revoked || {})[record.jti] || null;
    let status = "active";
    if (revoked) {
      status = "revoked";
    } else if (consumed) {
      status = "used";
    } else if (Number(payload.exp) <= nowSeconds) {
      status = "expired";
    }
    return {
      jti: record.jti,
      status: status,
      agent: summary.agent,
      agentName: (this.agent(summary.agent) || {}).name || summary.agent,
      merchants: summary.merchants,
      amountKrw: summary.amountKrw,
      currency: summary.currency,
      issuedAt: summary.issuedAt,
      expiresAt: summary.expiresAt,
      expiresAtMs: Number(payload.exp) * 1000,
      singleUse: summary.singleUse,
      label: summary.label,
      consumedAt: consumed ? new Date(consumed.at).toISOString() : null,
      consumedAmountKrw: consumed ? consumed.amountKrw : null,
      revokedAt: revoked ? new Date(revoked.at).toISOString() : null,
      revokeReason: revoked ? revoked.reason : null,
      token: record.token,
    };
  }

  /**
   * The page state. Everything an agent needs to answer is here, read fresh each time.
   */
  getState() {
    const records = this.store.read();
    const checkout = this.checkoutLines();
    const self = this;
    const warrants = Object.values(records.warrants)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map((record) => self.describeRecord(record, records));
    const issuer = this.key.cache
      ? {
        fingerprint: this.key.cache.fingerprint,
        createdAt: this.key.cache.createdAt,
        persisted: this.key.cache.persisted,
        ready: true,
      }
      : { fingerprint: null, createdAt: null, persisted: false, ready: false };
    return {
      now: new Date(this.time()).toISOString(),
      issuer: issuer,
      limits: {
        maxAmountKrw: LIMITS.maxAmountKrw,
        maxHours: LIMITS.maxHours,
        minHours: LIMITS.minHours,
      },
      agents: AGENTS.map((agent) => ({ id: agent.id, name: agent.name, does: agent.does })),
      merchants: MERCHANTS.map((merchant) => ({
        origin: merchant.origin,
        name: merchant.name,
        note: merchant.note,
        items: merchant.items.map((item) => ({ id: item.id, name: item.name, unitKrw: item.unitKrw })),
      })),
      checkout: {
        merchant: checkout.merchant.origin,
        merchantName: checkout.merchant.name,
        lines: checkout.lines.filter((line) => line.quantity > 0),
        totalKrw: checkout.totalKrw,
      },
      warrants: warrants,
      lastIssued: this.lastIssued,
      lastVerification: this.lastVerification,
      lastReceipt: this.lastReceipt,
      counts: {
        active: warrants.filter((warrant) => warrant.status === "active").length,
        used: warrants.filter((warrant) => warrant.status === "used").length,
        revoked: warrants.filter((warrant) => warrant.status === "revoked").length,
        expired: warrants.filter((warrant) => warrant.status === "expired").length,
      },
    };
  }

  /**
   * Check an issue request without signing anything, for a confirmation dialog.
   *
   * :param args: The same arguments issueWarrant takes.
   * :return: {ok, reason?} plus the details a person should see before signing.
   */
  checkIssue(args = {}) {
    let payload;
    try {
      payload = buildPayload({
        agentId: args.agentId,
        merchants: [args.merchantOrigin],
        amountKrw: args.amountKrw,
        hours: args.durationHours,
        singleUse: args.singleUse,
        label: args.label,
      }, this.time());
    } catch (error) {
      if (error instanceof WarrantFormatError) {
        return { ok: false, reason: error.message };
      }
      throw error;
    }
    return {
      ok: true,
      jti: payload.jti,
      details: {
        "Agent": (this.agent(payload.sub) || {}).name || payload.sub,
        "Merchant": (this.merchant(payload.aud[0]) || {}).name || payload.aud[0],
        "Limit": formatKrw(payload.scopes[0].max),
        "Expires": new Date(payload.exp * 1000).toLocaleString("en-GB", { timeZoneName: "short" }),
        "May be used": payload.single_use ? "Once" : "Until it expires",
        ...(payload.label ? { "Note": payload.label } : {}),
      },
    };
  }

  /**
   * Sign a warrant with the visitor's key and keep it in the ledger.
   *
   * :param args: agentId, merchantOrigin, amountKrw, durationHours, singleUse, label.
   * :return: {ok: true, jti, token, summary} or {ok: false, reason}.
   */
  async issueWarrant(args = {}) {
    const checked = this.checkIssue(args);
    if (!checked.ok) {
      return { ok: false, reason: checked.reason };
    }
    const key = await this.key.ensure();
    const payload = buildPayload({
      agentId: args.agentId,
      merchants: [args.merchantOrigin],
      amountKrw: args.amountKrw,
      hours: args.durationHours,
      singleUse: args.singleUse,
      label: args.label,
    }, this.time());
    const token = await signWarrant(payload, key.privateKey, key.publicJwk);
    const records = this.store.read();
    records.warrants[payload.jti] = {
      jti: payload.jti,
      token: token,
      payload: payload,
      createdAt: this.time(),
    };
    this.store.write(records);
    this.lastIssued = {
      jti: payload.jti,
      token: token,
      summary: summarize(payload),
      merchantName: (this.merchant(payload.aud[0]) || {}).name || payload.aud[0],
      agentName: (this.agent(payload.sub) || {}).name || payload.sub,
    };
    return { ok: true, jti: payload.jti, token: token, summary: this.lastIssued.summary };
  }

  /**
   * Revoke a warrant. Revocation cannot be undone, so the runtime asks the visitor first.
   *
   * :param args: jti, and an optional reason.
   * :return: {ok: true, jti} or {ok: false, reason}.
   */
  revokeWarrant(args = {}) {
    const jti = String(args.jti || "").trim();
    const records = this.store.read();
    const record = records.warrants[jti];
    if (!record) {
      return { ok: false, reason: "No warrant in this browser has that ID." };
    }
    if (records.revoked[jti]) {
      return { ok: false, reason: "That warrant is already revoked." };
    }
    const reason = String(args.reason || "").slice(0, 120);
    records.revoked[jti] = { at: this.time(), reason: reason };
    this.store.write(records);
    return { ok: true, jti: jti, revokedAt: new Date(this.time()).toISOString() };
  }

  /**
   * Look up a warrant by ID in the ledger.
   *
   * :param jti: The warrant ID.
   * :return: The stored token, or null.
   */
  tokenFor(jti) {
    const records = this.store.read();
    const record = records.warrants[String(jti || "").trim()];
    return record ? record.token : null;
  }

  /**
   * Verify a warrant as the till's merchant.
   *
   * :param args: token (or jti), optional merchantOrigin, action, amountKrw.
   * :return: The verification result, ready for the page and the assistant.
   */
  async verifyWarrant(args = {}) {
    const token = args.token || (args.jti ? this.tokenFor(args.jti) : null);
    if (!token) {
      return { ok: false, reason: "Give the warrant text, or the ID of a warrant in this browser." };
    }
    const records = this.store.read();
    const merchantOrigin = args.merchantOrigin || this.checkout.merchant;
    const amount = args.amountKrw === undefined || args.amountKrw === null
      ? this.checkoutLines().totalKrw
      : Number(args.amountKrw);
    const result = await verifyWarrant(token, {
      now: this.time(),
      merchant: merchantOrigin,
      action: args.action || "purchase",
      amount: amount,
      consumed: records.consumed,
      revoked: records.revoked,
    });
    const summary = result.summary;
    if (summary && summary.jti && records.warrants[summary.jti]) {
      result.known = true;
      result.recordStatus = this.describeRecord(records.warrants[summary.jti], records).status;
    } else {
      result.known = false;
    }
    result.merchantOrigin = merchantOrigin;
    result.merchantName = (this.merchant(merchantOrigin) || {}).name || merchantOrigin;
    result.amountKrw = amount;
    result.at = new Date(this.time()).toISOString();
    this.lastVerification = {
      verdict: result.verdict,
      merchantName: result.merchantName,
      amountKrw: amount,
      at: result.at,
      jti: summary ? summary.jti : null,
      token: token,
      checks: result.checks,
      failed: result.checks.filter((check) => check.status !== "pass").map((check) => `${check.label}: ${check.detail}`),
    };
    return { ok: true, ...result };
  }

  /**
   * Charge the till to a warrant: verify, then spend the warrant's ID so it cannot be
   * used again. Money moves in this demo only, but the replay protection is real.
   *
   * :param args: token (or jti), and an optional expectedTotalKrw the visitor saw.
   * :return: {ok: true, receipt} or {ok: false, reason, checks?}.
   */
  async payWithWarrant(args = {}) {
    const token = args.token || (args.jti ? this.tokenFor(args.jti) : null);
    if (!token) {
      return { ok: false, reason: "Give the warrant text, or the ID of a warrant in this browser." };
    }
    const checkout = this.checkoutLines();
    if (checkout.totalKrw <= 0) {
      return { ok: false, reason: "The till is empty. Add something to the basket first." };
    }
    if (args.expectedTotalKrw !== undefined && args.expectedTotalKrw !== null
      && Number(args.expectedTotalKrw) !== checkout.totalKrw) {
      return { ok: false, reason: `The basket total is now ${formatKrw(checkout.totalKrw)}, not ${formatKrw(args.expectedTotalKrw)}.` };
    }
    const verification = await this.verifyWarrant({
      token: token,
      merchantOrigin: checkout.merchant.origin,
      amountKrw: checkout.totalKrw,
    });
    if (!verification.ok || verification.verdict !== "valid") {
      return {
        ok: false,
        reason: "The till refused this warrant. Nothing was charged.",
        checks: verification.checks || [],
        failed: (verification.checks || []).filter((check) => check.status !== "pass").map((check) => check.detail),
      };
    }
    const records = this.store.read();
    const jti = verification.summary.jti;
    if (records.consumed[jti]) {
      return { ok: false, reason: "That warrant was already used at this merchant." };
    }
    const at = this.time();
    records.consumed[jti] = { at: at, amountKrw: checkout.totalKrw, by: checkout.merchant.origin };
    const receipt = {
      receiptId: `R-${jti.slice(0, 8).toUpperCase()}`,
      jti: jti,
      merchant: checkout.merchant.origin,
      merchantName: checkout.merchant.name,
      amountKrw: checkout.totalKrw,
      at: new Date(at).toISOString(),
      lines: checkout.lines.filter((line) => line.quantity > 0).map((line) => `${line.quantity} × ${line.name}`),
      agent: verification.summary.agent,
      checks: verification.checks,
    };
    records.receipts = [receipt, ...records.receipts].slice(0, 20);
    this.store.write(records);
    // The basket is bought: put it back to empty so the page shows the next visit cleanly.
    this.checkout.carts[checkout.merchant.origin] = {};
    this.lastReceipt = receipt;
    return { ok: true, receipt: receipt };
  }

  /** Amount a warrant allows, in won, or 0 when it cannot be read. */
  static limitOf(token) {
    try {
      const payload = JSON.parse(atob(token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")));
      const scope = (payload.scopes || []).find((item) => item && item.action === "purchase");
      return scope ? Number(scope.max) : 0;
    } catch {
      return 0;
    }
  }
}

/**
 * The view: plain DOM rendering for the page's four parts. It reads from the page object
 * and never changes state, so the page works the same without it.
 */
export class WarrantDeskView {
  constructor(page) {
    this.page = page;
    this.byId = (id) => (typeof document === "undefined" ? null : document.getElementById(id));
  }

  /** Escape text for HTML. */
  static escape(text) {
    return String(text === undefined || text === null ? "" : text)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  /** Draw every part of the page. */
  renderAll() {
    this.renderKey();
    this.renderLedger();
    this.renderTill();
    this.renderIssued();
    this.renderReceipt();
    this.renderChecks();
  }

  /** Show who the issuer is: the fingerprint of this browser's key. */
  renderKey() {
    const target = this.byId("key-state");
    if (!target) {
      return;
    }
    const issuer = this.page.getState().issuer;
    if (!issuer.ready) {
      target.innerHTML = "<span class=\"pill pill-wait\">Not created yet</span> Your key is made in this browser the first time you sign, and is never uploaded.";
      return;
    }
    const persisted = issuer.persisted
      ? "Stored in this browser only."
      : "This browser gave no storage, so the key lasts until this tab closes.";
    target.innerHTML = `<span class="pill pill-ok">Ready</span> <code>${WarrantDeskView.escape(issuer.fingerprint.slice(0, 22))}…</code><br><span class="muted">${WarrantDeskView.escape(persisted)} Created ${WarrantDeskView.escape(new Date(issuer.createdAt).toLocaleString("en-GB"))}.</span>`;
  }

  /** Draw the ledger of warrants issued in this browser. */
  renderLedger() {
    const target = this.byId("ledger");
    if (!target) {
      return;
    }
    const state = this.page.getState();
    if (state.warrants.length === 0) {
      target.innerHTML = "<p class=\"empty\">No warrants yet. Sign one above and it appears here.</p>";
      return;
    }
    const rows = state.warrants.map((warrant) => {
      const canRevoke = warrant.status === "active";
      const expires = new Date(warrant.expiresAtMs).toLocaleString("en-GB");
      return `<tr class="row-${WarrantDeskView.escape(warrant.status)}">
        <td><strong>${WarrantDeskView.escape(warrant.agentName)}</strong><br><span class="muted">${WarrantDeskView.escape(warrant.merchants.join(", "))}</span></td>
        <td>${formatKrw(warrant.amountKrw)}</td>
        <td>${WarrantDeskView.escape(warrant.singleUse ? "Once" : "Repeatable")}</td>
        <td>${WarrantDeskView.escape(expires)}</td>
        <td><span class="tag tag-${WarrantDeskView.escape(warrant.status)}">${WarrantDeskView.escape(warrant.status)}</span></td>
        <td>${canRevoke ? `<button type="button" class="link-button" data-revoke="${WarrantDeskView.escape(warrant.jti)}">Revoke</button>` : ""}</td>
      </tr>`;
    }).join("");
    target.innerHTML = `<table class="ledger-table">
      <thead><tr><th>Agent and merchant</th><th>Limit</th><th>Use</th><th>Expires</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
    for (const button of target.querySelectorAll("[data-revoke]")) {
      button.addEventListener("click", async () => {
        const result = this.page.revokeWarrant({ jti: button.dataset.revoke, reason: "revoked on the desk" });
        if (!result.ok) {
          window.alert(result.reason);
        }
        this.renderLedger();
      });
    }
  }

  /** Draw the till: the basket, the merchant switch and the warrant box. */
  renderTill() {
    const target = this.byId("till-body");
    if (!target) {
      return;
    }
    const checkout = this.page.checkoutLines();
    const options = MERCHANTS.map((merchant) => `<option value="${WarrantDeskView.escape(merchant.origin)}"${merchant.origin === checkout.merchant.origin ? " selected" : ""}>${WarrantDeskView.escape(merchant.name)}</option>`).join("");
    const items = checkout.merchant.items.map((item) => {
      const line = checkout.lines.find((entry) => entry.id === item.id);
      return `<li class="till-item">
        <span class="till-name">${WarrantDeskView.escape(item.name)}<br><span class="muted">${formatKrw(item.unitKrw)} each</span></span>
        <input type="number" min="0" max="20" value="${line.quantity}" data-item="${WarrantDeskView.escape(item.id)}" aria-label="${WarrantDeskView.escape(item.name)} quantity">
      </li>`;
    }).join("");
    target.innerHTML = `
      <p class="till-note">This till stands in for a shop's checkout. It checks warrants by itself, from the token, with no call to this page's server.</p>
      <label class="field"><span>Checking as</span><select id="till-merchant">${options}</select></label>
      <ul class="till-items">${items}</ul>
      <p class="till-total">Total <strong>${formatKrw(checkout.totalKrw)}</strong></p>
      <label class="field"><span>Warrant</span><textarea id="till-token" rows="3" placeholder="Paste a warrant, or pick one from the ledger below."></textarea></label>
      <div class="button-row">
        <button type="button" id="till-check" class="secondary">Check this warrant</button>
        <button type="button" id="till-pay" class="primary">Pay ${formatKrw(checkout.totalKrw)}</button>
      </div>
      <p class="muted small">Paying spends the warrant's ID at this merchant, so a single-use warrant cannot be presented twice.</p>`;
    target.querySelector("#till-merchant").addEventListener("change", (event) => {
      this.page.setMerchant(event.target.value);
      this.renderTill();
    });
    for (const input of target.querySelectorAll("[data-item]")) {
      // Show the new total while the visitor types, without redrawing the basket under them.
      input.addEventListener("input", () => {
        const total = target.querySelector(".till-total strong");
        if (total) {
          const merchant = this.page.checkoutLines().merchant;
          const cart = this.page.checkout.carts[merchant.origin] || {};
          let sum = 0;
          for (const item of merchant.items) {
            sum += item.unitKrw * Number(cart[item.id] || 0);
          }
          // Count what is typed but not yet committed, so the number follows the field.
          const typed = Number(input.value);
          const committed = Number(cart[input.dataset.item] || 0);
          if (Number.isFinite(typed)) {
            const item = merchant.items.find((entry) => entry.id === input.dataset.item);
            sum += item.unitKrw * (typed - committed);
          }
          total.textContent = formatKrw(Math.max(0, sum));
        }
      });
      input.addEventListener("change", () => {
        this.page.setQuantity(input.dataset.item, Number(input.value));
        this.renderTill();
        this.renderChecks();
      });
    }
    target.querySelector("#till-check").addEventListener("click", async () => {
      const token = target.querySelector("#till-token").value.trim();
      const result = await this.page.verifyWarrant({ token: token });
      this.renderChecks(result);
    });
    target.querySelector("#till-pay").addEventListener("click", async () => {
      const token = target.querySelector("#till-token").value.trim();
      const total = this.page.checkoutLines().totalKrw;
      const result = await this.page.payWithWarrant({ token: token, expectedTotalKrw: total });
      if (!result.ok) {
        // Show why it was refused, and every check behind the refusal.
        this.renderChecks({
          verdict: "invalid",
          checks: result.checks || [],
          merchantName: this.page.checkoutLines().merchant.name,
          amountKrw: total,
          note: result.reason,
        });
        return;
      }
      this.clearChecks();
      this.renderReceipt();
      this.renderLedger();
      this.renderTill();
    });
  }

  /** Show the warrant just signed, with a copy button. */
  renderIssued() {
    const target = this.byId("issued");
    if (!target) {
      return;
    }
    const issued = this.page.lastIssued;
    if (!issued) {
      target.innerHTML = "<p class=\"empty\">Signed warrants appear here, ready to hand to a merchant.</p>";
      return;
    }
    const summary = issued.summary;
    target.innerHTML = `
      <div class="card issued-card">
        <p class="eyebrow">Signed warrant</p>
        <p class="issued-head"><strong>${formatKrw(summary.amountKrw)}</strong> for ${WarrantDeskView.escape(issued.agentName)} at ${WarrantDeskView.escape(issued.merchantName)}</p>
        <p class="muted small">Expires ${WarrantDeskView.escape(new Date(summary.expiresAt).toLocaleString("en-GB"))} · ${summary.singleUse ? "single use" : "repeatable"} · ID ${WarrantDeskView.escape(summary.jti)}</p>
        <textarea id="issued-token" rows="4" readonly>${WarrantDeskView.escape(issued.token)}</textarea>
        <div class="button-row">
          <button type="button" id="issued-copy" class="secondary">Copy warrant</button>
          <button type="button" id="issued-to-till" class="secondary">Send to the till</button>
        </div>
      </div>`;
    target.querySelector("#issued-copy").addEventListener("click", async () => {
      const field = target.querySelector("#issued-token");
      field.select();
      try {
        await navigator.clipboard.writeText(field.value);
        target.querySelector("#issued-copy").textContent = "Copied";
      } catch {
        target.querySelector("#issued-copy").textContent = "Select and copy";
      }
    });
    target.querySelector("#issued-to-till").addEventListener("click", () => {
      const till = this.byId("till-token");
      if (till) {
        till.value = issued.token;
        till.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
  }

  /** Draw the check list from the till's last answer. */
  renderChecks(result) {
    const target = this.byId("till-result");
    if (!target) {
      return;
    }
    const verification = result || this.page.lastVerification;
    if (!verification) {
      target.innerHTML = "";
      return;
    }
    const checks = verification.checks || [];
    const verdict = verification.verdict;
    const items = checks.map((check) => `<li class="check check-${WarrantDeskView.escape(check.status)}">
      <span class="check-mark" aria-hidden="true">${check.status === "pass" ? "✓" : "✗"}</span>
      <span><strong>${WarrantDeskView.escape(check.label)}</strong><br><span class="muted">${WarrantDeskView.escape(check.detail)}</span></span>
    </li>`).join("");
    const head = verdict === "valid"
      ? `<p class="verdict verdict-ok">Valid for ${WarrantDeskView.escape(verification.merchantName || "")} · ${formatKrw(verification.amountKrw || 0)}</p>`
      : `<p class="verdict verdict-bad">Refused · ${checks.filter((check) => check.status !== "pass").length} check${checks.filter((check) => check.status !== "pass").length === 1 ? "" : "s"} failed</p>`;
    const note = verification.note
      ? `<p class="till-note-strong">${WarrantDeskView.escape(verification.note)}</p>`
      : "";
    target.innerHTML = `${note}${head}${checks.length ? `<ul class="checks">${items}</ul>` : ""}`;
  }

  /** Clear the till's answer, such as after a payment has been charged. */
  clearChecks() {
    const target = this.byId("till-result");
    if (target) {
      target.innerHTML = "";
    }
  }

  /** Show the receipt of a paid basket. */
  renderReceipt() {
    const target = this.byId("receipt");
    if (!target) {
      return;
    }
    const receipt = this.page.lastReceipt;
    if (!receipt) {
      target.innerHTML = "";
      return;
    }
    target.innerHTML = `<div class="card receipt-card">
      <p class="eyebrow">Paid</p>
      <h3>${formatKrw(receipt.amountKrw)} at ${WarrantDeskView.escape(receipt.merchantName)}</h3>
      <p class="muted small">Receipt ${WarrantDeskView.escape(receipt.receiptId)} · warrant ${WarrantDeskView.escape(receipt.jti)} · ${WarrantDeskView.escape(new Date(receipt.at).toLocaleString("en-GB"))}</p>
      <p>${receipt.lines.map((line) => WarrantDeskView.escape(line)).join(" · ")}</p>
      <p class="muted small">This warrant's ID is now spent at this merchant, so presenting it again is refused.</p>
    </div>`;
  }
}

/** The page object this site publishes, and the view that draws it. */
export const App = {
  page: new WarrantDeskPage(),
  view: null,

  /**
   * Walk a visitor through the whole loop with real operations: fill the basket, sign a
   * warrant, check it at the till. It stops before paying, so the last press is the
   * visitor's own.
   *
   * :return: The verification result, or null when the page could not run it.
   */
  async runDemonstration() {
    const note = typeof document === "undefined" ? null : document.getElementById("run-demo-note");
    const merchant = MERCHANTS[0].origin;
    App.page.setMerchant(merchant);
    App.page.setQuantity("sourdough", 1);
    App.page.setQuantity("coffee", 1);
    const issued = await App.page.issueWarrant({
      agentId: "mira.shopping",
      merchantOrigin: merchant,
      amountKrw: 60000,
      durationHours: 24,
      singleUse: true,
      label: "Groceries for the week",
    });
    if (!issued.ok) {
      if (note) {
        note.textContent = issued.reason;
        note.className = "field-note refusal";
      }
      return null;
    }
    if (App.view) {
      App.view.renderIssued();
      App.view.renderLedger();
      App.view.renderKey();
      App.view.renderTill();
      const field = document.getElementById("till-token");
      if (field) {
        field.value = issued.token;
      }
    }
    const verified = await App.page.verifyWarrant({ token: issued.token, merchantOrigin: merchant });
    if (App.view) {
      App.view.renderChecks(verified);
    }
    if (note) {
      note.textContent = "Basket filled, warrant signed, every check run. Press Pay at the till to spend it.";
      note.className = "field-note ok";
    }
    if (typeof document !== "undefined") {
      document.getElementById("till")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
    return verified;
  },

  /** Wire the page's forms and buttons. Safe to call once the document exists. */
  init() {
    if (typeof document === "undefined") {
      return;
    }
    App.view = new WarrantDeskView(App.page);
    App.view.renderAll();
    // Show the key this browser already holds, if it holds one.
    App.page.key.peek().then(() => {
      if (App.view) {
        App.view.renderKey();
      }
    }).catch(() => {});
    const year = document.getElementById("footer-year");
    if (year) {
      year.textContent = String(new Date().getFullYear());
    }
    const demo = document.getElementById("run-demo");
    if (demo) {
      demo.addEventListener("click", async () => {
        await App.runDemonstration();
      });
    }
    const form = document.getElementById("issue-form");
    if (form) {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const data = new FormData(form);
        const result = await App.page.issueWarrant({
          agentId: data.get("agentId"),
          merchantOrigin: data.get("merchantOrigin"),
          amountKrw: Number(data.get("amountKrw")),
          durationHours: Number(data.get("durationHours")),
          singleUse: data.get("singleUse") === "on",
          label: data.get("label") || "",
        });
        const note = document.getElementById("issue-note");
        if (!result.ok) {
          if (note) {
            note.textContent = result.reason;
            note.className = "field-note refusal";
          }
          return;
        }
        if (note) {
          note.textContent = "Signed in this browser. The private key never left it.";
          note.className = "field-note ok";
        }
        App.view.renderIssued();
        App.view.renderLedger();
        App.view.renderKey();
      });
    }
  },
};

// Boot only in a browser: Node tests import this file for its page object, with a DOM
// stand-in, and call the operations directly.
if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => App.init());
  } else {
    App.init();
  }
}

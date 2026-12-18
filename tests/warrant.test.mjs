// Tests for the warrant format and its checker. These need no browser and no model:
// they sign real tokens with Web Crypto and check what a merchant would see.
import assert from "node:assert/strict";
import test from "node:test";
import {
  WarrantFormatError,
  base64urlEncode,
  buildPayload,
  encodeJson,
  keyThumbprint,
  generateIssuerKey,
  parseToken,
  scopeCovers,
  signWarrant,
  summarize,
  verifyWarrant,
} from "../warrant.js";

const MERCHANT = "https://marrow-market.example";
const OTHER_MERCHANT = "https://little-oven.example";
const FIXED = Date.UTC(2026, 11, 18, 0, 0, 0); // 2026-12-18T00:00:00Z

/** Build, sign and return one warrant for the tests. */
async function makeWarrant(overrides = {}) {
  const key = await generateIssuerKey();
  const request = {
    agentId: "mira.shopping",
    merchants: [MERCHANT],
    amountKrw: 60000,
    hours: 24,
    singleUse: true,
    label: "Groceries for the week",
    ...overrides,
  };
  const payload = buildPayload(request, FIXED);
  const token = await signWarrant(payload, key.privateKey, key.publicJwk);
  return { key, payload, token };
}

/** The checks that failed, by id. */
function failed(result) {
  return result.checks.filter((check) => check.status !== "pass").map((check) => check.id);
}

test("a signed warrant passes every check a merchant runs", async () => {
  const { token, payload } = await makeWarrant();
  const result = await verifyWarrant(token, {
    merchant: MERCHANT,
    amount: 42500,
    now: FIXED + 60_000,
  });
  assert.equal(result.verdict, "valid");
  assert.deepEqual(failed(result), []);
  assert.equal(result.checks.length, 11);
  assert.equal(result.summary.amountKrw, 60000);
  assert.equal(result.summary.agent, "mira.shopping");
  assert.equal(result.summary.jti, payload.jti);
  assert.match(result.checks.find((check) => check.id === "scope").detail, /₩42,500/);
});

test("the summary names the agent, merchant, limit and dates", async () => {
  const { token } = await makeWarrant();
  const parsed = parseToken(token);
  const summary = summarize(parsed.payload);
  assert.deepEqual(summary.merchants, [MERCHANT]);
  assert.equal(summary.amountKrw, 60000);
  assert.equal(summary.currency, "KRW");
  assert.equal(summary.expiresAt, "2026-12-19T00:00:00Z");
  assert.equal(summary.singleUse, true);
  assert.equal(summary.label, "Groceries for the week");
});

test("a changed document fails the signature", async () => {
  const { token } = await makeWarrant();
  const parts = token.split(".");
  const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  payload.scopes[0].max = 500000;
  const forged = `${parts[0]}.${encodeJson(payload)}.${parts[2]}`;
  const result = await verifyWarrant(forged, { merchant: MERCHANT, amount: 490000, now: FIXED });
  assert.equal(result.verdict, "invalid");
  assert.deepEqual(failed(result), ["signature"]);
});

test("a token that names another algorithm is refused", async () => {
  const { token } = await makeWarrant();
  const parts = token.split(".");
  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  header.alg = "none";
  const unsigned = `${encodeJson(header)}.${parts[1]}.`;
  const result = await verifyWarrant(unsigned, { merchant: MERCHANT, amount: 1000, now: FIXED });
  assert.equal(result.verdict, "invalid");
  assert.ok(failed(result).includes("algorithm"));
  assert.ok(failed(result).includes("signature"));
});

test("a key ID that does not match its key fails", async () => {
  const { token } = await makeWarrant();
  const parts = token.split(".");
  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  header.kid = base64urlEncode(new Uint8Array(32));
  const result = await verifyWarrant(`${encodeJson(header)}.${parts[1]}.${parts[2]}`, {
    merchant: MERCHANT,
    amount: 1000,
    now: FIXED,
  });
  assert.equal(result.verdict, "invalid");
  // The header is part of the signed input, so renaming the key also breaks the signature.
  assert.deepEqual(failed(result), ["key", "signature"]);
});

test("an expired warrant is refused, and the reason says when it ended", async () => {
  const { token } = await makeWarrant({ hours: 2 });
  const result = await verifyWarrant(token, {
    merchant: MERCHANT,
    amount: 1000,
    now: FIXED + 3 * 3600 * 1000,
  });
  assert.equal(result.verdict, "invalid");
  assert.deepEqual(failed(result), ["time"]);
  assert.match(result.checks.find((check) => check.id === "time").detail, /Expired/);
});

test("a warrant for one merchant is refused at another", async () => {
  const { token } = await makeWarrant();
  const result = await verifyWarrant(token, { merchant: OTHER_MERCHANT, amount: 1000, now: FIXED });
  assert.equal(result.verdict, "invalid");
  assert.deepEqual(failed(result), ["audience"]);
});

test("a basket over the limit is refused, and one under it passes", async () => {
  const { token } = await makeWarrant({ amountKrw: 60000 });
  const over = await verifyWarrant(token, { merchant: MERCHANT, amount: 60001, now: FIXED });
  assert.deepEqual(failed(over), ["scope"]);
  const under = await verifyWarrant(token, { merchant: MERCHANT, amount: 60000, now: FIXED });
  assert.deepEqual(failed(under), []);
});

test("a single-use warrant cannot be presented twice", async () => {
  const { token, payload } = await makeWarrant();
  const spent = { [payload.jti]: { at: FIXED + 1000, amountKrw: 12000, by: MERCHANT } };
  const result = await verifyWarrant(token, { merchant: MERCHANT, amount: 12000, now: FIXED + 2000, consumed: spent });
  assert.equal(result.verdict, "invalid");
  assert.deepEqual(failed(result), ["replay"]);
});

test("a repeatable warrant still passes after a purchase", async () => {
  const { token, payload } = await makeWarrant({ singleUse: false });
  const spent = { [payload.jti]: { at: FIXED + 1000, amountKrw: 12000, by: MERCHANT } };
  const result = await verifyWarrant(token, { merchant: MERCHANT, amount: 12000, now: FIXED + 2000, consumed: spent });
  assert.equal(result.verdict, "valid");
});

test("a revoked warrant is refused", async () => {
  const { token, payload } = await makeWarrant();
  const revoked = { [payload.jti]: { at: FIXED + 1000, reason: "no longer needed" } };
  const result = await verifyWarrant(token, { merchant: MERCHANT, amount: 1000, now: FIXED + 2000, revoked });
  assert.equal(result.verdict, "invalid");
  assert.deepEqual(failed(result), ["revocation"]);
  assert.match(result.checks.find((check) => check.id === "revocation").detail, /no longer needed/);
});

test("a merchant that pinned another issuer refuses this key", async () => {
  const { token, key } = await makeWarrant();
  const fingerprint = await keyThumbprint(key.publicJwk);
  const same = await verifyWarrant(token, { merchant: MERCHANT, amount: 1000, now: FIXED, pinnedIssuer: fingerprint });
  assert.equal(same.verdict, "valid");
  const other = await verifyWarrant(token, {
    merchant: MERCHANT,
    amount: 1000,
    now: FIXED,
    pinnedIssuer: await keyThumbprint((await generateIssuerKey()).publicJwk),
  });
  assert.equal(other.verdict, "invalid");
  assert.deepEqual(failed(other), ["issuer"]);
});

test("text that is not a warrant is reported, not thrown", async () => {
  const cases = ["", "hello", "a.b.c", "eyJ.bad.%%%"];
  for (const value of cases) {
    const result = await verifyWarrant(value, { merchant: MERCHANT });
    assert.equal(result.verdict, "invalid");
    assert.equal(result.checks[0].id, "structure");
    assert.equal(result.checks[0].status, "fail");
  }
  assert.equal((await verifyWarrant(null)).verdict, "invalid");
});

test("the desk refuses to build a warrant outside its own limits", () => {
  const base = {
    agentId: "mira.shopping",
    merchants: [MERCHANT],
    amountKrw: 1000,
    hours: 24,
    singleUse: true,
    label: "",
  };
  assert.throws(() => buildPayload({ ...base, amountKrw: 0 }, FIXED), WarrantFormatError);
  assert.throws(() => buildPayload({ ...base, amountKrw: 500001 }, FIXED), WarrantFormatError);
  assert.throws(() => buildPayload({ ...base, hours: 0 }, FIXED), WarrantFormatError);
  assert.throws(() => buildPayload({ ...base, hours: 721 }, FIXED), WarrantFormatError);
  assert.throws(() => buildPayload({ ...base, agentId: "Mira Shopping!" }, FIXED), WarrantFormatError);
  assert.throws(() => buildPayload({ ...base, merchants: ["http://marrow-market.example"] }, FIXED), WarrantFormatError);
  assert.throws(() => buildPayload({ ...base, merchants: [] }, FIXED), WarrantFormatError);
  assert.throws(() => buildPayload({ ...base, label: "x".repeat(81) }, FIXED), WarrantFormatError);
});

test("scope checks report the limit and the amount asked for", () => {
  const payload = { scopes: [{ action: "purchase", currency: "KRW", max: 30000 }] };
  assert.equal(scopeCovers(payload, "purchase", 30000).ok, true);
  assert.equal(scopeCovers(payload, "purchase", 30001).ok, false);
  assert.equal(scopeCovers(payload, "booking", 1000).ok, false);
  assert.match(scopeCovers(payload, "purchase", null).detail, /₩30,000/);
});

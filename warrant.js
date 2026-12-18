// warrant.js — signed, portable permission slips for AI agents.
//
// A warrant is a small JSON document a person signs in their own browser. It says which
// agent may do what, at which merchant, up to how much, until when, and whether it may be
// used once. Any merchant can check it offline: the signature, the limits and the replay
// state are all in the token or in the merchant's own ledger.
//
// The token is a compact JWS (RFC 7515) with ES256 (ECDSA P-256, SHA-256). Keys are made
// with Web Crypto and the private key is generated non-extractable, so no script — this
// one included — can read it out of the browser.
//
// This module runs unchanged in a browser and in Node 22 (which has Web Crypto). It takes
// its storage as an argument, so tests can hand it a plain object.

export const WARRANT_VERSION = 1;
export const ALGORITHM = "ES256";
export const TOKEN_TYPE = "warrant+jws";
export const ISSUER_PREFIX = "warrant-key:";

/** The longest a warrant may last, and the most it may authorise, in this demo. */
export const LIMITS = Object.freeze({
  maxAmountKrw: 500000,
  maxHours: 24 * 30,
  minHours: 1,
  maxLabelLength: 80,
});

/**
 * Raised when a token cannot be read at all. A check that fails is not an exception: the
 * caller gets a check list with a reason instead.
 */
export class WarrantFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = "WarrantFormatError";
  }
}

/**
 * Encode bytes as base64url without padding, as JOSE requires.
 *
 * :param bytes: A Uint8Array.
 * :return: The base64url string.
 */
export function base64urlEncode(bytes) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  const base64 = typeof btoa === "function"
    ? btoa(binary)
    : Buffer.from(bytes).toString("base64");
  return base64.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/**
 * Decode a base64url string to bytes.
 *
 * :param text: The base64url string.
 * :return: A Uint8Array.
 */
export function base64urlDecode(text) {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/")
    .padEnd(text.length + ((4 - (text.length % 4)) % 4), "=");
  if (typeof atob === "function") {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }
  return new Uint8Array(Buffer.from(padded, "base64"));
}

/**
 * Encode a JSON value as base64url text (UTF-8, no padding).
 *
 * :param value: Any JSON-serialisable value.
 * :return: The encoded string.
 */
export function encodeJson(value) {
  return base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

/**
 * Decode base64url text that holds JSON.
 *
 * :param text: The encoded string.
 * :return: The parsed value.
 * :raises WarrantFormatError: The text is not a JSON object.
 */
export function decodeJson(text) {
  let value;
  try {
    value = JSON.parse(new TextDecoder().decode(base64urlDecode(text)));
  } catch {
    throw new WarrantFormatError("This part of the token is not readable JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WarrantFormatError("This part of the token is not a JSON object.");
  }
  return value;
}

/** The Web Crypto implementation this environment offers. */
function subtle() {
  const implementation = globalThis.crypto && globalThis.crypto.subtle;
  if (!implementation) {
    throw new Error("Web Crypto is not available in this environment.");
  }
  return implementation;
}

/**
 * Work out an issuer's identity from its public key: the RFC 7638 SHA-256 thumbprint.
 *
 * The thumbprint names one key and nothing else, so a merchant can pin it. It is derived,
 * never chosen, so two keys cannot claim the same name.
 *
 * :param jwk: The public key as a JWK.
 * :return: The thumbprint as base64url text.
 */
export async function keyThumbprint(jwk) {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const digest = await subtle().digest("SHA-256", new TextEncoder().encode(canonical));
  return base64urlEncode(new Uint8Array(digest));
}

/**
 * Create a new signing key. The private key cannot be exported: it stays inside the
 * browser's key store for this origin.
 *
 * :return: The private key and the public JWK that identifies it.
 */
export async function generateIssuerKey() {
  const pair = await subtle().generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const jwk = await subtle().exportKey("jwk", pair.publicKey);
  return {
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
  };
}

/**
 * Import a public JWK so its signature can be checked.
 *
 * :param jwk: The public key as a JWK.
 * :return: A CryptoKey for verification.
 */
export async function importPublicKey(jwk) {
  return subtle().importKey(
    "jwk",
    { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
}

/**
 * Sign a warrant payload and return the compact token.
 *
 * :param payload: The claims, already validated by buildPayload().
 * :param privateKey: The issuer's non-extractable private key.
 * :param publicJwk: The matching public key, which travels in the header.
 * :return: The compact token, "header.payload.signature".
 */
export async function signWarrant(payload, privateKey, publicJwk) {
  const kid = await keyThumbprint(publicJwk);
  const header = { alg: ALGORITHM, typ: TOKEN_TYPE, kid: kid, jwk: publicJwk };
  const signingInput = `${encodeJson(header)}.${encodeJson(payload)}`;
  const signature = await subtle().sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64urlEncode(new Uint8Array(signature))}`;
}

/**
 * Read a token without trusting it.
 *
 * :param token: The compact token.
 * :return: The header, payload, signing input and signature bytes.
 * :raises WarrantFormatError: The token is not a three-part compact JWS.
 */
export function parseToken(token) {
  if (typeof token !== "string") {
    throw new WarrantFormatError("A warrant is a line of text, not a number or an object.");
  }
  const parts = token.trim().split(".");
  if (parts.length !== 3) {
    throw new WarrantFormatError("A warrant has three dot-separated parts; this one does not.");
  }
  const header = decodeJson(parts[0]);
  const payload = decodeJson(parts[1]);
  let signature;
  try {
    signature = base64urlDecode(parts[2]);
  } catch {
    throw new WarrantFormatError("The signature is not readable base64url.");
  }
  return {
    header: header,
    payload: payload,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: signature,
    token: token.trim(),
  };
}

/**
 * Make a warrant ID: 128 random bits, base64url. It is the replay key.
 *
 * :return: The ID string.
 */
export function newWarrantId() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return base64urlEncode(bytes);
}

/**
 * Build the claims for a warrant, checking every limit the desk enforces.
 *
 * :param request: agentId, merchants (origins), amountKrw, hours, singleUse, label, sub.
 * :param now: The issue time in milliseconds.
 * :return: The claims object.
 * :raises WarrantFormatError: A field is missing or outside the limits.
 */
export function buildPayload(request, now) {
  const agentId = String(request.agentId || "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(agentId)) {
    throw new WarrantFormatError("Choose the agent this warrant is for.");
  }
  const merchants = (Array.isArray(request.merchants) ? request.merchants : []).map((origin) => String(origin).trim());
  if (merchants.length === 0) {
    throw new WarrantFormatError("A warrant names at least one merchant origin.");
  }
  for (const origin of merchants) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new WarrantFormatError(`"${origin}" is not a web address.`);
    }
    if (parsed.origin !== origin || parsed.protocol !== "https:") {
      throw new WarrantFormatError(`"${origin}" must be an https origin, with no path.`);
    }
  }
  const amountKrw = Number(request.amountKrw);
  if (!Number.isInteger(amountKrw) || amountKrw < 1 || amountKrw > LIMITS.maxAmountKrw) {
    throw new WarrantFormatError(`Set a whole-won amount between 1 and ${LIMITS.maxAmountKrw.toLocaleString("en-US")}.`);
  }
  const hours = Number(request.hours);
  if (!Number.isFinite(hours) || hours < LIMITS.minHours || hours > LIMITS.maxHours) {
    throw new WarrantFormatError(`Set a duration between ${LIMITS.minHours} and ${LIMITS.maxHours} hours.`);
  }
  const label = String(request.label || "").trim();
  if (label.length > LIMITS.maxLabelLength) {
    throw new WarrantFormatError(`Keep the note under ${LIMITS.maxLabelLength} characters.`);
  }
  const issuedAt = Math.floor(now / 1000);
  return {
    v: WARRANT_VERSION,
    typ: "warrant",
    sub: agentId,
    aud: merchants,
    scopes: [{ action: "purchase", currency: "KRW", max: amountKrw }],
    iat: issuedAt,
    exp: issuedAt + Math.round(hours * 3600),
    jti: newWarrantId(),
    single_use: request.singleUse !== false,
    label: label || undefined,
    purpose: "agent-commerce",
  };
}

/**
 * Check the requested action against the warrant's scopes.
 *
 * :param payload: The warrant claims.
 * :param action: The action the merchant asks for, such as "purchase".
 * :param amount: The amount in the scope's currency, or null to check the action only.
 * :return: {ok, limit, detail}.
 */
export function scopeCovers(payload, action, amount) {
  const scopes = Array.isArray(payload.scopes) ? payload.scopes : [];
  const matching = scopes.filter((scope) => scope && scope.action === action);
  if (matching.length === 0) {
    return { ok: false, limit: 0, detail: `The warrant does not allow "${action}".` };
  }
  const limit = matching.reduce((total, scope) => total + Number(scope.max || 0), 0);
  if (amount === null || amount === undefined) {
    return { ok: true, limit: limit, detail: `Allows "${action}" up to ${formatKrw(limit)} in total.` };
  }
  const value = Number(amount);
  if (!Number.isFinite(value) || value < 0) {
    return { ok: false, limit: limit, detail: "The amount to charge is not a valid number." };
  }
  if (value > limit) {
    return {
      ok: false,
      limit: limit,
      detail: `${formatKrw(value)} is more than the ${formatKrw(limit)} this warrant allows.`,
    };
  }
  return {
    ok: true,
    limit: limit,
    detail: `${formatKrw(value)} is within the ${formatKrw(limit)} this warrant allows.`,
  };
}

/** Format an amount in Korean won, the currency this demo works in. */
export function formatKrw(value) {
  return `₩${Number(value).toLocaleString("en-US")}`;
}

/** Format a unix-second time as a short UTC stamp; the page shows local time. */
export function formatTime(seconds) {
  return new Date(seconds * 1000).toISOString().replace(".000Z", "Z");
}

/**
 * Verify a warrant for a merchant at a moment in time.
 *
 * Every check is reported, in order, whether it passed or not: a merchant needs to know
 * why a warrant was refused, and a person needs to see that the checks ran. The result is
 * never an exception for a bad warrant: an unreadable token is check 1 failing.
 *
 * :param token: The compact token.
 * :param options: merchant (origin), action, amount, now (ms), consumed (map of jti to
 *   {at, amountKrw, by}), revoked (map of jti to {at, reason}), pinnedIssuer (thumbprint).
 * :return: {verdict: "valid"|"invalid", checks: [...], payload|null, summary|null}.
 */
export async function verifyWarrant(token, options = {}) {
  const checks = [];
  const add = (id, label, status, detail) => {
    checks.push({ id: id, label: label, status: status, detail: detail });
  };
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const nowSeconds = Math.floor(now / 1000);
  const merchant = options.merchant || null;
  const action = options.action || "purchase";
  const amount = options.amount === undefined ? null : options.amount;

  let parsed = null;
  try {
    parsed = parseToken(token);
    add("structure", "Readable token", "pass", "Three parts, each readable base64url JSON.");
  } catch (error) {
    add("structure", "Readable token", "fail", error.message);
    return { verdict: "invalid", checks: checks, payload: null, summary: null };
  }

  const header = parsed.header;
  const payload = parsed.payload;

  if (header.typ === TOKEN_TYPE) {
    add("type", "Warrant, not another token", "pass", `Header type is "${TOKEN_TYPE}".`);
  } else {
    add("type", "Warrant, not another token", "fail", `Header type is "${header.typ ?? "missing"}", not "${TOKEN_TYPE}".`);
  }

  if (header.alg === ALGORITHM) {
    add("algorithm", "Signature algorithm allowed", "pass", `${ALGORITHM} is the only algorithm this desk accepts.`);
  } else {
    add("algorithm", "Signature algorithm allowed", "fail",
      `Algorithm "${header.alg ?? "missing"}" is refused. Accepting another algorithm is how signed documents get forged.`);
  }

  let publicKey = null;
  let kid = null;
  const jwk = header.jwk;
  if (jwk && typeof jwk === "object" && jwk.kty === "EC" && jwk.crv === "P-256" && jwk.x && jwk.y) {
    try {
      kid = await keyThumbprint(jwk);
      publicKey = await importPublicKey(jwk);
      if (header.kid === kid) {
        add("key", "Key names itself", "pass", `Thumbprint ${kid.slice(0, 16)}… matches the embedded key.`);
      } else {
        add("key", "Key names itself", "fail", "The key ID does not match the key in the token.");
      }
    } catch {
      add("key", "Key names itself", "fail", "The embedded public key is not a usable P-256 key.");
    }
  } else {
    add("key", "Key names itself", "fail", "The token carries no P-256 public key, so nothing can be checked.");
  }

  if (publicKey) {
    try {
      const valid = await subtle().verify(
        { name: "ECDSA", hash: "SHA-256" },
        publicKey,
        parsed.signature,
        new TextEncoder().encode(parsed.signingInput),
      );
      add("signature", "Signature valid", valid ? "pass" : "fail",
        valid ? "Verified with the issuer's public key." : "The signature does not match this document.");
    } catch {
      add("signature", "Signature valid", "fail", "The signature could not be checked.");
    }
  } else {
    add("signature", "Signature valid", "fail", "No usable key, so the signature was not checked.");
  }

  if (payload.v === WARRANT_VERSION && payload.typ === "warrant") {
    add("version", "Known warrant version", "pass", `Version ${WARRANT_VERSION}.`);
  } else {
    add("version", "Known warrant version", "fail", `This desk reads version ${WARRANT_VERSION} warrants only.`);
  }

  if (Number.isFinite(payload.iat) && Number.isFinite(payload.exp) && payload.iat <= nowSeconds) {
    if (nowSeconds < payload.exp) {
      const minutes = Math.max(1, Math.round((payload.exp - nowSeconds) / 60));
      add("time", "Inside its dates", "pass", `Valid for another ${minutes} minute${minutes === 1 ? "" : "s"}.`);
    } else {
      add("time", "Inside its dates", "fail", `Expired ${formatTime(payload.exp)}.`);
    }
  } else if (Number.isFinite(payload.iat) && payload.iat > nowSeconds) {
    add("time", "Inside its dates", "fail", "This warrant starts in the future.");
  } else {
    add("time", "Inside its dates", "fail", "The warrant has no readable issue and expiry time.");
  }

  if (!merchant) {
    add("audience", "Meant for this merchant", "pass", "No merchant given, so this check was not applied.");
  } else if (Array.isArray(payload.aud) && payload.aud.includes(merchant)) {
    add("audience", "Meant for this merchant", "pass", `Issued for ${merchant}.`);
  } else {
    add("audience", "Meant for this merchant", "fail", `Issued for ${(payload.aud || []).join(", ") || "no merchant"}, not ${merchant}.`);
  }

  const scope = scopeCovers(payload, action, amount);
  add("scope", "Covers this purchase", scope.ok ? "pass" : "fail", scope.detail);

  if (payload.single_use === false) {
    add("replay", "Not used before", "pass", "Reusable until it expires.");
  } else {
    const used = options.consumed && options.consumed[payload.jti];
    if (used) {
      add("replay", "Not used before", "fail",
        `Already used ${formatTime(Math.floor(used.at / 1000))} for ${formatKrw(used.amountKrw ?? 0)}.`);
    } else {
      add("replay", "Not used before", "pass", "Single use, and this ID has not been spent here.");
    }
  }

  const revoked = options.revoked && options.revoked[payload.jti];
  if (revoked) {
    add("revocation", "Not revoked", "fail",
      `Revoked ${formatTime(Math.floor(revoked.at / 1000))}${revoked.reason ? `: ${revoked.reason}` : ""}.`);
  } else {
    add("revocation", "Not revoked", "pass", "Not in the desk's revocation list.");
  }

  if (options.pinnedIssuer) {
    if (options.pinnedIssuer === kid) {
      add("issuer", "Same issuer as before", "pass", "This merchant has seen this key before.");
    } else {
      add("issuer", "Same issuer as before", "fail", "This merchant pinned a different issuer key.");
    }
  }

  const verdict = checks.every((check) => check.status === "pass") ? "valid" : "invalid";
  return {
    verdict: verdict,
    checks: checks,
    payload: payload,
    summary: summarize(payload),
  };
}

/**
 * Describe a warrant in the words a person or a merchant reads.
 *
 * :param payload: The claims.
 * :return: A summary object, or null when the claims are not an object.
 */
export function summarize(payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const scope = Array.isArray(payload.scopes) ? payload.scopes.find((item) => item && item.action === "purchase") : null;
  return {
    agent: payload.sub || "(no agent named)",
    merchants: Array.isArray(payload.aud) ? payload.aud : [],
    amountKrw: scope ? Number(scope.max) : 0,
    currency: scope ? scope.currency : "KRW",
    issuedAt: payload.iat ? formatTime(payload.iat) : null,
    expiresAt: payload.exp ? formatTime(payload.exp) : null,
    singleUse: payload.single_use !== false,
    jti: payload.jti || null,
    label: payload.label || "",
    issuer: payload.iss || null,
  };
}

# Warrant Desk — submission text

Devpost, Open Agentic Web Challenge. Project: **Warrant Desk**.
Site: https://gongback-lab.github.io/warrant-desk/ · Code: https://github.com/gongback-lab/warrant-desk

## Inspiration

Every agent-economy demo ends with the same sentence: *now let the agent pay.* But an agent that
can pay can spend someone else's money, and the only tools we hand it today are a saved card or an
API key scoped to a whole account. Neither is a permission. Neither says which agent, at which
shop, for how much, until when, or whether it may happen twice — in a form the shop can check
without trusting the sender's server.

The Worldwide Agentic Web profile lists identity, signatures and versioning as open extension
areas. That felt like the missing page of the agentic web, so we built it as a page you can visit.

## What it does

Warrant Desk issues **warrants**: signed, portable permission slips for AI agents.

A visitor picks an agent, one merchant, a spending limit in won, an expiry and whether it may be
used once. The page creates an ECDSA P-256 key with `extractable: false` in the browser and signs a
compact JWS (ES256) with it. Out comes one line of text.

The till on the same page is a stand-in for a shop's checkout. It verifies that line **by itself**:
structure, token type, algorithm (ES256 only, so algorithm confusion is dead), key thumbprint,
signature, version, dates, merchant, limit against the basket, replay, revocation, and optionally a
pinned issuer. Every check is shown with a reason, passing or failing. Paying spends the warrant's
ID at that merchant, so a copied token is refused the second time. The ledger shows every warrant
this browser signed, with its status now, and lets the person revoke one.

The assistant does the same work in words: "give Mira 60,000 won at Marrow Market, one purchase."
It drafts the warrant, the page asks the person to confirm the agent, merchant, limit, expiry and
single use, and only then does anything get signed — because the model never holds the key.

## How we built it

- **`warrant.js`** — one dependency-free module: base64url, RFC 7638 thumbprints, ES256 signing and
  verification over Web Crypto, a warrant builder that enforces the desk's limits, and
  `verifyWarrant()`, which returns twelve named checks instead of throwing. It runs unchanged in a
  browser and in Node 22.
- **The page** — plain HTML, CSS and ES modules. The private key lives in IndexedDB as a
  non-extractable `CryptoKey`; nothing is uploaded, and there is no server.
- **The agent network** — built on the profile's reference runtime and the Cognizant AI Lab starter
  repository: `agent-manifest.json`, a resolved Neuro SAN network in JSON, a browser runtime, and
  five site actions. Two agents: `warrant_desk` (reads, issue, verify, revoke) and `warrant_till`
  (payment and reads). The payment action that cannot be undone sits with its own agent, so the
  agent that talks to the person cannot reach it by accident.
- **Hosting** — GitHub Pages, which sends `Access-Control-Allow-Origin: *`, so other agentic sites
  can fetch the manifest and the network.

## Challenges

- **Algorithm confusion.** Accepting the token's own `alg` is how signed documents get forged. This
  desk reads ES256 only, and says so as a check anyone can read.
- **Identity without a registry.** A key in a token proves only that somebody signed it. Naming the
  key by its RFC 7638 thumbprint at least makes the name unclaimable, and pinning turns "somebody"
  into "the person I know". Both are implemented; the honest limit is written on the page.
- **Replay.** A warrant is a bearer token. The fix is not cryptography but bookkeeping: the merchant
  spends the warrant's ID when it accepts one, and the check reports exactly which ID was spent and
  when.
- **Keeping the model out of the key.** The agent can draft and propose; only the page can sign, and
  only after the person confirms the real details in a dialog that runs the site's own check first.
- **Stage 1 conformance.** The organizers run an automated check, so we built against their checker:
  22 of 22 file checks pass on the live site, and the network passes the runtime's own validator.

## Accomplishments

- 12 named checks, each with a reason a person can read, and 28 tests on the real runtime with a
  scripted model — no LLM key needed to test.
- A permission model that fits in a text message: one line, checkable offline, spendable once.
- The smallest useful split of agents by permission rather than by department.
- Everything the visitor needs runs in the tab; the page still works with the assistant switched off.

## What we learned

Consent is only real if it is specific, and specificity is a data model. "The agent may spend" is
not a permission; "Mira may spend up to ₩60,000 at this one shop until tomorrow, once" is. Making
that a portable artifact — not a checkbox in someone's dashboard — is what lets an agent and a shop
that have never met agree.

## What's next

A published revocation feed and a spent-ID log at the merchant; multi-merchant scope grammars;
holder binding (a token only the named agent can present); a browser extension so any checkout can
call `verifyWarrant()`; and A2A Agent Cards for the desk, so registries can discover it.

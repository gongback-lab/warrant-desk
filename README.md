# Warrant Desk

**Permission slips for AI agents, signed in the browser.** An open agentic website built on the
[Worldwide Agentic Web MVP profile 0.3](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md).

A shop can check the slip by itself: the signature, the limit, the dates and the replay are all
in the token or in the shop's own till. No account, no phone call, no server of ours.

- Live site: **https://gongback-lab.github.io/warrant-desk/**
- Agent network: `https://gongback-lab.github.io/warrant-desk/warrant_desk`

## Why

Every serious demo of an agent economy ends at the same sentence: *"now let the agent pay."*
But an agent that can pay is an agent that can spend someone else's money. Today the answer is a
saved card, an API key scoped to a whole account, or a human sitting at a checkout. None of those
is a *permission* — none says **which** agent, **where**, **how much**, **until when**, and **once
or again**, in a form the recipient can check without trusting the sender's server.

A warrant is that form. It is small, boring, and portable:

```
eyJhbGciOiJFUzI1NiIsInR5cCI6IndhcnJhbnQrandzIiwia2lkIjoi...
```

Compact JWS. ES256 only. The issuer's key travels in the header and is named by its RFC 7638
thumbprint, so the name is derived from the key rather than claimed by it.

## What a visitor can do here

1. **Write it.** Pick an agent, one merchant, a spending limit in won, an expiry, and whether it
   may be used once. A note is optional.
2. **Sign it.** The page makes an ECDSA P-256 key the first time it signs, with
   `extractable: false`, and keeps it in IndexedDB. Signing happens in Web Crypto. No script —
   this one included — can read the private key out.
3. **Spend it.** The till in the page is a stand-in for a shop's checkout. It checks the warrant
   and charges it, then spends the warrant's ID so the same slip cannot be presented twice.
4. **Revoke it.** The ledger keeps every warrant this browser has signed, with its status now:
   active, used, revoked or expired.
5. **Or ask for all of that in words.** The assistant drafts the warrant, the page asks the
   visitor to confirm the real details, and only then does anything get signed.

## The checks a merchant runs

`verifyWarrant()` reports every check, whether it passed or not, with a reason a person can read.
Nothing is thrown for a bad warrant: an unreadable token is check one failing.

| # | Check | What it catches |
| --- | --- | --- |
| 1 | Readable token | Not a three-part compact JWS |
| 2 | Warrant, not another token | A different document type in the header |
| 3 | Signature algorithm allowed | `none`, `HS256`, anything but ES256 — algorithm confusion is how signed documents get forged |
| 4 | Key names itself | A key ID that does not match the embedded key |
| 5 | Signature valid | Any change to the header or the claims |
| 6 | Known warrant version | A version this desk does not read |
| 7 | Inside its dates | Expired, or not yet valid |
| 8 | Meant for this merchant | A warrant issued for another shop |
| 9 | Covers this purchase | A basket above the limit, or an action the warrant does not allow |
| 10 | Not used before | A single-use warrant presented twice |
| 11 | Not revoked | A warrant the person pulled back |
| 12 | Same issuer as before | Optional: a merchant that pinned a key sees a different one |

## Use it from a shop's own checkout

```js
import { verifyWarrant } from "./warrant.js";

const result = await verifyWarrant(token, {
  merchant: "https://marrow-market.example", // this shop's origin
  action: "purchase",
  amount: 21800,                             // what the basket costs now
  consumed: spentIds,                        // warrant IDs this till already accepted
  revoked: revocationList,                   // IDs the issuer has pulled back
  pinnedIssuer: "…",                         // optional: the key thumbprint this shop trusts
});

if (result.verdict !== "valid") {
  return showWhy(result.checks);             // every failure, with its reason
}
charge(result.summary.amountKrw);
spentIds[result.summary.jti] = { at: Date.now(), amountKrw: amount };
```

The module is `warrant.js`: no dependencies, no build step, and it runs unchanged in a browser and
in Node 22.

## The agent network

`agent-manifest.json` and `warrant_desk.network.json` publish two agents, so another agentic site
can load and run them in its own visitor's browser after its visitor agrees:

| Agent | Job | Website actions it may call |
| --- | --- | --- |
| `warrant_desk` (front) | Writes, checks and revokes warrants; answers from the page's own state | `get_desk_state`, `issue_warrant`, `verify_warrant`, `revoke_warrant` |
| `warrant_till` | Pays the demonstration till with a warrant | `get_desk_state`, `pay_with_warrant` |

The split is a permission boundary, not a department: the payment action cannot be undone, so it
sits with an agent whose instructions are only about paying, and the agent that talks to the
person cannot reach it by accident.

| Action | Effect | Asks first |
| --- | --- | --- |
| `get_desk_state` | read | — |
| `verify_warrant` | read | — |
| `issue_warrant` | irreversible | Yes, with the agent, merchant, limit, expiry and single use |
| `revoke_warrant` | irreversible | Yes, with the warrant it pulls back |
| `pay_with_warrant` | irreversible | Yes, with the basket and the total |

## Run it

```shell
node skills/agentify-website/scripts/serve_site.mjs . --port 8080   # any static server that sends CORS
node --test "tests/*.test.mjs"
```

The tests use the real runtime and the real page code with a scripted model: 28 tests, no LLM key
and no network.

## Conformance

The organizers check every submission with `conformance/check_site.mjs`. Against this site the
file pass reports **21 of 21 checks PASS** (`S2 site.https` WARNs only because the local test run
used http on loopback):

```
PASS  S1  site.url            PASS  N1  network.read         PASS  N8  network.references
PASS  M1  manifest.read       PASS  N2  network.cors         PASS  N9  network.peers
PASS  M2  manifest.cors       PASS  N3  network.parse        PASS  N10 network.grounded
PASS  M3  manifest.networks   PASS  N4  network.data_only    PASS  N11 network.private_context
PASS  M4  manifest.router     PASS  N5  network.agents       PASS  N12 network.coded_tools
PASS  M5  manifest.peer_policy PASS N6  network.front_agent   PASS  F1  files.secrets
PASS  L1  links.read          PASS  N7  network.model        PASS  R1  runtime.reference
```

The page pass (`P1`–`P6`) needs Chrome; run it with
`node conformance/check_site.mjs https://gongback-lab.github.io/warrant-desk/`.
The raw output is kept in [`docs/conformance.md`](docs/conformance.md).

## Honest limits

- **The merchants are stand-ins.** The till charges nothing, and no money moves.
- **Revocations and spent IDs live in this browser.** A real issuer publishes them at an origin a
  merchant can fetch; the `revocation` check takes that list as an argument, and the warrant has a
  `jti` for it.
- **The key in the token is trusted unless a merchant pins one.** Pinning (`pinnedIssuer`) is what
  turns "signed by someone" into "signed by the person I know".
- **One merchant per warrant.** Multi-merchant warrants are a scope grammar, not a new format.
- **The network file, instructions included, is public by design**, as the profile requires.
- **A warrant is not a payment.** It says what may be charged and by whom; the paying rail is
  still the shop's business.

## Licence

MIT. See `LICENSE`.

# Demo script — 2 minutes, one take, the product's own screen

Rules the video has to meet: under 2 minutes, browser footage of the project running, and the
entrant explaining it (the overview says no AI-generated voice; the rules say the video should
include the entrant explaining the project). No slides: the guidelines ask for the project working,
not screenshots of it. The organizers' FAQ allows **narration in another language with English
subtitles**, or a voice-over tool and AI dubbing — but the site on screen must be the real one.

Before recording: open https://gongback-lab.github.io/warrant-desk/ in a fresh window, set the
till to 1 × coffee beans and 1 × sourdough (₩21,800), and sign one warrant you can throw away.

| Time | On screen | Say |
| --- | --- | --- |
| 0:00–0:12 | The hero, then the warrant token in the desk | "Every agent demo ends the same way: now let the agent pay. But an agent that can pay is an agent that can spend your money." |
| 0:12–0:30 | The three steps, then the issue form | "A warrant is a permission slip you sign in your browser: which agent, which shop, how much, until when, once or again. Not a saved card, not an API key for a whole account." |
| 0:30–0:52 | Fill the form, press Sign; the fingerprint appears; the token appears | "The page makes an ECDSA key the first time it signs, non-extractable, and keeps it here. This is the signature: header, claims, signature. The key ID is the key's own thumbprint, so nobody can claim someone else's name." |
| 0:52–1:15 | Send it to the till, press Check: eleven green checks; press Pay: receipt | "The till checks it without asking us anything: algorithm, key, signature, dates, merchant, limit, replay, revocation. Then it spends the warrant's ID." |
| 1:15–1:33 | Press Pay again: refused, replay check red | "Second time: refused. A single-use warrant is single use, even if someone copies the text." |
| 1:33–1:52 | The assistant: "Give Mira 60,000 won at Marrow Market, one purchase" → the confirmation dialog → signed | "It also works in words. The assistant drafts it, the page shows me exactly what I am about to sign, and nothing is signed until I say so. Then revoke it — and the till refuses that too." |
| 1:52–2:00 | The developers section, or the manifest | "The checker is one MIT module, and the network is public, so any other agentic site can load these agents and run them in its visitor's browser." |

Cut anything that is not the product working: no loading screens, no dead air, no browser chrome
longer than a second.

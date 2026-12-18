# Stage 1 file check — raw output

Command: `node conformance/check_site.mjs https://gongback-lab.github.io/warrant-desk/ --files-only`
Run on 2026-12-18 against the deployed site.

Every check below PASSes. The result line says FAIL only because `--files-only` skips the page pass by definition; the page pass (P1–P6) needs Chrome and is run by the organizers.

```
Conformance check, published files: https://gongback-lab.github.io/warrant-desk/
Read: https://gongback-lab.github.io/warrant-desk/agent-manifest.json (200)
Read: https://gongback-lab.github.io/warrant-desk/links.json (200)
Read: https://gongback-lab.github.io/warrant-desk/warrant_desk.network.json (200)

PASS    S1 site.url: The URL leads to a published agent-manifest.json (§3.2, §3.3)
          Found https://gongback-lab.github.io/warrant-desk/agent-manifest.json.
PASS    S2 site.https: The site uses HTTPS (§3.2, §3.3)
          Uses https.
PASS    M1 manifest.read: agent-manifest.json is a public JSON object (§3.3)
          https://gongback-lab.github.io/warrant-desk/agent-manifest.json is a JSON object.
PASS    M2 manifest.cors: Other sites can read agent-manifest.json (CORS) (§3.2, §3.3)
          agent-manifest.json sends Access-Control-Allow-Origin "*".
PASS    M3 manifest.networks: The manifest lists each network's name, front_man and hocon (§3.3)
          Lists warrant_desk (front_man warrant_desk, hocon ./warrant_desk.network.json).
PASS    M4 manifest.router: The manifest names a default or BYOK LLM router (§3.3, §4)
          Default router: https://api.otari.ai/api/v1.
          INFO: Neither publisher_funded nor mock is set, so the reference runtime asks the visitor for their own key before it calls the default router.
PASS    M5 manifest.peer_policy: The manifest states a peer policy (§3.3)
          The manifest lists no partner origin, so the reference runtime calls a partner only through a named link: at the address bound to it, or one the visitor enters.
PASS    L1 links.read: links.json, when published, is public JSON (§3.3)
          https://gongback-lab.github.io/warrant-desk/links.json is public JSON.
PASS    N1 network.read: The network file is public (§3.3)
          https://gongback-lab.github.io/warrant-desk/warrant_desk.network.json (200).
PASS    N2 network.cors: Other sites can read the network file (CORS) (§3.2, §3.3)
          The network file sends Access-Control-Allow-Origin "*".
PASS    N3 network.parse: The network file is a JSON or HOCON object (§2, §3.3)
          Parses as an object.
PASS    N4 network.data_only: The network is resolved data (§2, §2.2)
          No unresolved substitution or local file path.
PASS    N5 network.agents: The network has one or more agents with unique names (§2.1, §6)
          2 agents: warrant_desk, warrant_till. 5 tools: website_get_desk_state, website_issue_warrant, website_verify_warrant, website_revoke_warrant, website_pay_with_warrant.
PASS    N6 network.front_agent: The manifest's front_man is an agent in the network (§1.2, §3.1, §3.3)
          front_man "warrant_desk" is an agent in the network.
PASS    N7 network.model: At least one agent has instructions (§2.1, §6)
          Agents with instructions: warrant_desk, warrant_till.
PASS    N8 network.references: Every tool an agent lists can be found (§2.1, §3.1)
          Every tool is found: 1 agent call, 0 coded tools, 0 toolbox tools, 0 partner networks, 0 named links, 0 MCP servers, 6 site actions by name.
          INFO: Lists site actions by name: website_get_desk_state, website_issue_warrant, website_verify_warrant, website_revoke_warrant, website_get_desk_state, website_pay_with_warrant. The spec does not say how a network names a site action, so Stage 1 accepts these names.
PASS    N9 network.peers: Partner network URLs use HTTPS and end in a network name (§3.2)
          No partner networks.
PASS    N10 network.grounded: The site offers a grounded capability: MCP, a site action, or a coded or toolbox tool (§6)
          site actions named by agents: website_get_desk_state, website_issue_warrant, website_verify_warrant, website_revoke_warrant, website_get_desk_state, website_pay_with_warrant; site actions in the manifest's actions.agentTools: get_desk_state, issue_warrant, verify_warrant, revoke_warrant, pay_with_warrant.
PASS    N11 network.private_context: Private-context allow rules name their fields (§2.1, §3.2, §5)
          No agent passes private context to another (deny by default).
PASS    N12 network.coded_tools: Coded tools come with a declared bundle (§2.2, §5)
          No coded tools.
PASS    F1 files.secrets: No API key in the public files (§4)
          No API key found in the 3 files read.
PASS    R1 runtime.reference: How the reference runtime would run the network (not a spec rule)
          The reference runtime loads it and starts at the front agent.

Page check: not run (--files-only).

Result: FAIL. The files meet the Stage 1 criteria, but the page check didn't run (--files-only), so this doesn't say whether the page runs the network (§3, §6). Run the check without --files-only.
```

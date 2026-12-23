---
status: Accepted
date: 2026-12-23
deciders:
  - aaronsb
  - claude
related: [ADR-100, ADR-102]
---

# ADR-110: Give each MCP client its own setup

## Context

ADR-100 reduced the connection instructions to a Claude Code command and one JSON template for every other client. ADR-102 added the `.mcpb` bundle for Claude Desktop and kept the template.

No shared template can be right. MCP standardises the protocol and leaves client configuration to each client. The server address is `url`, `httpUrl`, `serverUrl` or `uri` depending on the client, some clients need a transport type and some reject an unknown one, and one uses TOML. The template also nested the address in a `transport` object, which Claude Desktop rejected in #124. We found no client that documents that shape.

Clients also change faster than our documentation did. By December 2026 two of the clients we named had been discontinued, and another had been renamed.

## Decision

**A setup we show is written for one named client, from that client's own documentation.** A client we have not checked gets the address and the header, and no invented file.

- The settings page offers the clients our users are most likely to have, each with this vault's address, key and entry name filled in. Popularity surveys guide the list, and it stays short enough to scan.
- `docs/clients.md` covers those and the rest, says which ones we have connected ourselves, and names the kinds of client that cannot reach a local server.
- The setups live in `src/utils/client-setup.ts`. A test fails when the guide or the README shows something different.
- The address comes from the running server, because the port can differ from the setting. The entry name includes the vault's name, so several vaults can sit in one client.

This replaces the JSON template in ADR-100 and item 3 of the first decision in ADR-102. The Claude Code command and the bundle stay. `mcp-remote`, which ADR-100 dropped from the settings, appears only in the guide, for clients that can start nothing but a local program.

Reversibility: reversible.

## Consequences

### Positive

- A user can copy a setup without adapting it.
- Adding or removing a client is one entry in the module and one section in the guide.

### Negative

- The setups need checking against each client's documentation from time to time. Nothing automated notices when a client changes its format.

### Neutral

- The settings page no longer mentions the bundle maker script. The guide does.

## Alternatives Considered

- **Correct the shared template.** Rejected: any one shape is wrong for several of the clients it would claim to cover.
- **Link to the guide and show nothing in the settings.** Rejected: users would have to fill in the address and key by hand, which is where mistakes happen.
- **Install buttons that open the client.** Not now: only some clients support them, and they put the key in a link.

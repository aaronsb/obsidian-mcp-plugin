# Security Policy

## Reporting a vulnerability

Please do not open a public issue. Report it privately through [GitHub Security Advisories](https://github.com/aaronsb/obsidian-mcp-plugin/security/advisories/new), with:

- what goes wrong and what someone could do with it
- the steps to reproduce it
- the plugin version and your operating system

## Supported versions

Fixes go into the newest release. Older releases do not get separate fixes, so please keep the plugin up to date.

Versions before 0.13.3 have two known problems, described in the [0.13.3 release notes](https://github.com/aaronsb/obsidian-mcp-plugin/releases/tag/0.13.3): a connected client could reach files outside the vault, and some tools could show notes excluded in `.mcpignore`.

## What the plugin does to protect your vault

- **Network:** the server listens only on your own computer unless you change that in the settings.
- **Authentication:** clients need the API key, which is created on first start.
- **Paths:** file operations are limited to the vault. Obsidian's configuration folder is refused, because it holds plugin settings and code.
- **Exclusions:** when you turn on path exclusions, notes matched by `.mcpignore` are hidden from every tool. `readonly:` rules let agents read a note but not change it.
- **Read-only mode:** one setting refuses every change.
- **Commands:** agents can run only the Obsidian commands you have put on the allowlist.

## What it cannot protect against

- A connected client can read, and unless you restrict it change, everything in the vault that is not excluded. Text in a note or on a web page can try to persuade an AI assistant to misuse that access. Exclude what an assistant must not see, and use read-only mode when it does not need to write.
- The API key is stored in the plugin's settings file. Anyone who can read your vault folder can read the key, and so can anyone you sync that folder with.
- Without HTTPS, traffic is not encrypted. If you let other computers connect, turn on HTTPS.

Keep backups of your vault, and never turn authentication off on a server that other computers can reach.

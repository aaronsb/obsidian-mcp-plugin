# Connect an AI client

The plugin runs an MCP server inside Obsidian. Any client that can reach that address and send your API key can use your vault.

The plugin's settings show the setup for the most common clients with your own address and key filled in: open **Settings → Semantic Notes Vault MCP** and choose your client under **Connect a client**. This page has the same setups, plus more clients.

- **Address:** `http://localhost:3001/mcp`, unless you changed the port
- **Key:** shown in the plugin's settings. Replace `YOUR_API_KEY` below with it.

Obsidian must be open with the plugin enabled whenever a client connects. Treat a config file that contains your key like a password, and don't commit it to a repository.

**About the config files**

- `~` is your home folder: `/Users/you` on macOS, `/home/you` on Linux, `C:\Users\you` on Windows.
- If the file or its folder does not exist, create it. Folders that start with a dot are hidden. To see them, press Cmd+Shift+. in Finder, press Ctrl+H in most Linux file managers, or turn on **Hidden items** in Windows Explorer.
- If the file already lists servers, add only the `obsidian` entry.
- The plugin's settings add your vault's name to the entry, such as `obsidian-work`, so that several vaults can sit side by side. Any name works.

## Common clients

We have connected Claude Code, Codex and OpenCode with these setups. The ones for VS Code, Grok Build and Antigravity follow their documentation as of December 2026.

### Claude Desktop

1. Download [obsidian-mcp.mcpb](https://github.com/aaronsb/obsidian-mcp-plugin/releases/latest/download/obsidian-mcp.mcpb), or use the link in the plugin's settings.
2. Drag it onto the Claude Desktop window, or double-click it.
3. Paste the address and key into the install window and save.

If double-clicking opens nothing, use the drag method or open the file with Claude Desktop from your file manager.

Do not add the server under **Connectors**. Those connect from Anthropic's servers and cannot reach your computer.

### Claude Code

Run this in a terminal:

```bash
claude mcp add --transport http --scope user obsidian http://localhost:3001/mcp --header "Authorization: Bearer YOUR_API_KEY"
```

`--scope user` makes the vault available in every project. Without it, the server exists only in the folder where you ran the command. Check the result with `claude mcp list`.

Claude Code does not overwrite an entry. To change the key or address, remove the old entry first, then add it again:

```bash
claude mcp remove obsidian --scope user
```

Setups from before version 0.13.3 belong to one folder. In that folder, remove the old entry with `claude mcp remove obsidian --scope local`.

### VS Code with GitHub Copilot

Put this in `~/.copilot/mcp-config.json`:

```json
{
  "mcpServers": {
    "obsidian": {
      "type": "http",
      "url": "http://localhost:3001/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_API_KEY"
      },
      "tools": [
        "*"
      ]
    }
  }
}
```

GitHub Copilot CLI reads the same file and can write it for you:

```bash
copilot mcp add --transport http --header "Authorization: Bearer YOUR_API_KEY" obsidian http://localhost:3001/mcp
```

Older guides use `.vscode/mcp.json` with a top-level `servers` key. Microsoft has deprecated that format and plans to remove it in February 2027.

### Codex and the ChatGPT desktop app

Add this to `~/.codex/config.toml`, then restart the app. The Codex CLI, its editor extension and the ChatGPT desktop app all read this file.

```toml
[mcp_servers.obsidian]
url = "http://localhost:3001/mcp"
http_headers = { "Authorization" = "Bearer YOUR_API_KEY" }
```

To keep the key out of the file, set it as an environment variable and replace the `http_headers` line with `bearer_token_env_var = "OBSIDIAN_MCP_KEY"`. An app started from the desktop may not see a variable that you set in a terminal.

### Grok Build (formerly Cursor)

Put this in `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "obsidian": {
      "url": "http://localhost:3001/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_API_KEY"
      }
    }
  }
}
```

Cloud agents run on another computer and cannot reach your vault.

### OpenCode

Put this in `~/.config/opencode/opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "obsidian": {
        "type": "remote",
        "url": "http://localhost:3001/mcp",
        "oauth": false,
        "headers": {
          "Authorization": "Bearer YOUR_API_KEY"
        }
      }
    }
  }
}
```

### Google Antigravity

Put this in `~/.gemini/config/mcp_config.json`. The address goes in `serverUrl`.

```json
{
  "mcpServers": {
    "obsidian": {
      "serverUrl": "http://localhost:3001/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_API_KEY"
      }
    }
  }
}
```

The app's own form for adding a server accepts only `https://` addresses, so edit the file instead.

## More clients

These come from each client's documentation, checked in December 2026. We have not tested them against the plugin.

| Client | Where it goes | What to enter |
|---|---|---|
| Cline | MCP Servers → Configure → Configure MCP Servers | [Format A](#format-a), plus `"type": "streamableHttp"` in the entry. Without it, Cline uses an older protocol that the plugin does not support. |
| Devin Desktop (formerly Windsurf) | `~/.config/devin/mcp_config.json`, or `%APPDATA%\devin\mcp_config.json` on Windows | Format A, plus `"transport": "http"` in the entry |
| Gemini CLI | `~/.gemini/settings.json` | Format A, with `httpUrl` in place of `url` |
| Goose | `goose configure` → Remote Extension (Streamable HTTP) | The address, and an `Authorization` header with the value `Bearer YOUR_API_KEY` |
| Jan | Settings → MCP Servers → + | Transport HTTP, the address, and the `Authorization` header |
| JetBrains Junie | `~/.junie/mcp/mcp.json` | Format A |
| LM Studio | Program tab → Install → Edit mcp.json | Format A |
| Raycast | Install MCP Server, with transport HTTP | The address and the `Authorization` header |
| Visual Studio | `%USERPROFILE%\.mcp.json` | [Format B](#format-b) |
| Warp | `~/.warp/.mcp.json` | Format A |
| Zed | Zed's settings file | Format A, with `context_servers` in place of `mcpServers`. Write the key itself, because Zed does not replace variables in headers. |

JetBrains AI Assistant accepts HTTP servers under Settings → Tools → AI Assistant → MCP, but its documentation does not say whether it sends custom headers.

### Format A

```json
{
  "mcpServers": {
    "obsidian": {
      "url": "http://localhost:3001/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_API_KEY"
      }
    }
  }
}
```

### Format B

```json
{
  "servers": {
    "obsidian": {
      "url": "http://localhost:3001/mcp",
      "requestInit": {
        "headers": {
          "Authorization": "Bearer YOUR_API_KEY"
        }
      }
    }
  }
}
```

### Any other client

Look for "Streamable HTTP", "HTTP" or "remote" servers in its MCP documentation. You need two things: the address, and an `Authorization` header with the value `Bearer YOUR_API_KEY`. The plugin does not offer the older SSE transport, and it does not use OAuth.

If the client can only start a local program, [mcp-remote](https://github.com/punkpeye/mcp-remote) can stand in between. It needs Node.js. Add it as a program for the client to start:

```json
{
  "mcpServers": {
    "obsidian": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:3001/mcp", "--header", "Authorization:${AUTH_HEADER}", "--no-oauth"],
      "env": {
        "AUTH_HEADER": "Bearer YOUR_API_KEY"
      }
    }
  }
}
```

## Clients in Docker

Inside a container, `localhost` means the container itself.

- **Docker Desktop (macOS and Windows):** use `http://host.docker.internal:3001/mcp`.
- **Linux, one container:** start it with `--network host`. The normal address, `http://localhost:3001/mcp`, then works without changing the plugin.
- **Linux, Docker Compose:** host networking can stop the containers from finding each other. Instead:
  1. In the plugin's **Server & network** settings, set **Bind address** to **Custom address…** and enter Docker's address, usually `172.17.0.1`.
  2. Add `extra_hosts: ["host.docker.internal:host-gateway"]` to the service in your compose file, and use `http://host.docker.internal:3001/mcp`.
  3. If it cannot connect, allow port 3001 from Docker's network in your firewall.

  The plugin then stops listening on `localhost`, so give every other client the new address, `http://172.17.0.1:3001/mcp`.

Do not choose **All interfaces** over plain HTTP. Other devices on your network could then try to connect, and your key and notes would travel unencrypted.

**Open WebUI:** as an administrator, open Settings → Integrations → Tools, choose **+**, then **MCP**. Enter the address, set Auth to Bearer, and paste the key.

**LibreChat:** add this to `librechat.yaml`, and add a line `OBSIDIAN_MCP_KEY=YOUR_API_KEY` to its `.env` file. LibreChat blocks private addresses unless they are listed.

```yaml
mcpSettings:
  allowedAddresses:
    - "host.docker.internal:3001"
mcpServers:
  obsidian:
    type: streamable-http
    url: http://host.docker.internal:3001/mcp
    requiresOAuth: false
    headers:
      Authorization: "Bearer ${OBSIDIAN_MCP_KEY}"
```

## Clients that cannot connect

These run on the provider's servers, so they cannot reach an address on your computer:

- ChatGPT in the browser. The ChatGPT desktop app works, as described under [Codex](#codex-and-the-chatgpt-desktop-app).
- Claude in the browser and on mobile, and custom connectors in any Claude app.
- Cloud agents, such as those in Grok Build.

## More than one vault

Each open vault runs its own server, so give each one a different port in its plugin settings. Then add one entry per vault in your client, with a different name, port and key for each. The setup in each vault's settings already has the right three.

For Claude Desktop, build a bundle per vault. You need Node.js. Clone this repository and run `node scripts/make-mcpb.mjs`. It asks for a name, address and key, and writes a bundle with everything filled in. The bundle contains your key in plain text, so don't share it.

## HTTPS

Plain HTTP is fine for a client on the same computer, because the traffic never leaves it. With HTTPS switched on in the plugin, the address becomes `https://localhost:3443/mcp` and clients must trust the plugin's certificate. See [Trusting the self-signed certificate](../README.md#trusting-the-self-signed-certificate). Many clients do not document a way to do that. While HTTPS is on, the plugin does not answer on the HTTP port. To go back, turn off **Enable HTTPS server** under **Server & network** and copy the setup again.

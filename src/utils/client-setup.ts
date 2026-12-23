/**
 * Setup instructions for the MCP clients the settings page offers.
 *
 * Clients do not share a config format: the address is `url` in some and
 * `serverUrl` in others, and most ignore or reject an entry with the wrong key.
 * So each client has its own snippet, taken from its documentation.
 * docs/clients.md shows the same snippets, and tests/client-setup.test.ts fails
 * when the two differ.
 */

export interface ClientSetup {
  id: string;
  name: string;
  /** What to do with the snippet, in one or two sentences. */
  instructions: string;
  /** The config file the snippet belongs in, for clients that use one. */
  file?: string;
  /** The command or file content. Absent for Claude Desktop, which installs a bundle. */
  snippet?: string;
}

export interface ClientSetupOptions {
  url: string;
  /** Absent when authentication is switched off. */
  apiKey?: string;
  /** Names the entry, so that several vaults can sit side by side in one client. */
  vaultName?: string;
}

/**
 * Entry name for a vault: `obsidian-` and the vault's name in letters, digits
 * and hyphens, which every client, shell and TOML key accepts. Clients put this
 * name in front of each tool name, so it stays short.
 */
export function serverName(vaultName = ''): string {
  const slug = vaultName.normalize('NFKD').toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 24)
    .replace(/^-+|-+$/g, '');
  return slug && slug !== 'obsidian' ? `obsidian-${slug}` : 'obsidian';
}

/** Address for a client on this computer, given what the server listens on. */
export function clientUrl({ https, port, listenHost }: { https: boolean; port: number; listenHost: string }): string {
  const local = ['127.0.0.1', '::1', '0.0.0.0', '::'].includes(listenHost);
  const host = local ? 'localhost' : listenHost.includes(':') ? `[${listenHost}]` : listenHost;
  return `${https ? 'https' : 'http'}://${host}:${port}/mcp`;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

export function getClientSetups({ url, apiKey, vaultName }: ClientSetupOptions): ClientSetup[] {
  const name = serverName(vaultName);
  const inFile = (file: string, note = '') => ({
    file,
    instructions: `Put this in ${file}.${note} If the file already lists servers, add only the "${name}" entry.`,
  });
  const authorization = apiKey ? `Bearer ${apiKey}` : undefined;
  const headers = authorization ? { headers: { Authorization: authorization } } : {};

  return [
    {
      id: 'claude-desktop',
      name: 'Claude Desktop',
      instructions: 'Download the bundle, drag it onto the Claude Desktop window, and paste these values when it asks.',
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      instructions: 'Run this in a terminal. It makes the vault available in every project. ' +
        `If you added this vault before, first run: claude mcp remove ${name} --scope user`,
      snippet: `claude mcp add --transport http --scope user ${name} ${url}` +
        (authorization ? ` --header "Authorization: ${authorization}"` : ''),
    },
    {
      id: 'vscode',
      name: 'VS Code with GitHub Copilot',
      ...inFile('~/.copilot/mcp-config.json', ' Copilot CLI reads the same file.'),
      snippet: json({ mcpServers: { [name]: { type: 'http', url, ...headers, tools: ['*'] } } }),
    },
    {
      id: 'codex',
      name: 'Codex and the ChatGPT desktop app',
      file: '~/.codex/config.toml',
      instructions: 'Add this to ~/.codex/config.toml, then restart the app. The Codex CLI, its editor extension and the ChatGPT desktop app all read this file.',
      snippet: [
        `[mcp_servers.${name}]`,
        `url = ${JSON.stringify(url)}`,
        ...(authorization ? [`http_headers = { "Authorization" = ${JSON.stringify(authorization)} }`] : []),
      ].join('\n'),
    },
    {
      id: 'grok-build',
      name: 'Grok Build (formerly Cursor)',
      ...inFile('~/.cursor/mcp.json'),
      snippet: json({ mcpServers: { [name]: { url, ...headers } } }),
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      ...inFile('~/.config/opencode/opencode.json'),
      snippet: json({
        $schema: 'https://opencode.ai/config.json',
        mcp: { servers: { [name]: { type: 'remote', url, oauth: false, ...headers } } },
      }),
    },
    {
      id: 'antigravity',
      name: 'Google Antigravity',
      ...inFile('~/.gemini/config/mcp_config.json'),
      snippet: json({ mcpServers: { [name]: { serverUrl: url, ...headers } } }),
    },
  ];
}

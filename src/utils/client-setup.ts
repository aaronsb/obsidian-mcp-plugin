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
  /** The command or file content. Absent for Claude Desktop, which installs a bundle. */
  snippet?: string;
}

export interface ClientSetupOptions {
  url: string;
  /** Absent when authentication is switched off. */
  apiKey?: string;
}

const SERVER_NAME = 'obsidian';
const MERGE_HINT = `If the file already lists servers, add only the "${SERVER_NAME}" entry.`;

const json = (value: unknown) => JSON.stringify(value, null, 2);

export function getClientSetups({ url, apiKey }: ClientSetupOptions): ClientSetup[] {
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
      instructions: 'Run this in a terminal. It makes the vault available in every project.',
      snippet: `claude mcp add --transport http --scope user ${SERVER_NAME} ${url}` +
        (authorization ? ` --header "Authorization: ${authorization}"` : ''),
    },
    {
      id: 'vscode',
      name: 'VS Code with GitHub Copilot',
      instructions: `Put this in ~/.copilot/mcp-config.json. Copilot CLI reads the same file. ${MERGE_HINT}`,
      snippet: json({ mcpServers: { [SERVER_NAME]: { type: 'http', url, ...headers, tools: ['*'] } } }),
    },
    {
      id: 'codex',
      name: 'Codex and the ChatGPT desktop app',
      instructions: 'Add this to ~/.codex/config.toml, then restart the app. The Codex CLI, its editor extension and the ChatGPT desktop app all read this file.',
      snippet: [
        `[mcp_servers.${SERVER_NAME}]`,
        `url = ${JSON.stringify(url)}`,
        ...(authorization ? [`http_headers = { "Authorization" = ${JSON.stringify(authorization)} }`] : []),
      ].join('\n'),
    },
    {
      id: 'grok-build',
      name: 'Grok Build (formerly Cursor)',
      instructions: `Put this in ~/.cursor/mcp.json. ${MERGE_HINT}`,
      snippet: json({ mcpServers: { [SERVER_NAME]: { url, ...headers } } }),
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      instructions: `Put this in ~/.config/opencode/opencode.json. ${MERGE_HINT}`,
      snippet: json({
        $schema: 'https://opencode.ai/config.json',
        mcp: { servers: { [SERVER_NAME]: { type: 'remote', url, oauth: false, ...headers } } },
      }),
    },
    {
      id: 'antigravity',
      name: 'Google Antigravity',
      instructions: `Put this in ~/.gemini/config/mcp_config.json. ${MERGE_HINT}`,
      snippet: json({ mcpServers: { [SERVER_NAME]: { serverUrl: url, ...headers } } }),
    },
  ];
}

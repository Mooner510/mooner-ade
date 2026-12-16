// The user's own MCP servers over HTTP (`claude mcp add --transport http`: the mail, wiki and tracker servers such as onestore), as the scheduler reaches them.
// A chat's agent loads these itself from the Claude config; a step or a draft the scheduler runs goes through ADE's own list (terminal-sessions.js chatMcpServers),
// which holds only ADE's plugins. Without this, a Teams or Jira draft, an `ade` node or the tool list could never name `onestore`.
//
// Read, in this order (a later one wins): the user scope `mcpServers` of the state file (~/.claude.json), the project's `.mcp.json`, and the local scope
// `projects[<folder>].mcpServers` of the state file. Only `type: "http"` servers (Streamable HTTP) with an http(s) url; a stdio server is a process the CLI
// starts and is not reachable here. `${NAME}` and `${NAME:-default}` in a url or a header are filled from the environment, as the CLI does.
import fs from 'node:fs/promises';
import path from 'node:path';

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const readJson = file => fs.readFile(file, 'utf8').then(text => JSON.parse(text), () => null);
const fill = (text, env) => String(text).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, name, fallback) => env[name] ?? fallback ?? '');
const text = value => typeof value === 'string' && value.length > 0;

function collect(into, servers, env) {
  if (!servers || typeof servers !== 'object') return;
  for (const [name, entry] of Object.entries(servers)) {
    if (!NAME.test(name) || !entry || typeof entry !== 'object' || entry.type !== 'http' || !text(entry.url)) continue;
    const url = fill(entry.url, env);
    if (!/^https?:\/\//i.test(url)) continue;
    const headers = Object.fromEntries(Object.entries(entry.headers && typeof entry.headers === 'object' ? entry.headers : {}).filter(([key, value]) => /^[A-Za-z0-9-]+$/.test(key) && typeof value === 'string').map(([key, value]) => [key, fill(value, env)]));
    into.set(name, { name, userHttp: { url, headers } });
  }
}

// `stateFile`: the Claude state file (~/.claude.json); `root`: the project folder. Resolves to a Map of name -> { name, userHttp: { url, headers } }.
export async function readUserMcpServers({ stateFile, root = '', env = process.env }) {
  const found = new Map(), state = stateFile ? await readJson(stateFile) : null;
  collect(found, state?.mcpServers, env);
  if (root) collect(found, (await readJson(path.join(root, '.mcp.json')))?.mcpServers, env);
  if (root && state?.projects && typeof state.projects === 'object') collect(found, state.projects[root]?.mcpServers, env);
  return found;
}

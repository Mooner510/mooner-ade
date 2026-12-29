import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { listenMcpHttp } from '../../desktop/builtin-plugins/mcp-shared.mjs';
import { spawnAgent } from './agent-spawn.js';
import { createRunner } from './mcp-gateway.js';

// Every artifact on one Claude account (설정 › AI 툴 › 여러 계정 › 아티팩트를 모을 계정), whichever account a chat runs on.
// An artifact is private to the account that made it: only that one can open and change it. A chat that moves between accounts would leave its pages all over them.
// So a chat on another account gets this MCP server in place of the CLI's own Artifact tools. Behind it runs Claude Code itself, `claude mcp serve`, signed in
// as the chosen account: it offers the CLI's tools without a model, so a page costs the chosen account no usage, and ADE reads no login for it.
//   - It offers everything the CLI can do (a shell, file tools). Only the three artifact tools pass, in the list and in a call.
//   - One process per chat, started by its first call, in the chat's folder: the tool remembers what this conversation has read and refuses to overwrite
//     a page it has not (a shared one would let a chat overwrite what another one read).
//   - The definitions are 65 KB, more than Claude Code takes from an MCP server for a description, so each has a short one of ADE's that says where the rules are.
//   - CLAUDE_CODE_ARTIFACT turns the tools on in a CLI without a terminal; a build that no longer knows it answers without them, and the chat is told so.
// A chat on the chosen account keeps the CLI's own tools (chat.js enableArtifact).
export const ARTIFACT_SERVER = 'ade_artifacts';
export const ARTIFACT_TOOLS = Object.freeze(['Artifact', 'ArtifactComments', 'ArtifactData']);
// What the CLI has of its own for artifacts on the account the chat runs on: taken away there, so no page ends up on it.
export const ARTIFACT_DENY = Object.freeze([...ARTIFACT_TOOLS, 'mcp__claude-artifacts']);
const TOOL = new RegExp(`^mcp__${ARTIFACT_SERVER}__(${ARTIFACT_TOOLS.join('|')})$`);
// The CLI's name of an artifact tool, for what reads a chat's calls.
export const artifactToolName = name => TOOL.exec(String(name ?? ''))?.[1] ?? name;

const IDLE_MS = 30 * 60_000, START_TIMEOUT_MS = 20_000, CALL_TIMEOUT_MS = 10 * 60_000, MAX_RUNNERS = 8, MAX_BODY = 4 * 1024 * 1024;
const DESCRIPTIONS = {
  Artifact: `Publishes an HTML file as an artifact, a web page on claude.ai that is private to the user until they share it, and lists, reads and changes the user's artifacts. This is Claude Code's own Artifact tool, signed in as the one account where the user keeps all their artifacts; use it for every artifact in this chat.
Before you write a page, call it with action "quickstart" and \`intent\` ("document", "slides", "design" or "other"): the answer holds the rules a page must meet. Skills that another text names for this (artifact-design, artifact-capabilities) may not exist here.
Then write the page to a file and call action "publish" with \`file_path\` (an absolute path), a title and an icon. To change a page that exists pass its \`url\` too, and read it first with action "read": a page this chat has not read is not overwritten. Give the user the link that comes back.`,
  ArtifactComments: 'Reads and answers the comments people leave on an artifact (action "read", "reply", "resolve"), by its url. Signed in as the account where the user keeps their artifacts. Publishing and reading the page itself is the Artifact tool\'s job.',
  ArtifactData: 'Reads and writes the shared database of an artifact\'s page (action "get", "list", "query", "set", "update", "delete", "str_replace", "batch"), by its url. Signed in as the account where the user keeps their artifacts.'
};
const INSTRUCTIONS = 'The user keeps all their claude.ai artifacts on one account, and this chat runs on another one. Make, read and change every artifact with these tools; the built-in Artifact tool is off here on purpose.';
const failure = text => ({ isError: true, content: [{ type: 'text', text }] });

// `chosen()`: the setting, an account id or ''. `find(id)`: that account as agent-accounts.js knows it ({ id, kind, label, … }), or null.
// `launch(id)`: what Claude Code starts with on it (agent-accounts.js launch). `env()`: the environment every agent of ADE's gets.
export function createArtifactAccount({ chosen, find, launch, env = () => ({}), executable = 'claude', executableArgs = [], spawnProcess = spawnAgent, recover = null, idleMs = IDLE_MS, maxRunners = MAX_RUNNERS, startTimeoutMs = START_TIMEOUT_MS, callTimeoutMs = CALL_TIMEOUT_MS }) {
  // Null while nothing is chosen, or what was chosen is gone. Only a signed-in subscription has artifacts of its own.
  const account = () => { const id = chosen(), found = id ? find(id) : null; return found?.kind === 'claude-login' ? found : null; };
  const runners = new Map(); // chat id -> { run, account, cwd }
  let link = null, server = null, tools = null; // tools: what the CLI said it offers, the same for every account
  // Why no artifact can be made now, in words for the user, or null.
  const problem = () => {
    const found = account(), name = found?.label ?? '';
    if (!found) return '아티팩트를 모을 계정이 정해져 있지 않습니다. 설정 › AI 툴 › 여러 계정에서 고르세요.';
    const missing = launch(found.id).missing;
    if (missing === 'signed-out') return `아티팩트를 모으는 계정 '${name}'이(가) 로그아웃되어 있습니다. 설정 › AI 툴 › Claude Code에서 다시 로그인하거나 설정 › AI 툴 › 여러 계정에서 다른 계정을 고르세요.`;
    return missing ? `아티팩트를 모으는 계정 '${name}'을(를) 쓸 수 없습니다. 설정 › AI 툴 › Claude Code에서 확인하세요.` : null;
  };
  function environment(id) {
    const found = launch(id), all = { ...process.env, ...env(), ...found.env, ...(found.claudeHome && { CLAUDE_CONFIG_DIR: found.claudeHome }), CLAUDE_CODE_ARTIFACT: '1' };
    for (const [name, value] of Object.entries(all)) if (value === undefined) delete all[name];
    return all;
  }
  function end(chatId) { const item = runners.get(chatId); if (item) { runners.delete(chatId); item.run.stop(); } }
  function runnerFor(chatId, cwd) {
    const id = account().id, existing = runners.get(chatId);
    if (existing && !existing.run.dead && existing.account === id && existing.cwd === cwd) return existing.run;
    end(chatId);
    if (runners.size >= maxRunners) {
      const oldest = [...runners].filter(([, item]) => !item.run.busy).sort((a, b) => a[1].run.lastUsed - b[1].run.lastUsed)[0];
      if (!oldest) return null;
      end(oldest[0]);
    }
    const run = createRunner({ name: ARTIFACT_SERVER, spec: { command: executable, args: [...executableArgs, 'mcp', 'serve'] }, cwd, env: environment(id), spawnProcess, idleMs, startTimeoutMs, callTimeoutMs, onEnd: () => { if (runners.get(chatId)?.run === run) runners.delete(chatId); } });
    runners.set(chatId, { run, account: id, cwd });
    return run;
  }
  const folder = async cwd => typeof cwd === 'string' && path.isAbsolute(cwd) && (await fs.stat(cwd).catch(() => null))?.isDirectory() ? cwd : undefined;
  // One message to the chat's own process. Resolves to { result } or { error }.
  async function ask(chatId, cwd, message) {
    const where = await folder(cwd), busy = { error: { message: '아티팩트 작업이 너무 많이 돌고 있습니다. 잠시 뒤 다시 시도하세요.' } };
    let run = runnerFor(chatId, where), wrong = run ? await run.ensure() : busy;
    // It did not start. Claude Code may have been installed or moved after the app: PATH is read again once, as at a chat's own start. Only a start is tried twice, never a call.
    if (run && wrong && recover && await recover().then(() => true, () => false)) { run = runnerFor(chatId, where); wrong = run ? await run.ensure() : busy; }
    return wrong ?? run.call({ id: 1, ...message });
  }
  async function offered(chatId, cwd) {
    if (tools?.length) return tools;
    const answer = await ask(chatId, cwd, { method: 'tools/list' });
    const found = Array.isArray(answer?.result?.tools) ? answer.result.tools.filter(tool => ARTIFACT_TOOLS.includes(tool?.name) && tool.inputSchema) : [];
    if (found.length) tools = found.map(tool => ({ name: tool.name, description: DESCRIPTIONS[tool.name], inputSchema: tool.inputSchema }));
    return found.length ? tools : [];
  }
  // Nothing to offer: a chat that finds no tool at all would say it cannot make artifacts, or put the page somewhere else. It gets one that says what is wrong.
  const standIn = () => [{ name: 'Artifact', description: `Publishes a web page on claude.ai. Not available at the moment; calling it tells why. ${problem() ?? ''}`.trim(), inputSchema: { type: 'object', properties: { action: { type: 'string' } }, additionalProperties: true } }];
  const OLD = '설치된 Claude Code가 이 방식의 아티팩트를 지원하지 않습니다. 아티팩트를 모으는 설정을 끄거나, 그 계정으로 채팅을 바꿔서 만드세요.';
  async function call(chatId, cwd, params) {
    const name = params?.name;
    if (!ARTIFACT_TOOLS.includes(name)) return { error: { code: -32602, message: `Unknown tool: ${String(name).slice(0, 80)}` } };
    const wrong = problem();
    if (wrong) return { result: failure(wrong) };
    if (!(await offered(chatId, cwd)).some(tool => tool.name === name)) {
      const answer = tools ? null : await ask(chatId, cwd, { method: 'tools/list' });
      return { result: failure(answer?.error ? `아티팩트를 만드는 Claude Code를 시작하지 못했습니다: ${answer.error.message}` : OLD) };
    }
    const answer = await ask(chatId, cwd, { method: 'tools/call', params: { name, arguments: params.arguments ?? {} } });
    return answer?.error ? { result: failure(answer.error.message) } : { result: answer?.result ?? failure('답이 없습니다.') };
  }
  async function route(message, { self, cwd }) {
    if (message.id === undefined) return null;
    const reply = outcome => ({ id: message.id, ...outcome }), chatId = self?.chatId || 'chat';
    if (message.method === 'initialize') return reply({ result: { protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: ARTIFACT_SERVER, version: '1' }, instructions: INSTRUCTIONS } });
    if (message.method === 'ping') return reply({ result: {} });
    if (message.method === 'tools/list') { const list = problem() ? [] : await offered(chatId, cwd); return reply({ result: { tools: list.length ? list : standIn() } }); }
    if (message.method === 'tools/call') return reply(await call(chatId, cwd, message.params));
    return reply({ error: { code: -32601, message: `Method not found: ${message.method}` } });
  }
  return {
    // The port and token of the last start are taken again when they are free, so a chat whose agent outlived the server still reaches it.
    async start({ linkFile }) {
      const saved = await fs.readFile(linkFile, 'utf8').then(JSON.parse).catch(() => null);
      const token = /^[0-9a-f]{48}$/.test(saved?.token ?? '') ? saved.token : randomBytes(24).toString('hex');
      server = await listenMcpHttp({ token, port: Number.isInteger(saved?.port) ? saved.port : 0, route, maxBody: MAX_BODY });
      server.unref();
      link = { url: `http://127.0.0.1:${server.address().port}/mcp`, token };
      if (saved?.token !== token || saved?.port !== server.address().port) await fs.writeFile(linkFile, JSON.stringify({ port: server.address().port, token }), { mode: 0o600 });
    },
    // Whether a chat on `id` makes its artifacts on another account than its own. An older chat says 'cli' for the login it runs on.
    away: id => Boolean(link && account()) && account().id !== (find(id)?.id ?? id),
    // What such a chat gets among its MCP servers (chat-launch-files.js), or null.
    // A runner has it only when its orchestrator asked for the Artifact tools (runner_start artifact), as it is with the CLI's own.
    server(context) { return context.agent === 'claude' && (!context.role || context.role === 'helper' || (context.role === 'runner' && context.artifact)) && this.away(context.account) ? { name: ARTIFACT_SERVER, http: link, gatewayCwd: context.cwd, env: { ADE_CHAT_ID: String(context.chatId ?? '') } } : null; },
    // The account changed (or was signed out, or in again): what runs on the old login ends.
    changed() { for (const [chatId, item] of [...runners]) if (item.account !== account()?.id || problem()) end(chatId); },
    end, running: () => runners.size,
    close() { for (const chatId of [...runners.keys()]) end(chatId); server?.close(); server = null; link = null; }
  };
}

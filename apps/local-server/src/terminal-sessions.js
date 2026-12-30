import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { fault } from './files.js';
import { ATTRIBUTION_OFF } from './agent-signature.js';
import { LEAN_SETTINGS } from './claude-lean.js';
import { MCP_TOOL_TIMEOUT_SEC } from './mcp-call.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
// PowerShell also ends a single-quoted string at the typographic quotes U+2018-U+201B (a path such as a user or folder name
// may hold one); any of them doubled stays literal.
const quote = (value, windows = process.platform === 'win32') => windows ? `'${value.replace(/['\u2018-\u201B]/g, '$&$&')}'` : `'${value.replaceAll("'", "'\"'\"'")}'`;
const folder = (directory, id) => {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) throw fault('INVALID_INPUT', '잘못된 터미널 ID입니다.');
  return path.join(directory, 'terminal-sessions', id);
};

// Only root session starts count: tool output and child-agent spans can contain other thread IDs.
export function codexSession(log) {
  return [...log.matchAll(/^\S+\s+INFO session_loop\{thread_id=([a-f0-9-]{36})\}: codex_core::(?:session|codex): new\r?$/gm)]
    .map(match => match[1]).filter(id => uuid.test(id)).at(-1);
}

async function readCodexSession(file) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    let position = (await handle.stat()).size, suffix = '';
    while (position > 0) {
      const length = Math.min(position, 65536), buffer = Buffer.alloc(length);
      position -= length;
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      const chunk = buffer.subarray(0, bytesRead).toString('utf8') + suffix;
      const start = position ? chunk.indexOf('\n') + 1 : 0;
      const id = codexSession(chunk.slice(start));
      if (id) return id;
      suffix = chunk.slice(0, chunk.indexOf('\n') < 0 ? 1024 : chunk.indexOf('\n') + 1);
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  finally { await handle?.close(); }
}

export async function readTerminalSession(directory, id, agent) {
  const root = folder(directory, id);
  if (agent === 'codex') {
    const session = await readCodexSession(path.join(root, 'codex-tui.log'));
    if (session) return session;
  }
  try {
    const saved = JSON.parse(await fs.readFile(path.join(root, 'session.json'), 'utf8'));
    return saved?.agent === agent && uuid.test(saved.sessionId) ? saved.sessionId : undefined;
  } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
}

// A chat's conversation as the restore source of a new terminal: `terminalAgentCommand(..., restoreId)` then builds `claude --resume <session>`.
export async function seedTerminalSession(directory, id, sessionId, agent = 'claude') {
  if (!['claude', 'codex', 'grok'].includes(agent)) throw fault('INVALID_INPUT', '잘못된 에이전트입니다.');
  if (!uuid.test(sessionId ?? '')) throw fault('INVALID_INPUT', '잘못된 세션 ID입니다.');
  const root = folder(directory, id);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(root, 'session.json'), JSON.stringify({ agent, sessionId }), { mode: 0o600 });
}

// MCP servers approved plugins give the agents started in ADE terminals (docs/PLUGINS.md). Set by the main process only.
let agentMcpServers = [];
const MCP_NAME = /^[a-z][a-z0-9_]{1,39}$/, TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
export const mcpServers = () => agentMcpServers;
// A `chatOnly` server (the built-in agent bus) is not given to terminals: it needs to know which chat it serves.
const terminalMcpServers = () => agentMcpServers.filter(server => !server.chatOnly);
// What a chat gets: every server, and a chatOnly one also learns its chat from ADE_CHAT_* variables (they exist nowhere else).
// Any other server goes through the gateway (mcp-gateway.js) when it is up and the chat's folder is known: one shared process per server and folder instead of one
// per chat, reached over HTTP with that folder in a header. The stdio command stays for the agents that cannot use HTTP.
let mcpGateway = null;
export const setMcpGateway = gateway => { mcpGateway = gateway; };
// ADE_CHAT_KEY: the chat's ids signed by the local server (orchestration/keys.js), so a tool call that names a chat can be told from one that only claims to be it.
let chatKey = null;
export const setChatKey = sign => { chatKey = sign; };
// A shared server gets the chat's ids too (never the key), but only as the headers of each call: the gateway turns them into `_meta["ade/chat"]` of a tools/call,
// so a tool can tell which chat asked (a notice that opens that chat) while the process still holds no chat of its own.
const chatIds = context => ({ ADE_CHAT_ID: String(context.chatId ?? ''), ADE_PROJECT_ID: String(context.projectId ?? ''), ADE_CHAT_AGENT: String(context.agent ?? '') });
// With the key: for a server that must know that the call comes from this very chat.
export const keyedChatIds = context => ({ ...chatIds(context), ...(chatKey && context.chatId && context.projectId && { ADE_CHAT_KEY: chatKey(String(context.projectId), String(context.chatId)) }) });
// An orchestrator hands the work out (docs/ORCHESTRATOR.md "역할"): it gets the servers it does that with, without the tools that act by themselves (a merge of
// worktrees, a restart of the app). Every other server, the user's plugins and the scheduler included, is for its runners.
export const ORCHESTRATOR_MCP = Object.freeze({ orchestrator: [], ade_feedback: [], ade_control: Object.freeze(['ade_restart']),
  agent_bus: Object.freeze(['merge_my_worktree', 'integrate_worktrees', 'merge_check', 'worktree_diff', 'worktree_status']) });
// `ade_todo` (chat-todos.js) shows a chat's own steps: a runner already marks its steps on the board (task_step), and a scheduler step is no conversation.
// A helper (account-roles.js) does one piece of work for another chat: what is for the chat the user talks to (other chats, ADE's own screens, the step list) stays there.
const NOT_FOR_HELPERS = new Set(['agent_bus', 'ade_control', 'ade_feedback', 'ade_todo']);
const serversFor = ({ role, agent }) => role === 'helper' ? agentMcpServers.filter(server => !NOT_FOR_HELPERS.has(server.name)) : role !== 'orchestrator' ? agentMcpServers.filter(server => server.name !== 'ade_todo' || (role !== 'runner' && agent !== 'scheduler')) : agentMcpServers.filter(server => Object.hasOwn(ORCHESTRATOR_MCP, server.name))
  .map(server => ({ ...server, disabledTools: [...new Set([...server.disabledTools ?? [], ...ORCHESTRATOR_MCP[server.name]])] }));
// Whether the MCP tool `mcp` ({ server, tool }) comes from a server ADE gave this chat with its tools approved. Asked of what the chat is given, so a server
// of the user's own is never taken for one of ADE's.
export const givenAndApproved = (context, mcp) => !!mcp && serversFor(context).some(server => server.name === mcp.server && server.autoApprove === true);
export const chatMcpServers = (context = {}) => serversFor(context).map(server => server.chatOnly
  ? { ...server, env: keyedChatIds(context) }
  // The built-in scheduler is also available in terminals. A chat supplies just its ids so the active run can be linked to an issue it creates.
  : server.name === 'scheduler' && server.autoApprove && context.chatId && context.projectId ? { ...server, env: chatIds(context) }
  : typeof context.cwd === 'string' && context.cwd && mcpGateway?.shares(server) ? { ...server, http: mcpGateway.http(server.name), gatewayCwd: context.cwd, ...(context.chatId && context.projectId && { gatewayChat: chatIds(context) }) } : server);
// Servers whose tools run without a permission prompt, all of them: ADE's own, the built-in plugins' and those of ADE's own plugin repository (plugin-core.js
// `official`), unless the person turned that off for a plugin. Claude Code asks for such a tool all the same in Plan mode, or when a rule or hook of the user's
// says ask; the chat then answers for the user (chat.js, `givenAndApproved`).
export const autoApprovedMcpServers = () => agentMcpServers.filter(server => server.autoApprove).map(server => server.name);
// `disabledTools` are the server's tools the user turned off in the plugin settings: Claude gets them as deny rules, Codex as disabled_tools.
export function setAgentMcpServers(servers) {
  agentMcpServers = (Array.isArray(servers) ? servers : []).filter(server => MCP_NAME.test(server?.name ?? '') && typeof server.command === 'string' && Array.isArray(server.args)
    // Codex gets these as TOML literal strings, which cannot hold a quote; such a server is left out of both agents.
    && [server.command, ...server.args].every(value => typeof value === 'string' && !value.includes("'") && !/[\0\r\n]/.test(value)))
    .map(server => ({ name: server.name, command: server.command, args: [...server.args],
      disabledTools: Array.isArray(server.disabledTools) ? server.disabledTools.filter(name => typeof name === 'string' && TOOL_NAME.test(name)) : [],
      ...(server.chatOnly === true && { chatOnly: true }), ...(server.autoApprove === true && { autoApprove: true }),
      ...(validMcpHttp(server.http) && { http: { url: server.http.url, token: server.http.token } }) }));
}
// A server that also answers over HTTP on this PC (MCP_HTTP_URL): a chat then reaches it without a process of its own. Terminals keep the stdio command,
// and so does an agent that cannot use HTTP. The chat it serves goes in headers (percent-encoded), the token as a Bearer token.
const MCP_HTTP_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp(\/[a-z][a-z0-9_]{1,39})?$/;
const validMcpHttp = http => MCP_HTTP_URL.test(http?.url ?? '') && /^[0-9a-f]{48}$/.test(http?.token ?? '');
export const mcpHttpServer = server => validMcpHttp(server?.http) ? server.http : null;
export const mcpHttpHeaders = server => ({
  Authorization: `Bearer ${server.http.token}`,
  ...(server.gatewayCwd && { 'X-Ade-Cwd': encodeURIComponent(server.gatewayCwd) }),
  ...(server.disabledTools?.length && { 'X-Ade-Hide': encodeURIComponent(server.disabledTools.join('\n')) }),
  // The tools this chat is known to use on every turn: the server lists them to be loaded with the session (builtin-plugins/mcp-shared.mjs).
  ...(server.preload?.length && { 'X-Ade-Preload': encodeURIComponent(server.preload.join('\n')) }),
  ...(server.gatewayChat?.ADE_CHAT_ID && { 'X-Ade-Chat': encodeURIComponent(server.gatewayChat.ADE_CHAT_ID), 'X-Ade-Project': encodeURIComponent(server.gatewayChat.ADE_PROJECT_ID), 'X-Ade-Agent': encodeURIComponent(server.gatewayChat.ADE_CHAT_AGENT) }),
  ...(server.env?.ADE_CHAT_ID && { 'X-Ade-Chat': encodeURIComponent(server.env.ADE_CHAT_ID) }),
  ...(server.env?.ADE_PROJECT_ID && { 'X-Ade-Project': encodeURIComponent(server.env.ADE_PROJECT_ID) }),
  ...(server.env?.ADE_CHAT_AGENT && { 'X-Ade-Agent': encodeURIComponent(server.env.ADE_CHAT_AGENT) }),
  ...(server.env?.ADE_CHAT_KEY && { 'X-Ade-Key': server.env.ADE_CHAT_KEY })
});
// Claude Code permission rules that keep the turned-off plugin tools away from the model.
export const deniedMcpTools = (servers = agentMcpServers) => servers.flatMap(server => (server.disabledTools ?? []).map(tool => `mcp__${server.name}__${tool}`));
// TOML literal strings ('...') so no shell, including Windows PowerShell 5.1, has to pass a double quote through.
const toml = value => `'${value.replaceAll('\\', '/')}'`;

export async function terminalAgentCommand(directory, id, agent, restoreId, shellTracksSessions = false) {
  if (!['claude', 'codex', 'grok'].includes(agent)) throw fault('INVALID_INPUT', '잘못된 에이전트입니다.');
  // Grok Build resumes by session id (`grok --resume <id>`); without one it lists nothing and opens a new session. Its own config (MCP servers included) stays as the user has it.
  if (agent === 'grok') {
    const sessionId = restoreId === undefined ? undefined : await readTerminalSession(directory, restoreId, agent);
    return sessionId ? `grok --resume ${sessionId}` : 'grok';
  }
  const root = folder(directory, id);
  const sessionId = restoreId === undefined ? undefined : await readTerminalSession(directory, restoreId, agent);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  if (sessionId) await fs.writeFile(path.join(root, 'session.json'), JSON.stringify({ agent, sessionId }), { mode: 0o600 });
  const command = [agent, ...(restoreId === undefined ? [] : [agent === 'claude' ? '--resume' : 'resume', ...(sessionId ? [sessionId] : [])])].join(' ');
  if (shellTracksSessions) return command;
  if (agent === 'codex') {
    // shortcut: Codex's root session-start log is version-dependent; unknown IDs open the picker.
    const mcp = terminalMcpServers().flatMap(server => [
      '-c', quote(`mcp_servers.${server.name}.command=${toml(server.command)}`),
      '-c', quote(`mcp_servers.${server.name}.args=[${server.args.map(toml).join(',')}]`),
      '-c', quote(`mcp_servers.${server.name}.tool_timeout_sec=${MCP_TOOL_TIMEOUT_SEC}`),
      ...(server.disabledTools.length ? ['-c', quote(`mcp_servers.${server.name}.disabled_tools=[${server.disabledTools.map(toml).join(',')}]`)] : [])
    ]);
    return [command, '--no-daemon', '-c', quote(`log_dir=${root}`), ...mcp].join(' ');
  }
  // Claude runs command hooks through a shell, including Git Bash on Windows.
  const hook = [process.execPath, import.meta.filename, path.join(root, 'session.json')]
    .map(value => quote(value.replaceAll('\\', '/'), false)).join(' ');
  const denied = deniedMcpTools();
  // The same shorter skill list a chat gets (claude-lean.js).
  const settings = JSON.stringify({ ...ATTRIBUTION_OFF, ...LEAN_SETTINGS, hooks: { SessionStart: [{ hooks: [{ type: 'command', command: hook }] }] }, ...(denied.length && { permissions: { deny: denied } }) });
  const settingsFile = path.join(root, 'claude-settings.json');
  await fs.writeFile(settingsFile, settings, { mode: 0o600 });
  if (!terminalMcpServers().length) return `${command} --settings ${quote(settingsFile)}`;
  // --mcp-config adds to the user's own MCP servers.
  const mcpFile = path.join(root, 'claude-mcp.json');
  const servers = Object.fromEntries(terminalMcpServers().map(server => [server.name, { type: 'stdio', command: server.command, args: server.args }]));
  await fs.writeFile(mcpFile, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
  return `${command} --settings ${quote(settingsFile)} --mcp-config ${quote(mcpFile)}`;
}

// Claude Code's own subcommands (`claude --help`): they run without the session flags ADE adds to an interactive `claude`.
export const CLAUDE_SUBCOMMANDS = ['update', 'upgrade', 'doctor', 'install', 'mcp', 'plugin', 'plugins', 'auth', 'auto-mode', 'agents', 'attach', 'logs', 'respawn', 'rm', 'stop', 'kill', 'setup-token', 'import', 'purge', 'gateway', 'ultrareview'];

// Source the user's normal startup first; these functions exist only in ADE's interactive shell.
export async function terminalSessionShell(directory, id, shell) {
  const name = path.basename(shell).toLowerCase().replace(/\.exe$/, '');
  if (!['bash', 'zsh', 'sh', 'dash', 'fish', 'powershell', 'pwsh'].includes(name)) return { args: [], env: {}, tracked: false };
  const root = folder(directory, id), windows = ['powershell', 'pwsh'].includes(name);
  const claude = await terminalAgentCommand(directory, id, 'claude');
  const codex = await terminalAgentCommand(directory, id, 'codex');
  // `claude update`, `claude mcp ...` and the like are not sessions: the session flags must not go in front of them (the variadic --mcp-config
  // swallowed `update` as a config file name), so a CLI subcommand runs the plain command.
  const subcommands = CLAUDE_SUBCOMMANDS;
  const functions = windows
    ? [claude, codex].map(command => {
      // Several files can carry the name (npm installs `codex.cmd` next to an extensionless sh script), and `.Source` of that list is one
      // unrunnable joined string. Take the first one Windows can run, in PATH order; elsewhere the first hit.
      const agent = command.split(' ')[0], flags = command.slice(agent.length + 1);
      const find = `$found = @(Get-Command ${agent} -CommandType Application -ErrorAction Stop); $cli = (@($found | Where-Object { '.exe', '.cmd', '.bat', '.com' -contains $_.Extension }) + $found)[0].Source;`;
      return agent === 'claude'
        ? `function global:claude { ${find} if ($args.Count -gt 0 -and $args[0] -in @(${subcommands.map(item => `'${item}'`).join(',')})) { & $cli @args } else { & $cli ${flags} @args } }`
        : `function global:${agent} { ${find} & $cli ${flags} @args }`;
    }).join('\n')
    : [claude, codex].map(command => {
      const agent = command.split(' ')[0], plain = agent === 'claude';
      if (name === 'fish') return plain
        ? `function claude\n switch "$argv[1]"\n case ${subcommands.join(' ')}\n  command claude $argv\n case '*'\n  command ${command} $argv\n end\nend`
        : `function ${agent}\n command ${command} $argv\nend`;
      const call = plain ? `case "$1" in ${subcommands.join('|')}) command \\claude "$@";; *) command \\${command} "$@";; esac` : `command \\${command} "$@"`;
      // bash and POSIX sh reject `\\name()`; drop a user alias first (on its own line, since aliases expand when a line is parsed).
      return name === 'zsh' ? `\\${agent}() { ${call}; }` : `unalias ${agent} 2>/dev/null\n${agent}() { ${call}; }`;
    }).join('\n');
  const init = path.join(root, windows ? 'init.ps1' : 'init.sh');
  if (windows) {
    // PSReadLine 2.1+ can suggest from history, but Windows PowerShell leaves it off; respect any source the profile chose.
    const predictions = `$readLine = Get-Module PSReadLine | Select-Object -First 1\nif ($readLine -and $readLine.Version -ge [version]'2.1' -and (Get-PSReadLineOption).PredictionSource -eq 'None') { Set-PSReadLineOption -PredictionSource History }\nRemove-Variable readLine`;
    // PSReadLine's default Windows edit mode leaves Ctrl+D/E/K/U/B/F/N/P/T and Alt+B/F unbound and maps Ctrl+A to select-all, so the
    // bash/zsh keys the terminal passes through do nothing. Switch a profile that kept the default to Emacs mode, then restore the
    // Windows conveniences Emacs mode drops. A profile that chose its own mode, or its own Ctrl+D, is left alone.
    const eof = [
      `if (Get-Module PSReadLine) {`,
      `  if ((Get-PSReadLineOption).EditMode -eq 'Windows') {`,
      `    Set-PSReadLineOption -EditMode Emacs`,
      `    Set-PSReadLineKeyHandler -Chord 'Ctrl+LeftArrow' -Function BackwardWord; Set-PSReadLineKeyHandler -Chord 'Ctrl+RightArrow' -Function NextWord`,
      `    Set-PSReadLineKeyHandler -Chord 'Ctrl+Delete' -Function KillWord; Set-PSReadLineKeyHandler -Chord 'Ctrl+z' -Function Undo`,
      `    Set-PSReadLineKeyHandler -Chord 'Tab' -Function TabCompleteNext; Set-PSReadLineKeyHandler -Chord 'Shift+Tab' -Function TabCompletePrevious`,
      `  }`,
      `  if (-not (Get-PSReadLineKeyHandler -Bound | Where-Object { $_.Key -eq 'Ctrl+d' })) { Set-PSReadLineKeyHandler -Chord 'Ctrl+d' -Function DeleteCharOrExit }`,
      `}`
    ].join('\n');
    await fs.writeFile(init, `${predictions}\n${eof}\n${functions}`);
    return { args: ['-NoExit', '-Command', `. ${quote(init, true)}`], env: {}, tracked: true };
  }
  if (name === 'fish') {
    await fs.writeFile(init, functions);
    return { args: ['--init-command', `source ${quote(init, false)}`], env: {}, tracked: true };
  }
  if (name === 'zsh') {
    const original = process.env.ZDOTDIR || os.homedir();
    await fs.writeFile(path.join(root, '.zshenv'), `${process.env.ZDOTDIR === undefined ? 'unset ZDOTDIR' : `export ZDOTDIR=${quote(original, false)}`}\n[ ! -r ${quote(path.join(original, '.zshenv'), false)} ] || . ${quote(path.join(original, '.zshenv'), false)}\nADE_SESSION_ZDOTDIR=\${ZDOTDIR-$HOME}\nexport ZDOTDIR=${quote(root, false)}\n`);
    // macOS /etc/zshrc derives HISTFILE from ZDOTDIR while it still points here, which would give every terminal an empty history
    // (no up-arrow recall or zsh-autosuggestions); repoint it before the user's .zshrc so their own HISTFILE still wins.
    const history = quote(path.join(root, '.zsh_history'), false);
    await fs.writeFile(path.join(root, '.zshrc'), `export ZDOTDIR="$ADE_SESSION_ZDOTDIR"\nunset ADE_SESSION_ZDOTDIR\n[ "$HISTFILE" != ${history} ] || HISTFILE="$ZDOTDIR/.zsh_history"\n[ ! -r "$ZDOTDIR/.zshrc" ] || . "$ZDOTDIR/.zshrc"\n${functions}\n`);
    // A Finder-launched app has no login environment (Homebrew PATH, zsh plugins), so macOS terminals run as login shells like Terminal.app.
    const login = process.platform === 'darwin';
    if (login) await fs.writeFile(path.join(root, '.zprofile'), `[ ! -r "$ADE_SESSION_ZDOTDIR/.zprofile" ] || . "$ADE_SESSION_ZDOTDIR/.zprofile"\n`);
    return { args: login ? ['-l'] : [], env: { ZDOTDIR: root }, tracked: true };
  }
  const original = name === 'bash' ? path.join(os.homedir(), '.bashrc') : process.env.ENV;
  await fs.writeFile(init, `${original ? `[ ! -r ${quote(original, false)} ] || . ${quote(original, false)}\n` : ''}${functions}\n`);
  return name === 'bash' ? { args: ['--rcfile', init], env: {}, tracked: true } : { args: [], env: { ENV: init }, tracked: true };
}

// Claude keeps the live conversation ID of each running process in <config>/sessions/<pid>.json, so a terminal's ID
// stays exact even when the SessionStart hook never ran (e.g. a terminal that predates the hook).
export async function readLiveClaudeSession(configDir, pid) {
  let live;
  try { live = JSON.parse(await fs.readFile(path.join(configDir, 'sessions', `${pid}.json`), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
  return live?.pid === pid && uuid.test(live.sessionId) ? live : null;
}

export async function syncClaudeSession(directory, id, pid, configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), live) {
  if (live === undefined) live = await readLiveClaudeSession(configDir, pid);
  if (!live) return false;
  if (await readTerminalSession(directory, id, 'claude') === live.sessionId) return false;
  const root = folder(directory, id);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  await recordClaudeSession(path.join(root, 'session.json'), { hook_event_name: 'SessionStart', session_id: live.sessionId });
  return true;
}

export async function recordClaudeSession(file, event) {
  if (event.hook_event_name !== 'SessionStart' || event.agent_id || !uuid.test(event.session_id)) return;
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify({ agent: 'claude', sessionId: event.session_id }), { mode: 0o600 });
  await fs.rename(temporary, file);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    let input = '';
    for await (const chunk of process.stdin) { input += chunk; if (input.length > 1024 * 1024) throw new Error('Hook input too large'); }
    await recordClaudeSession(process.argv[2], JSON.parse(input));
  } catch (error) { console.error(`ADE 세션 ID 저장 실패: ${error.message}`); process.exitCode = 1; }
}

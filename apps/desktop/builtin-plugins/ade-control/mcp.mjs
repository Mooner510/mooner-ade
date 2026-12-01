// The MCP server (stdio) ADE control gives each chat's agent: tools to operate MoonerADE's window and settings.
// It does nothing itself: every call goes to the plugin host over loopback (--port, --token). Which chat it serves comes from ADE_CHAT_* in its environment.
import net from 'node:net';
import readline from 'node:readline';
import { COMMANDS, TARGETS } from './commands.mjs';

const VERSION = '0.1.0';
const flag = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined; };
const port = Number(flag('--port')), token = flag('--token');
const self = { chatId: process.env.ADE_CHAT_ID || '', projectId: process.env.ADE_PROJECT_ID || '', agent: process.env.ADE_CHAT_AGENT || '' };
const FEEDBACK_TYPES = ['bug', 'feature', 'pain', 'perf', 'design', 'question', 'praise'];

const INSTRUCTIONS = 'Tools to operate MoonerADE (the desktop app this chat runs in) when the user asks you to: open tabs and split panes, open a project file in the editor, open panels and settings sections, read and change app settings, check for updates, and send feedback about MoonerADE. ' +
  'They act on the window of this chat\'s project. ade_state shows tab and pane ids, the focused pane, the active editor file, and which chats are working or waiting; pass a tab or pane id as target to act on that one. Settings about permissions and trust are locked: tell the user to change those in Settings themselves. Feedback is only sent after the user presses 제출 in MoonerADE\'s dialog.';
const object = (properties = {}, required = []) => ({ type: 'object', properties, ...(required.length && { required }), additionalProperties: false });
const TOOLS = [
  { name: 'ade_state', description: 'Read-only. The app version, the open projects, and this project\'s window: its tabs, the focused pane, and what each pane shows. An editor pane lists its files and activeFile (a project-relative path). A chat pane has asking when it waits for the user and working while it runs. Use tab and pane ids as target on the other tools.',
    inputSchema: object(), annotations: { title: 'Read the ADE window', readOnlyHint: true, openWorldHint: false } },
  { name: 'ade_command', description: 'Run one of the ADE window\'s own commands, as the user would from the command palette. newTab: an empty tab; new<agent>/split<agent>: start that agent in a new tab / a pane on the right; splitRight/splitDown: split the focused pane; closeTab/closePane close what is focused; nextEditorTab/prevEditorTab move between files in the focused editor; some (renameTab without title, launcher, movePaneTo, mergeTab, branch, openFile, palette, addProject) open a picker for the user. Pass target (a tab or pane id from ade_state) to run the command as if that tab or pane were focused. renameTab with title sets the name directly and skips the dialog; on a chat pane that renames the chat.',
    inputSchema: object({
      command: { type: 'string', enum: COMMANDS },
      target: { type: 'string', description: 'A tab or pane id from ade_state. The command then runs as if that were focused.' },
      title: { type: 'string', maxLength: 200, description: 'With renameTab only: the new name. Empty clears a custom tab name. No dialog.' }
    }, ['command']), annotations: { title: 'Run an ADE window command', readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'ade_open', description: 'Open a panel, window or settings section of ADE for the user to see: changelog, usage, feedback, plugins, git (log), palette, keys (shortcut guide), settings, or settings:<section>.',
    inputSchema: object({ target: { type: 'string', enum: TARGETS } }, ['target']), annotations: { title: 'Open an ADE panel or settings', readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'ade_open_file', description: 'Open a file in the ADE editor. path is relative to the project root (src/app.ts), or an editor tab id from ade_state (file:src/app.ts). line and column start at 1. target focuses that tab or pane first, so the file opens in or beside it. A read-only or remote window asks the user how to open the file instead of editing it in ADE.',
    inputSchema: object({
      path: { type: 'string', minLength: 1, maxLength: 8192 },
      line: { type: 'integer', minimum: 1, maximum: 1000000 },
      column: { type: 'integer', minimum: 1, maximum: 1000000 },
      target: { type: 'string', description: 'A tab or pane id from ade_state to focus before opening.' }
    }, ['path']), annotations: { title: 'Open a project file', readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'ade_settings_get', description: 'Read-only. ADE\'s app settings (all, or the keys named) and the list of locked keys you cannot change.',
    inputSchema: object({ keys: { type: 'array', items: { type: 'string' }, maxItems: 64 } }), annotations: { title: 'Read ADE settings', readOnlyHint: true, openWorldHint: false } },
  { name: 'ade_settings_set', description: 'Change ADE app settings: an object of key to new value, keys and value types as ade_settings_get shows them. Applies at once in the open window. Locked keys (permissions, launch arguments, trust, data sent off this PC) are refused.',
    inputSchema: object({ settings: { type: 'object', description: 'For example {"theme": "light", "terminalFontSize": 14}.' } }, ['settings']), annotations: { title: 'Change ADE settings', readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'ade_update_check', description: 'Read-only. Whether there is a newer MoonerADE, a newer Claude Code / Codex / Cursor CLI, or a newer version of an installed plugin. Installs nothing.',
    inputSchema: object(), annotations: { title: 'Check for updates', readOnlyHint: true, openWorldHint: true } },
  { name: 'ade_feedback_submit', description: 'Send feedback about MoonerADE itself (not about the user\'s project) to its developers. MoonerADE shows it to the user in a dialog and sends it only if they press 제출; the call waits for that answer. Write the body in Korean markdown: the problem, what was expected, and a suggestion.',
    inputSchema: object({ title: { type: 'string', maxLength: 120, description: 'One line. No [ ] tags: MoonerADE adds the type tags.' }, body: { type: 'string', maxLength: 20000 }, types: { type: 'array', items: { type: 'string', enum: FEEDBACK_TYPES }, maxItems: 3 } }, ['title', 'body']),
    annotations: { title: 'Send feedback about MoonerADE', readOnlyHint: false, destructiveHint: false, openWorldHint: true } },
  { name: 'ade_notify', description: 'Show the user an OS notification from this chat (its title says which chat waits). Use it when you need the user to do something outside this chat and cannot go on without it, such as running a command you wrote for them, or when a long wait ends with something they must look at. Put what they must do in message, e.g. the command to run. Not for progress or for what you can say in the reply; at most 3 per minute.',
    inputSchema: object({ message: { type: 'string', minLength: 1, maxLength: 200, description: 'What the user should do or see. Plain text, one or two short lines.' } }, ['message']),
    annotations: { title: 'Notify the user', readOnlyHint: false, destructiveHint: false, openWorldHint: false } }
];
const OPS = { ade_state: 'state', ade_command: 'command', ade_open: 'open', ade_open_file: 'open-file', ade_settings_get: 'settings-get', ade_settings_set: 'settings-set', ade_update_check: 'updates', ade_feedback_submit: 'feedback', ade_notify: 'notify' };

function ask(request) {
  return new Promise((resolve, reject) => {
    if (!Number.isInteger(port) || !token) return reject(new Error('ADE control is not set up for this chat.'));
    const socket = net.connect({ host: '127.0.0.1', port }), chunks = [];
    const fail = () => reject(new Error('ADE control is not running. It may be turned off in ADE settings, plugins; turn it on and start a new message.'));
    socket.setTimeout(20 * 60_000, () => { socket.destroy(); reject(new Error('ADE control did not answer in time.')); });
    socket.on('error', fail);
    socket.on('connect', () => socket.write(`${JSON.stringify({ token, ...request, self })}\n`));
    socket.on('data', chunk => chunks.push(chunk));
    socket.on('close', () => {
      try {
        const answer = JSON.parse(Buffer.concat(chunks).toString('utf8').trim());
        answer.ok ? resolve(answer.value) : reject(new Error(answer.error?.message ?? 'ADE control refused the request.'));
      } catch { fail(); }
    });
  });
}

async function call(name, args) {
  const op = OPS[name];
  if (!op) throw Object.assign(new Error(`Unknown tool: ${name}`), { rpc: -32602 });
  return { content: [{ type: 'text', text: JSON.stringify(await ask({ op, args: args ?? {} })) }] };
}

const output = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
async function onMessage(message) {
  const { id, method, params } = message;
  if (method === undefined || id === undefined) return; // notifications (initialized, cancelled) and stray replies need no answer
  try {
    if (method === 'initialize') output({ id, result: { protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ade_control', version: VERSION }, instructions: INSTRUCTIONS } });
    else if (method === 'ping') output({ id, result: {} });
    else if (method === 'tools/list') output({ id, result: { tools: TOOLS } });
    else if (method === 'tools/call') {
      try { output({ id, result: await call(params?.name, params?.arguments) }); }
      catch (error) { if (error.rpc) throw error; output({ id, result: { isError: true, content: [{ type: 'text', text: error.message }] } }); }
    } else output({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (error) { output({ id, error: { code: error.rpc ?? -32603, message: error.message } }); }
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message && typeof message === 'object') void onMessage(message);
}).on('close', () => process.exit(0));

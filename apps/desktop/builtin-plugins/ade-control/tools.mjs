// What ADE control tells an agent: its tools to operate MoonerADE's window and settings, and how a call is carried out. The two ways to reach it
// share this file: mcp.mjs (a stdio server a terminal can run, which asks the host over loopback) and the host itself (an HTTP MCP endpoint, so a
// chat needs no process of its own). `ask({ op, args })` runs a request for the chat the call comes from; the transport supplies it.
import { COMMANDS, TARGETS } from './commands.mjs';
import { OPTION_PROPERTIES, MODEL_HELP } from '../agent-options.mjs';

const VERSION = '0.1.2';
const FEEDBACK_TYPES = ['bug', 'feature', 'pain', 'perf', 'design', 'question', 'praise'];

const INSTRUCTIONS = 'Tools to operate MoonerADE (the desktop app this chat runs in) when the user asks you to: open tabs and split panes, open a project file in the editor, open panels and settings sections, read and change app settings, check for updates, restart MoonerADE (installing a downloaded update), and send feedback about MoonerADE. ' +
  'They act on the window of this chat\'s project. ade_state shows tab and pane ids, the focused pane, the active editor file, and which chats are working or waiting; pass a tab or pane id as target to act on that one. Settings about permissions and trust are locked: tell the user to change those in Settings themselves. Feedback is only sent after the user presses 제출 in MoonerADE\'s dialog.';
const object = (properties = {}, required = []) => ({ type: 'object', properties, ...(required.length && { required }), additionalProperties: false });
const TOOLS = [
  { name: 'ade_state', description: 'Read-only. The app version, the open projects, and this project\'s window: its tabs, the focused pane, and what each pane shows. An editor pane lists its files and activeFile (a project-relative path). A chat pane has asking when it waits for the user and working while it runs. Use tab and pane ids as target on the other tools.',
    inputSchema: object(), annotations: { title: 'Read the ADE window', readOnlyHint: true, openWorldHint: false } },
  { name: 'ade_command', description: 'Run one of the ADE window\'s own commands, as the user would from the command palette. newTab: an empty tab; new<agent>/split<agent>: start that agent in a new tab / a pane on the right, in the background (the focus does not move; call ade_focus to show it), with an optional model and effort (' + MODEL_HELP + '); splitRight/splitDown: split the focused pane; closeTab/closePane close what is focused; nextEditorTab/prevEditorTab move between files in the focused editor; some (renameTab without title, launcher, movePaneTo, mergeTab, branch, openFile, palette, addProject) open a picker for the user. Pass target (a tab or pane id from ade_state) to run the command as if that tab or pane were focused. renameTab with title sets the name directly and skips the dialog; on a chat pane that renames the chat.',
    inputSchema: object({
      command: { type: 'string', enum: COMMANDS },
      target: { type: 'string', description: 'A tab or pane id from ade_state. The command then runs as if that were focused.' },
      title: { type: 'string', maxLength: 200, description: 'With renameTab only: the new name. Empty clears a custom tab name. No dialog.' },
      ...OPTION_PROPERTIES
    }, ['command']), annotations: { title: 'Run an ADE window command', readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'ade_focus', description: 'Bring a tab or pane to the front: the user then sees it. target is a tab id or a pane / chat id from ade_state. Tabs and chats other tools open stay in the background until you call this.',
    inputSchema: object({ target: { type: 'string', minLength: 1, maxLength: 128, description: 'A tab id, or a pane or chat id, from ade_state.' } }, ['target']), annotations: { title: 'Focus a tab or chat', readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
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
  { name: 'ade_settings_set', description: 'Change ADE app settings: an object of key to new value, keys and value types as ade_settings_get shows them. Applies at once in the open window. `chatDefaultPermission` is the permission mode of new chats (default, acceptEdits, plan, auto, bypassPermissions = no approval is asked); change it only when the user asks. Locked keys (launch arguments, trust, data sent off this PC) are refused. Exception: key `orchestration.knowledge` sets the knowledge store ({ folder: existing absolute folder, command: one line without ; & | < > ` or $( }); the rest of `orchestration` stays locked.',
    inputSchema: object({ settings: { type: 'object', description: 'For example {"theme": "light", "terminalFontSize": 14}.' } }, ['settings']), annotations: { title: 'Change ADE settings', readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'ade_update_check', description: 'Read-only. Whether there is a newer MoonerADE, a newer Claude Code / Codex CLI, or a newer version of an installed plugin. Installs nothing.',
    inputSchema: object(), annotations: { title: 'Check for updates', readOnlyHint: true, openWorldHint: true } },
  { name: 'ade_restart', description: 'Restart MoonerADE with no dialog to click, so it works while the user is away. By default it first installs a newer MoonerADE release (downloaded earlier, or fetched now) and starts that version; update:false restarts the same version. Open terminals and chats are kept and come back after the restart (they are not ended). If a restart would cut work off (a plugin at work, state that cannot be read) nothing happens and the reply has busy:true with the reasons: wait and call again. The answer comes back before the app quits: restarting:true with from and to (the version). This chat\'s tools are unreachable for a short while; afterwards ade_state shows the new appVersion. Only for when the user asked for a restart or an update.',
    inputSchema: object({ update: { type: 'boolean', description: 'Install a newer release first (default true). false: restart only.' } }),
    annotations: { title: 'Restart MoonerADE (and install an update)', readOnlyHint: false, destructiveHint: false, openWorldHint: true } },
  { name: 'ade_feedback_submit', description: 'Send feedback about MoonerADE itself (not about the user\'s project) to its developers. MoonerADE shows it to the user in a dialog and sends it only if they press 제출; the call waits for that answer. Write the body in Korean markdown: the problem, what was expected, and a suggestion.',
    inputSchema: object({ title: { type: 'string', maxLength: 120, description: 'One line. No [ ] tags: MoonerADE adds the type tags.' }, body: { type: 'string', maxLength: 20000 }, types: { type: 'array', items: { type: 'string', enum: FEEDBACK_TYPES }, maxItems: 3 } }, ['title', 'body']),
    annotations: { title: 'Send feedback about MoonerADE', readOnlyHint: false, destructiveHint: false, openWorldHint: true } },
  { name: 'ade_notify', description: 'Show the user an OS notification from this chat (its title says which chat waits). Use it when you need the user to do something outside this chat and cannot go on without it, such as running a command you wrote for them, or when a long wait ends with something they must look at. Put what they must do in message, e.g. the command to run. Clicking it opens this chat. Not for progress or for what you can say in the reply; at most 3 per minute.',
    inputSchema: object({ message: { type: 'string', minLength: 1, maxLength: 200, description: 'What the user should do or see. Plain text, one or two short lines.' },
      level: { type: 'string', enum: ['info', 'attention'], description: 'attention: you are blocked until the user acts (shown as a warning and this chat is marked red until they open it). info (default): they should know, nothing blocks.' } }, ['message']),
    annotations: { title: 'Notify the user', readOnlyHint: false, destructiveHint: false, openWorldHint: false } }
];
const OPS = { ade_state: 'state', ade_command: 'command', ade_open: 'open', ade_focus: 'focus', ade_open_file: 'open-file', ade_settings_get: 'settings-get', ade_settings_set: 'settings-set', ade_update_check: 'updates', ade_restart: 'restart', ade_feedback_submit: 'feedback', ade_notify: 'notify' };

async function call(name, args, ask) {
  const op = OPS[name];
  if (!op) throw Object.assign(new Error(`Unknown tool: ${name}`), { rpc: -32602 });
  return { content: [{ type: 'text', text: JSON.stringify(await ask({ op, args: args ?? {} })) }] };
}

export const MCP = { name: 'ade_control', version: VERSION, instructions: INSTRUCTIONS, tools: TOOLS, call };


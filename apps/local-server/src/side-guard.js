// What a side chat (chat-side.js) may do: read. This is the PreToolUse hook of its Claude process, which the CLI asks before every tool call whatever the
// permission mode and whatever the user's own rules allow; chat.js asks `sideRefusal` again for a call that reaches it as an approval request.
// The tools stay in the list the model sees (taking them out would lose the main conversation's cache), so a refused call is told why.
//   settings fragment: sideGuardSettings()  -> { hooks: { PreToolUse: [...] } } for the chat's --settings file (chat-launch-files.js)
//   the hook itself:   node side-guard.js   reads the hook input on stdin, prints a refusal or nothing. On any doubt it refuses.
import { pathToFileURL } from 'node:url';
import { shellWord } from './orchestration/write-guard.js';

const REASON = '사이드 채팅은 읽기만 할 수 있어 이 도구를 막았습니다. 바꿀 것이 있으면 본 대화에서 할 수 있도록 말로 알려 주세요.';
const READS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch', 'ToolSearch', 'AskUserQuestion']);

// Commands that only read, with the arguments that would make them write or start something else.
const PLAIN = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'pwd', 'echo', 'stat', 'file', 'du', 'df', 'nl', 'cut', 'tr', 'basename', 'dirname', 'realpath', 'which', 'diff', 'cmp', 'jq', 'grep', 'egrep', 'fgrep', 'cd', 'true']);
const UNLESS = {
  rg: /^--(?:pre|hostname-bin)/, tree: /^(?:-\w*o|--output)/, sort: /^(?:-\w*[oT]|--(?:o|c|t))/, uniq: /^[^-]/,
  find: /^-(?:exec|ok|delete|fprint|fls)/, sed: null
};
const GIT = new Set(['status', 'log', 'show', 'diff', 'blame', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'grep', 'describe', 'shortlog', 'cat-file', 'merge-base', 'name-rev']);
const GIT_FORMS = new Set(['branch', 'branch -a', 'branch -r', 'branch -v', 'branch -vv', 'branch --show-current', 'remote', 'remote -v', 'tag', 'stash list', 'worktree list']);
// PowerShell's own (Codex on Windows has no other shell). A script block or a calculated property needs a brace, which is a no before a name is looked at.
const CMDLETS = new Set(['get-content', 'gc', 'type', 'get-childitem', 'gci', 'dir', 'select-string', 'sls', 'get-item', 'gi', 'test-path', 'resolve-path', 'get-location', 'gl', 'measure-object', 'measure', 'select-object', 'select', 'sort-object', 'format-table', 'ft', 'format-list', 'fl', 'out-string']);
function reads([word, ...args], powershell) {
  const name = powershell ? word.toLowerCase() : word;
  if (PLAIN.has(name) || (powershell && CMDLETS.has(name))) return true;
  if (name === 'git') {
    while (args[0] === '--no-pager' || args[0] === '-C') args.splice(0, args[0] === '-C' ? 2 : 1);
    return GIT_FORMS.has(args.join(' ')) || (GIT.has(args[0]) && !args.some(item => /^(?:--output|--ext-diff|--textconv|--open-files|-O)/.test(item)));
  }
  // `sed -n 10,40p file`: printing lines is the only thing it may be asked.
  if (name === 'sed') return args[0] === '-n' && /^[\d,$p;\s]+$/.test(args[1] ?? '') && !args.slice(2).some(item => item.startsWith('-'));
  return Object.hasOwn(UNLESS, name) && !args.some(item => UNLESS[name].test(item));
}
// A command line as the commands and words the shell makes of it, or null when it holds what could run or write something else: a redirect, a substitution, a variable, a job.
function split(command, powershell) {
  if (typeof command !== 'string' || (powershell && /[\u2018-\u201e]/.test(command))) return null; // PowerShell takes curly quotes for quotes too
  const line = command.replace(/(^|\s)2>(?:&1|\/dev\/null)(?=[\s|;&]|$)/g, '$1');
  const parts = [[]]; let word = null, at = 0;
  const end = () => { if (word !== null) parts.at(-1).push(word); word = null; };
  while (at < line.length) {
    const char = line[at];
    if (char === "'") { const close = line.indexOf("'", at + 1); if (close < 0) return null; word = (word ?? '') + line.slice(at + 1, close); at = close + 1; continue; }
    if (char === '"') {
      word ??= '';
      for (at++; line[at] !== '"'; at++) { if (at >= line.length || line[at] === '$' || line[at] === '`') return null; if (line[at] === '\\' && !powershell) at++; word += line[at] ?? ''; }
      at++; continue;
    }
    if (char === '\\' && !powershell) { if (at + 1 >= line.length || /[\r\n]/.test(line[at + 1])) return null; word = (word ?? '') + line[at + 1]; at += 2; continue; }
    if (/[ \t]/.test(char)) { end(); at++; continue; }
    if (/[;|\r\n]/.test(char) || (char === '&' && line[at + 1] === '&')) { end(); parts.push([]); at += (char === '|' || char === '&') && line[at + 1] === char ? 2 : 1; continue; }
    if (/[<>&(){}$`]/.test(char) || (char === '#' && word === null)) return null;
    word = (word ?? '') + char; at++;
  }
  end();
  return parts.filter(part => part.length);
}
/** Whether a command line does nothing but read. */
export function readsOnly(command, { powershell = false } = {}) {
  const commands = split(command, powershell);
  return Boolean(commands?.length) && commands.every(part => reads(part, powershell));
}
/** The same for a command as Codex asks about it: the shell it starts and the line it gives it (`/bin/zsh -lc 'cat a.txt'`). */
export function codexReads(command) {
  const [[shell = '', flag, line, ...rest] = [], ...more] = split(command) ?? [], name = shell.split(/[\\/]/).at(-1).toLowerCase().replace(/\.exe$/, '');
  if (more.length || rest.length || !line) return false;
  if (['bash', 'zsh', 'sh'].includes(name)) return /^-l?c$/.test(flag) && readsOnly(line);
  return ['pwsh', 'powershell'].includes(name) && /^-command$/i.test(flag) && readsOnly(line, { powershell: true });
}

/** Why a side chat may not make this call, or null when it may. */
export const sideRefusal = (tool, input) => READS.has(tool) || (tool === 'Bash' && input?.run_in_background !== true && readsOnly(input?.command)) ? null : REASON;

export const sideGuardSettings = ({ node = process.execPath, script = import.meta.filename } = {}) => ({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: [node, script].map(shellWord).join(' ') }] }] } });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let refusal = REASON;
  try {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    const call = JSON.parse(input); refusal = sideRefusal(call.tool_name, call.tool_input);
  } catch { /* what cannot be read is refused */ }
  if (refusal) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal } }));
}

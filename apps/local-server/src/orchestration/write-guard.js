// A Claude runner's write guard (docs/ORCHESTRATOR.md, "프로젝트 접근"). A runner starts in the automatic permission mode, where the CLI decides by
// itself which steps are safe: a file tool that writes outside the folders the runner works in would run without anyone being asked. This file is
// the PreToolUse hook that makes such a call ask instead: the CLI then sends the host its ordinary approval request, and the user sees it as a
// card under "확인 필요" like any other approval of a runner. What is inside the folders is left to the CLI as before.
// It covers the file tools only. A shell command is not seen here (no agent can be stopped per call there); what a turn changed outside is found
// when the turn ends (claims.js). The guard never refuses and never breaks a call: on any doubt it says nothing.
//   settings fragment: guardSettings(roots)        -> { hooks: { PreToolUse: [...] } } for the chat's --settings file (chat-launch-files.js)
//   the hook itself:   node write-guard.js <root>...  reads the hook input on stdin, prints a decision or nothing
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const GUARD_TOOLS = 'Edit|Write|MultiEdit|NotebookEdit';
export const GUARD_ROOTS = 64;
const inside = (target, root) => { const rest = path.relative(root, target); return rest === '' || (!rest.startsWith('..') && !path.isAbsolute(rest)); };
// The real place of a path that may not exist yet (a new file in a new folder): its nearest existing ancestor resolved, the rest appended.
async function place(file) {
  let at = path.resolve(file);
  const rest = [];
  for (;;) {
    try { return path.join(await fs.realpath(at), ...rest); }
    catch { const up = path.dirname(at); if (up === at) return path.resolve(file); rest.unshift(path.basename(at)); at = up; }
  }
}
// The CLI's own files (plans, memory, its scratch space) are not the user's projects: writing them asks nobody.
const SCRATCH = [os.tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp'])];
const ownPlaces = (env, scratch) => [env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), ...scratch];

// -> the hook's answer for one tool call: null (say nothing, the CLI decides as it would) or the decision that makes it ask.
export async function guardDecision(input, roots, { env = process.env, scratch = SCRATCH } = {}) {
  const target = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path;
  if (typeof target !== 'string' || !target) return null;
  const file = await place(path.resolve(typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd(), target));
  for (const root of [...roots, ...ownPlaces(env, scratch)]) if (inside(file, await place(root))) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: `ADE: ${file} is outside the folders this runner works in.` } };
}

// Claude runs a command hook through a shell (Git Bash on Windows), so every word is quoted for a POSIX shell and paths use forward slashes.
export const shellWord = value => `'${value.replaceAll('\\', '/').replaceAll("'", "'\"'\"'")}'`;
export function guardSettings(roots, { node = process.execPath, script = import.meta.filename } = {}) {
  const list = [...new Set((Array.isArray(roots) ? roots : []).filter(item => typeof item === 'string' && path.isAbsolute(item)))].slice(0, GUARD_ROOTS);
  if (!list.length) return {};
  return { hooks: { PreToolUse: [{ matcher: GUARD_TOOLS, hooks: [{ type: 'command', command: [node, script, ...list].map(shellWord).join(' ') }] }] } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    let text = '';
    for await (const chunk of process.stdin) { text += chunk; if (text.length > 4 * 1024 * 1024) throw new Error('too large'); }
    const decision = await guardDecision(JSON.parse(text), process.argv.slice(2));
    if (decision) process.stdout.write(JSON.stringify(decision));
  } catch { /* nothing said: the call goes on as if there were no guard */ }
}

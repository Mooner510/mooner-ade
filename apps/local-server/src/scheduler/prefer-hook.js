// Makes a chat's agent use a saved scheduler Command instead of running the same shell line again (docs/SCHEDULER.md "저장된 Command를 먼저 쓰게 하기").
// A prompt that only asks for it is not enough: a real agent (Haiku, 2026-12-07) ran a saved check by shell three times, and a Command saved in the middle
// of a chat is not in the prompt the chat started with. This file is the PreToolUse hook on the agent's Bash tool: when the line is the one a Command of
// this project saves (same steps, same folder), the call is refused once with the Command's id, and the agent calls sched_run instead (its answer is a digest
// of the output, which saves the agent's context). The same line a second time goes through (sched_run may be refused, or the raw output is what is needed).
// It reads the Commands from the scheduler's own commands.json at each call, so a Command saved a moment ago counts at once. It never breaks a call: on any
// doubt it says nothing and the call goes on as if there were no hook.
//   settings fragment: preferSettings(schedulerRoot)  -> { hooks: { PreToolUse: [...] } } for the chat's --settings file (chat-launch-files.js)
//   the hook itself:   node prefer-hook.js <schedulerRoot>  reads the hook input on stdin, prints a decision or nothing
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const PREFER_WINDOW_MS = 10 * 60_000;
// Output filters an agent puts at the end of a line to shorten what it reads; the Command itself prints in full and sched_run digests it.
const FILTERS = new Set(['tail', 'head', 'grep', 'egrep', 'rg', 'tee', 'wc', 'cat', 'less', 'more', 'sort', 'uniq', 'cut', 'awk', 'sed', 'tr']);
// What an agent adds after the line to see how it ended (`; echo "exit=$?"`): it prints a word and changes nothing (a real Haiku run did it each time).
const NOTES = new Set(['echo', 'printf', 'true']);
const inside = (target, root) => { const rest = path.relative(root, target); return rest === '' || (!rest.startsWith('..') && !path.isAbsolute(rest)); };

// A line cut where one command ends (&&, ||, ;, |, a new line) outside quotes: [{ text, before }], `before` the separator in front of the step.
// The same cut as scheduler/repeat.ts splitCommand (the web side keeps the separators out).
export function steps(line) {
  const out = [];
  let current = '', quote = '', before = '';
  const push = next => { const text = current.trim(); if (text) out.push({ text, before }); current = ''; before = next; };
  for (let at = 0; at < line.length; at++) {
    const char = line[at];
    if (quote) { current += char; if (char === quote) quote = ''; else if (char === '\\' && quote === '"') current += line[++at] ?? ''; continue; }
    if (char === '"' || char === "'") { quote = char; current += char; continue; }
    if (char === '\\' && line[at + 1] === '\n') { at++; current += ' '; continue; }
    const two = line.slice(at, at + 2);
    if (two === '&&' || two === '||') { push(two); at++; continue; }
    if (char === ';' || char === '|' || char === '\n') { push(char === '\n' ? ';' : char); continue; }
    current += char;
  }
  push('');
  return out;
}
// A step with its redirections (> file, 2>&1, < file) and a trailing & gone, spacing made one.
const tidy = text => text.replace(/\s+\d?>>?\s*&?\S+/g, ' ').replace(/\s+<\s*\S+/g, ' ').replace(/\s*&\s*$/, '').trim().replace(/\s+/g, ' ');
const unquote = word => word.replace(/^(['"])(.*)\1$/, '$2');

// What a line does: { key, dir }. The `cd` steps in front are folded into the folder (a line is the same wherever it is written from), trailing output
// filters and notes are dropped, and the rest is the key. null when nothing is left.
export function sequence(line, startDir) {
  let dir = path.resolve(startDir);
  const all = steps(line.split('\n').filter(row => !row.trim().startsWith('#')).join('\n'));
  let end = all.length;
  const tail = step => { const first = tidy(step.text).split(' ')[0]; return (step.before === '|' && FILTERS.has(first)) || (step.before !== '|' && NOTES.has(first)); };
  while (end > 1 && tail(all[end - 1])) end--;
  const rest = [];
  for (const step of all.slice(0, end)) {
    const text = tidy(step.text), cd = /^cd\s+(\S+)$/.exec(text);
    if (cd && rest.length === 0 && step.before !== '|' && step.before !== '||') { dir = path.resolve(dir, unquote(cd[1])); continue; }
    if (text) rest.push({ text, before: rest.length ? step.before : '' });
  }
  return rest.length ? { key: rest.map(step => `${step.before} ${step.text}`).join('\n'), dir } : null;
}

// The saved Commands the hook may point to: shell and service of a project, with the line each runs and the folder it runs in.
export function savedLines(commands) {
  const out = [];
  for (const command of Array.isArray(commands) ? commands : []) {
    const spec = command?.kind === 'service' ? command.service : command?.kind === 'shell' ? command.shell : null;
    const root = command?.scope?.type === 'project' ? command.scope.root : '';
    if (!spec || typeof root !== 'string' || !path.isAbsolute(root) || typeof command.id !== 'string') continue;
    const line = spec.source === 'file' ? [spec.file, ...(Array.isArray(spec.args) ? spec.args : [])].join(' ') : String(spec.script ?? '');
    if (!line.trim()) continue;
    const found = sequence(line, spec.cwd || root);
    if (found) out.push({ id: command.id, name: String(command.name ?? ''), service: command.kind === 'service', timeoutSec: Number(spec.timeoutSec) || 0, root, ...found });
  }
  return out;
}

// The saved Command that is the line `command` run from `cwd`, or null.
export function findSaved(command, cwd, saved) {
  const asked = sequence(command, cwd);
  return asked ? saved.find(item => item.key === asked.key && item.dir === asked.dir) ?? null : null;
}

export const preferReason = found => `ADE: this command is saved as the scheduler Command "${found.name}" (id ${found.id}). Call sched_run { id: "${found.id}"${found.service ? '' : `, wait: ${Math.min(found.timeoutSec || 600, 600)}`} } instead: `
  + `${found.service ? 'it turns on the service' : 'it runs the same script and answers at the end with a digest of the output, which saves your context'}. `
  + 'If you need the raw output or sched_run is refused, run the same command again and it will go through.';

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}

// -> the hook's answer for one tool call: null (say nothing, the call goes on) or a deny with the Command to use.
export async function preferDecision(input, schedulerRoot, { now = Date.now, window = PREFER_WINDOW_MS } = {}) {
  const command = input?.tool_input?.command;
  if (typeof command !== 'string' || !command.trim() || typeof input.cwd !== 'string' || !input.cwd) return null;
  const saved = savedLines(await readJson(path.join(schedulerRoot, 'commands.json'), [])).filter(item => inside(path.resolve(input.cwd), item.root));
  const found = saved.length ? findSaved(command, input.cwd, saved) : null;
  if (!found) return null;
  // Refused once per chat session and line: the second time it goes through.
  const seenFile = path.join(schedulerRoot, 'prefer-seen.json');
  const key = crypto.createHash('sha1').update(`${input.session_id ?? ''}\0${found.id}\0${command.trim()}`).digest('hex').slice(0, 24);
  const at = now(), seen = await readJson(seenFile, {});
  const live = Object.fromEntries(Object.entries(seen && typeof seen === 'object' ? seen : {}).filter(([, time]) => typeof time === 'number' && at - time < window));
  if (live[key]) return null;
  live[key] = at;
  const tmp = `${seenFile}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(live), { mode: 0o600 }).then(() => fs.rename(tmp, seenFile), () => fs.unlink(tmp).catch(() => {}));
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: preferReason(found) } };
}

// Claude runs a command hook through a shell (Git Bash on Windows), so every word is quoted for a POSIX shell and paths use forward slashes.
const word = value => `'${value.replaceAll('\\', '/').replaceAll("'", "'\"'\"'")}'`;
// The shell only starts node when the Commands file names a shell or service Command at all: a chat of a PC without one pays for a grep, not a process.
export function preferSettings(schedulerRoot, { node = process.execPath, script = import.meta.filename } = {}) {
  if (typeof schedulerRoot !== 'string' || !path.isAbsolute(schedulerRoot)) return {};
  const file = word(path.join(schedulerRoot, 'commands.json'));
  const command = `if grep -qE '"kind":"(shell|service)"' ${file} 2>/dev/null; then ${[node, script, schedulerRoot].map(word).join(' ')}; fi`;
  return { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command, timeout: 5 }] }] } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    let text = '';
    for await (const chunk of process.stdin) { text += chunk; if (text.length > 4 * 1024 * 1024) throw new Error('too large'); }
    const decision = await preferDecision(JSON.parse(text), process.argv[2]);
    if (decision) process.stdout.write(JSON.stringify(decision));
  } catch { /* nothing said: the call goes on as if there were no hook */ }
}

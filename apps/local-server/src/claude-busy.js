import { promises as fs } from 'node:fs';
import path from 'node:path';
import { transcriptOf } from './claude-cache.js';
import { createProcessTable } from './process-table.js';

// Whether a running Claude Code still has (or is about to continue) work, so an update that restarts the app does not cut it off.
// A session that looks idle can still be waiting on a background shell or a Monitor and will carry on by itself when that ends.
// shortcut: Claude Code writes its own state to <config>/sessions/<pid>.json (status: idle | busy | shell | waiting), which is the
// source of truth here; the transcript only adds scheduled wakeups, which that status does not cover. Both are CLI internals
// (checked against v2.1.318/319), so a file that cannot be read counts as busy instead of being guessed idle.
const TAIL = 2 * 1024 * 1024;
// A wakeup fires a little after its scheduled time; within this window it still counts as pending.
const WAKEUP_GRACE = 2 * 60_000;

// Claude Code 2.1.337 writes `idle` while a background Bash or a Monitor still runs once its turn has ended (observed 2026-12-09: both
// running, status idle for the whole wait). Its own `shell` value is only for display; the session file gets the raw one. Such a task
// is a shell the CLI started and that is still alive as a direct child of it, so an `idle` with one under it is not idle. A finished
// task's shell is gone. The Bash tool's command line (the same on Windows, where it is Git Bash) is `source <config>/shell-snapshots/
// snapshot-<shell>-<time>-<id>.sh ... && eval <command> && pwd -P >| <tmp>/claude-<id>-cwd`; the snapshot part is missing when no
// snapshot could be made, the cwd file never is. The PowerShell tool (Windows) has no such mark, so there any PowerShell directly under the CLI counts
// (an MCP server through `cmd /c` is common and does not). Read from CLI internals of 2.1.337 and checked on macOS only.
// A shell the CLI started ahead (2.1.358, seen on Windows) has neither mark: the command reaches it through stdin and its command line holds only the waiting script, with
// `__claude_bytes` in it. Unused, such a shell is gone within a minute, so one that is there is taken for work.
const BASH_TOOL_SHELL = /shell-snapshots|claude-[0-9a-z]{2,}-cwd|__claude_bytes|__CLAUDE_MARK_PATH/;
const POWERSHELL = /^(?:powershell|pwsh)(?:\.exe)?$/;
const programOf = command => (command.match(/^"[^"]*"|^\S+/)?.[0] ?? '').replace(/^"|"$/g, '').split(/[\\/]/).pop().toLowerCase();
export const backgroundShells = (table, pid, platform = process.platform) => table.filter(item => item.ppid === pid && (BASH_TOOL_SHELL.test(item.command) || (platform === 'win32' && POWERSHELL.test(programOf(item.command)))));
// One reader for the process: on Windows it is a PowerShell kept running, so it is started once and only when first needed.
let reader = null;
const processTable = pid => (reader ??= createProcessTable())([pid]);

// busy: a turn or subagent is running; shell: a background shell/PowerShell/Monitor task is running; waiting: a permission or question dialog.
const BUSY_STATUS = { busy: 'turn', shell: 'background', waiting: 'waiting' };

// The last ScheduleWakeup of this process (lines before `startedAt` belong to a process that is gone) is pending until it fires
// (a `scheduled_task_fire` entry) or is stopped. Returns the time it is due, or 0.
export function pendingWakeup(text, { startedAt = 0 } = {}) {
  let due = 0;
  for (const line of text.split('\n')) {
    const result = line.includes('"scheduledFor"'), fire = line.includes('"subtype":"scheduled_task_fire"');
    if (!result && !fire) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; } // the first line of a tail is usually cut off
    const at = Date.parse(entry.timestamp);
    if (!at || at < startedAt) continue;
    if (fire && entry.type === 'system' && entry.subtype === 'scheduled_task_fire') due = 0;
    else if (result && entry.type === 'user' && typeof entry.toolUseResult?.scheduledFor === 'number') due = entry.toolUseResult.stopped ? 0 : entry.toolUseResult.scheduledFor;
  }
  return due;
}

async function readTail(file) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat(), length = Math.min(size, TAIL), buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally { await handle.close(); }
}

// Resolves `{ busy: false }` or `{ busy: true, kind, detail }` for the Claude process `pid` that runs under `configDir`.
// `table`, `platform` and `read` (tests): the process list, the platform, and how to read the list when `table` is left out.
export async function claudeBusy(configDir, pid, now = Date.now(), { table, platform = process.platform, read = processTable } = {}) {
  let session;
  try { session = JSON.parse(await fs.readFile(path.join(configDir, 'sessions', `${pid}.json`), 'utf8')); }
  catch { return { busy: true, kind: 'unknown', detail: '세션 상태 파일을 읽을 수 없습니다' }; }
  if (session?.pid !== pid) return { busy: true, kind: 'unknown', detail: '세션 상태 파일이 이 프로세스의 것이 아닙니다' };
  if (BUSY_STATUS[session.status]) return { busy: true, kind: BUSY_STATUS[session.status] };
  if (session.status !== 'idle') return { busy: true, kind: 'unknown', detail: `알 수 없는 상태 (${String(session.status).slice(0, 20)})` };
  const file = await transcriptOf(configDir, session).catch(() => null);
  if (file) {
    const due = pendingWakeup(await readTail(file).catch(() => ''), { startedAt: Number(session.startedAt) || 0 });
    if (due && due + WAKEUP_GRACE > now) return { busy: true, kind: 'scheduled', detail: `예약된 작업이 ${new Date(due).toLocaleTimeString('ko-KR')}에 실행될 예정입니다` };
  }
  const processes = table ?? await read(pid).catch(() => null);
  if (!processes) return { busy: true, kind: 'unknown', detail: '프로세스 목록을 읽을 수 없습니다' };
  if (backgroundShells(processes, pid, platform).length) return { busy: true, kind: 'background', detail: '백그라운드 셸이 실행 중입니다' };
  return { busy: false };
}

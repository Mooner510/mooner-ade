import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backgroundShells, claudeBusy, pendingWakeup } from '../apps/local-server/src/claude-busy.js';
import { parseProcessTable, runningCommands, terminalProcesses } from '../apps/local-server/src/terminal-processes.js';

const sessionId = '5450d9b4-ef97-4365-80a9-40e9e92cc1a0', cwd = '/Users/me/my_project';
const T = iso => Date.parse(iso);
const started = T('2026-11-06T10:00:00.000Z');
// A ScheduleWakeup result, a fired wakeup and a stop, in the shapes Claude Code writes them to the transcript.
const scheduled = (at, dueIso, extra = {}) => JSON.stringify({ type: 'user', timestamp: at, toolUseResult: { scheduledFor: T(dueIso), clampedDelaySeconds: 600, wasClamped: false, ...extra } });
const fired = at => JSON.stringify({ type: 'system', subtype: 'scheduled_task_fire', timestamp: at, taskKind: 'loop', cronKind: 'loop' });

async function config(session, lines) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-busy-'));
  await fs.mkdir(path.join(dir, 'sessions'));
  if (session) await fs.writeFile(path.join(dir, 'sessions', `${session.pid}.json`), JSON.stringify({ sessionId, cwd, startedAt: started, ...session }));
  if (lines) {
    const project = path.join(dir, 'projects', '-Users-me-my-project');
    await fs.mkdir(project, { recursive: true });
    await fs.writeFile(path.join(project, `${sessionId}.jsonl`), lines.join('\n') + '\n');
  }
  return dir;
}

test('Claude reports its own state: a turn, a background task and a waiting dialog all count as busy', async () => {
  for (const [status, kind] of [['busy', 'turn'], ['shell', 'background'], ['waiting', 'waiting']])
    assert.deepEqual(await claudeBusy(await config({ pid: 42, status }), 42), { busy: true, kind });
  assert.deepEqual(await claudeBusy(await config({ pid: 42, status: 'idle' }), 42, Date.now(), { table: [] }), { busy: false });
});

// What `ps` shows for the CLI (pid 42): the Bash tool's shell, started from the CLI's shell-snapshots file, and an MCP server.
const shellOf = (pid, ppid) => ({ pid, ppid, command: `/bin/zsh -c source /Users/me/.claude/shell-snapshots/snapshot-zsh-1796783704325-pwmaei.sh 2>/dev/null || true && eval 'sleep 600'` });
const mcp = { pid: 90, ppid: 42, command: 'node /usr/local/bin/mcp-remote https://example.com/mcp' };

test('an idle status with the CLI\'s Bash shell still alive under it is a background task, not idle', async () => {
  const dir = await config({ pid: 42, status: 'idle' });
  assert.deepEqual(await claudeBusy(dir, 42, Date.now(), { table: [shellOf(50, 42), mcp] }), { busy: true, kind: 'background', detail: '백그라운드 셸이 실행 중입니다' });
  assert.deepEqual(await claudeBusy(dir, 42, Date.now(), { table: [mcp] }), { busy: false }, 'an MCP server alone is not work');
  assert.deepEqual(await claudeBusy(dir, 42, Date.now(), { table: [shellOf(51, 7)] }), { busy: false }, 'another process\'s shell is not this one\'s');
  assert.deepEqual(backgroundShells([shellOf(50, 42), shellOf(51, 42), mcp], 42).map(item => item.pid), [50, 51]);
});

// What the Windows reader (process-table.js) lists under the CLI: Git Bash from the Bash tool, PowerShell from the PowerShell tool, an MCP server through cmd.
const gitBash = (pid, ppid, snapshot = true) => ({ pid, ppid, command: `"C:\\Program Files\\Git\\bin\\bash.exe" -c ${snapshot ? 'source /c/Users/me/.claude/shell-snapshots/snapshot-bash-1796783704325-ab12cd.sh 2>/dev/null || true && ' : ''}eval 'sleep 600' && pwd -P >| /tmp/claude-b519-cwd` });
const powershell = (pid, ppid) => ({ pid, ppid, command: '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -Command Start-Sleep 600' });
const cmdMcp = { pid: 91, ppid: 42, command: 'C:\\Windows\\System32\\cmd.exe /c npx -y some-mcp-server' };

test('Windows: Git Bash of the Bash tool counts with or without a snapshot, and so does PowerShell directly under the CLI', async () => {
  const dir = await config({ pid: 42, status: 'idle' });
  const busy = { busy: true, kind: 'background', detail: '백그라운드 셸이 실행 중입니다' };
  assert.deepEqual(await claudeBusy(dir, 42, Date.now(), { platform: 'win32', table: [gitBash(50, 42), cmdMcp] }), busy);
  assert.deepEqual(await claudeBusy(dir, 42, Date.now(), { platform: 'win32', table: [gitBash(50, 42, false), cmdMcp] }), busy, 'no snapshot: the cwd file still marks it');
  assert.deepEqual(await claudeBusy(dir, 42, Date.now(), { platform: 'win32', table: [powershell(52, 42), cmdMcp] }), busy);
  assert.deepEqual(await claudeBusy(dir, 42, Date.now(), { platform: 'win32', table: [cmdMcp] }), { busy: false }, 'cmd /c of an MCP server is not work');
  assert.deepEqual(await claudeBusy(dir, 42, Date.now(), { platform: 'win32', table: [powershell(52, 7), gitBash(53, 7)] }), { busy: false }, 'under another process');
});

test('PowerShell is a task only on Windows; elsewhere a process of that name is left alone', async () => {
  assert.equal(backgroundShells([powershell(52, 42)], 42, 'darwin').length, 0);
  assert.equal(backgroundShells([powershell(52, 42)], 42, 'win32').length, 1);
  assert.equal(backgroundShells([{ pid: 60, ppid: 42, command: 'pwsh' }, { pid: 61, ppid: 42, command: '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -c x' }], 42, 'win32').length, 2);
  assert.equal(backgroundShells([{ pid: 62, ppid: 42, command: 'C:\\tools\\powershell-helper.exe' }], 42, 'win32').length, 0, 'the program name must be exactly PowerShell');
});

test('an idle status is not trusted when the process list cannot be read', async () => {
  const dir = await config({ pid: 42, status: 'idle' });
  for (const read of [async () => null, async () => { throw new Error('powershell is blocked'); }]) {
    const result = await claudeBusy(dir, 42, Date.now(), { read });
    assert.equal(result.busy, true);
    assert.equal(result.kind, 'unknown');
    assert.ok(result.detail);
  }
  assert.deepEqual(await claudeBusy(dir, 42, Date.now(), { read: async pid => [shellOf(50, pid)] }), { busy: true, kind: 'background', detail: '백그라운드 셸이 실행 중입니다' }, 'the reader is asked for this pid');
});

test('a state that cannot be read is never taken for idle', async () => {
  for (const dir of [await config(null), await config({ pid: 43, status: 'idle' }), await config({ pid: 42 }), await config({ pid: 42, status: 'sleeping' })]) {
    const result = await claudeBusy(dir, 42);
    assert.equal(result.busy, true);
    assert.equal(result.kind, 'unknown');
    assert.ok(result.detail);
  }
});

test('an idle Claude with a wakeup still scheduled is busy until it fires', async () => {
  const lines = [scheduled('2026-11-06T10:10:00.000Z', '2026-11-06T10:20:00.000Z')];
  const dir = await config({ pid: 42, status: 'idle' }, lines);
  const before = await claudeBusy(dir, 42, T('2026-11-06T10:15:00.000Z'));
  assert.equal(before.busy, true);
  assert.equal(before.kind, 'scheduled');
  assert.deepEqual(await claudeBusy(dir, 42, T('2026-11-06T10:23:00.000Z')), { busy: false }, 'long past due, within no grace: nothing is coming');
  assert.equal((await claudeBusy(dir, 42, T('2026-11-06T10:21:00.000Z'))).busy, true, 'a moment past due it is still about to fire');
  const afterFire = await config({ pid: 42, status: 'idle' }, [...lines, fired('2026-11-06T10:20:05.000Z')]);
  assert.deepEqual(await claudeBusy(afterFire, 42, T('2026-11-06T10:15:00.000Z')), { busy: false });
});

test('pendingWakeup follows the last schedule of this process', () => {
  const text = lines => lines.join('\n');
  const due = '2026-11-06T10:20:00.000Z';
  assert.equal(pendingWakeup(text([scheduled('2026-11-06T10:10:00.000Z', due)]), { startedAt: started }), T(due));
  assert.equal(pendingWakeup(text([scheduled('2026-11-06T10:10:00.000Z', due), fired('2026-11-06T10:20:01.000Z')]), { startedAt: started }), 0);
  assert.equal(pendingWakeup(text([scheduled('2026-11-06T10:10:00.000Z', due), scheduled('2026-11-06T10:12:00.000Z', due, { stopped: true, cancelledWakeups: 1 })]), { startedAt: started }), 0);
  assert.equal(pendingWakeup(text([scheduled('2026-11-06T10:10:00.000Z', due), fired('2026-11-06T10:20:01.000Z'), scheduled('2026-11-06T10:21:00.000Z', '2026-11-06T10:40:00.000Z')]), { startedAt: started }), T('2026-11-06T10:40:00.000Z'));
  // A wakeup recorded before this process started belongs to a Claude that is gone; a cut-off first line of a tail is skipped.
  assert.equal(pendingWakeup(text([scheduled('2026-11-06T09:50:00.000Z', due)]), { startedAt: started }), 0);
  assert.equal(pendingWakeup(text(['"scheduledFor": 5}', scheduled('2026-11-06T10:10:00.000Z', due)]), { startedAt: started }), T(due));
  assert.equal(pendingWakeup('', { startedAt: started }), 0);
});

test('only commands count under a plain shell, not console helpers', () => {
  const table = parseProcessTable(`
    100 1 pwsh.exe
    101 100 conhost.exe
    102 100 "C:\\Program Files\\nodejs\\node.exe" server.js
    103 102 cmd.exe /c build
    200 1 bash
    201 200 OpenConsole.exe
  `);
  const inspect = terminalProcesses(table);
  assert.deepEqual(inspect(100).descendants.map(item => item.pid), [101, 102, 103]);
  assert.deepEqual(runningCommands(inspect(100).descendants).map(item => item.pid), [102, 103]);
  assert.deepEqual(runningCommands(inspect(200).descendants), []);
  assert.deepEqual(inspect(999).descendants, []);
});

// What 2.1.358 starts ahead on Windows: the command comes in through stdin, so neither mark of the Bash tool is on its command line.
test('a shell the CLI started ahead counts as a background task too', async () => {
  const dir = await config({ pid: 42, status: 'idle' });
  const ahead = { pid: 55, ppid: 42, command: `"C:\\Program Files\\Git\\bin\\bash.exe" -c "(( BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 403 )) || exit 1; IFS= read -r -N 8 __claude_bytes; export PATH=$__CLAUDE_MARK_PATH"` };
  assert.deepEqual(await claudeBusy(dir, 42, Date.now(), { platform: 'win32', table: [ahead, cmdMcp] }), { busy: true, kind: 'background', detail: '백그라운드 셸이 실행 중입니다' });
  assert.equal(backgroundShells([{ ...ahead, ppid: 7 }], 42, 'win32').length, 0);
});

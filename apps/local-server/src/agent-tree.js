import { spawnSync } from 'node:child_process';

// The agent CLIs this server started (chats, model and history probes), so none outlives it. A CLI is not stopped by its parent's death:
// An ACP agent (`agent stdio`) can keep running after its stdin is gone, with the MCP servers it started (GitLens' `gk mcp` and more) under it. Each server that
// ended in a hurry (a test run, a crash that still reached its exit handler, a quit during a probe) used to leave such a tree behind.
const live = new Set();

export function trackAgent(child) {
  if (!child?.pid) return child;
  live.add(child);
  const done = () => live.delete(child);
  child.once('exit', done); child.once('error', done);
  return child;
}

// The pids below `root`, deepest first, from one `ps` listing (macOS and Linux; Windows kills the tree with taskkill instead).
export function descendantsOf(root, table = processTable()) {
  const children = new Map();
  for (const [pid, parent] of table) children.set(parent, [...(children.get(parent) ?? []), pid]);
  const found = [], walk = pid => { for (const child of children.get(pid) ?? []) { walk(child); found.push(child); } };
  walk(root);
  return found;
}

function processTable() {
  const listing = spawnSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8', timeout: 2000, windowsHide: true });
  return String(listing.stdout ?? '').split('\n').flatMap(line => { const [pid, parent] = line.trim().split(/\s+/).map(Number); return Number.isInteger(pid) && Number.isInteger(parent) ? [[pid, parent]] : []; });
}

// Stops every tracked CLI and what it started. Synchronous, so it also runs in a 'exit' handler.
export function stopAgents(signal = 'SIGTERM', { platform = process.platform, kill = process.kill.bind(process), run = spawnSync, table } = {}) {
  const roots = [...live].filter(child => child.exitCode === null && child.signalCode === null).map(child => child.pid);
  live.clear();
  if (platform === 'win32') { for (const pid of roots) run('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); return roots; }
  if (!roots.length) return roots;
  const snapshot = table ?? processTable();
  for (const root of roots) for (const pid of [...descendantsOf(root, snapshot), root]) { try { kill(pid, signal); } catch { /* already gone */ } }
  return roots;
}

// Ends one CLI and what it started (a probe that is done): the CLI's own exit does not take its MCP servers along.
export function killAgentTree(child, signal = 'SIGTERM', { platform = process.platform, kill = process.kill.bind(process), table, run = spawnSync } = {}) {
  if (!child) return;
  const running = Number.isInteger(child.pid) && child.exitCode == null && child.signalCode == null;
  if (running && platform === 'win32') run('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); // the whole tree, like stopAgents
  const below = running && platform !== 'win32' ? descendantsOf(child.pid, table) : [];
  try { child.kill(signal); } catch { /* gone */ }
  for (const pid of below) { try { kill(pid, signal); } catch { /* gone */ } }
}

let hooked = false;
// Stops the tracked CLIs when this process ends, whatever way it ends through (a signal handler that calls process.exit included).
export function stopAgentsOnExit() {
  if (hooked) return; hooked = true;
  process.on('exit', () => { stopAgents('SIGKILL'); });
}

// Two real runner sessions of one topic, one after the other, through ADE's own runners + chat code, every API request recorded by the logging proxy.
//   PROXY=http://127.0.0.1:18999 node rig.mjs <out dir> [runs]   (env: MODEL, EFFORT, GAP_MS between the sessions, MODE=pack|auto)
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
const HERE = fileURLToPath(import.meta.url);
if (process.argv[2] === '--stub-mcp') {
  const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  readline.createInterface({ input: process.stdin }).on('line', line => {
    let message; try { message = JSON.parse(line); } catch { return; }
    if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'agent_bus', version: '0' } } });
    else if (message.method === 'tools/list') send({ id: message.id, result: { tools: [] } });
    else if (message.id !== undefined) send({ id: message.id, result: {} });
  });
} else await main();

async function main() {
  const REPO = path.resolve(path.dirname(HERE), '..', '..', '..', '..');
  const { orchRig } = await import(path.join(REPO, 'tests/orchestration-helpers.mjs').replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:'));
  const { openChatSession } = await import(`file:///${path.join(REPO, 'apps/local-server/src/chat.js').replace(/\\/g, '/')}`);
  const { chatLaunchFiles } = await import(`file:///${path.join(REPO, 'apps/local-server/src/chat-launch-files.js').replace(/\\/g, '/')}`);
  const { setAgentMcpServers } = await import(`file:///${path.join(REPO, 'apps/local-server/src/terminal-sessions.js').replace(/\\/g, '/')}`);
  const OUT = path.resolve(process.argv[2]);
  const CONFIG = path.join(os.homedir(), '.ade-test', 'agents', 'claude'), MODEL = process.env.MODEL ?? 'claude-haiku-5-5', EFFORT = process.env.EFFORT ?? 'low', MODE = process.env.MODE ?? 'pack';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  await fs.mkdir(OUT, { recursive: true });
  setAgentMcpServers([{ name: 'agent_bus', command: process.execPath, args: [HERE, '--stub-mcp'], chatOnly: true, autoApprove: true }]);
  const after = [], t = { after: fn => after.push(fn) }, chats = new Map();
  const env = { CLAUDE_CONFIG_DIR: CONFIG, ...(process.env.PROXY && { ANTHROPIC_BASE_URL: process.env.PROXY }) };
  const opener = async (project, id, { cwd }, { onEvent }) => {
    await fs.mkdir(project.directory, { recursive: true });
    const chat = await openChatSession({ directory: project.directory, id, projectId: project.id, cwd, agent: 'claude', env, prepare: chatLaunchFiles(path.join(OUT, 'data')), tagInMessage: () => true, defaults: { model: MODEL, effort: EFFORT }, onEvent });
    await chat.set({ permissionMode: 'bypassPermissions' });
    chats.set(id, chat);
    return chat;
  };
  const r = await orchRig(t, { contextMode: MODE, openReal: opener, gateWaitMs: 5 });
  const sync = () => r.tick(Math.max(0, Date.now() - r.now()));
  r.settings.runnerModel = { ...r.settings.runnerModel, claude: { model: MODEL, effort: EFFORT } };
  await r.notes.set(r.allowed, `# Project notes\n- run ${randomBytes(6).toString('hex')}\n- tiny project, nothing to do\n`);
  await fs.writeFile(path.join(r.allowed, 'package.json'), '{ "name": "tiny", "private": true }\n');
  const out = [];
  for (let i = 1; i <= 2; i++) {
    const startedAt = Date.now(); sync();
    const made = await r.call('runner_start', { project: r.allowed, task: 'Reply with exactly the word ready and nothing else.', new_task: { title: `s${i}`, steps: [] }, topic: 'prefix probe' });
    const id = made.runner; const end = Date.now() + 120_000;
    while (Date.now() < end && !(r.chatAt('p-allowed', id)?.state().status === 'idle' && Date.now() - startedAt > 4000)) await sleep(400);
    await sleep(1500);
    const journal = await r.store.readJournal(r.entry.id, 2000);
    const first = journal.find(line => line.kind === 'first_request' && line.runner === id), start = journal.find(line => line.kind === 'session_start' && line.runner === id);
    out.push({ i, runner: id?.slice(0, 8), startedAt, endedAt: Date.now(), first: first && { input: first.input, read: first.read, write: first.write, hit: first.hit }, where: start?.where, tagIn: start?.tagIn });
    console.log(JSON.stringify(out.at(-1)));
    if (i === 1) await sleep(Number(process.env.GAP_MS ?? 3000));
  }
  await fs.writeFile(path.join(OUT, 'result.json'), JSON.stringify(out, null, 2));
  for (const chat of chats.values()) await chat.close().catch(() => {});
  for (const fn of after.reverse()) await Promise.resolve(fn()).catch(() => {});
  process.exit(0);
}

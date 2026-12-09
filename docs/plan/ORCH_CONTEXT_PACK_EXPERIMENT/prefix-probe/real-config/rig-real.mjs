// Real runner launch of this PC (ADE's runner start, instructions file, settings, a scratch copy of the user's real skills/plugins/user MCP servers, ADE's seven own MCP servers as stubs with their real
// tool lists), N sessions of one topic one after the other, first request of each read from the journal. PROBE_EXTRA adds CLI flags (the arm).
//   ARM=name PROBE_EXTRA="--disable-slash-commands" node rig-real.mjs <out dir> <cfg dir> <ade-mcp.json> [sessions=3]
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = process.env.REPO ?? path.resolve(HERE, '..', '..', '..', '..', '..'), imp = rel => import(pathToFileURL(path.join(REPO, rel)).href);
const { orchRig } = await imp('tests/orchestration-helpers.mjs');
const { openChatSession } = await imp('apps/local-server/src/chat.js');
const { chatLaunchFiles } = await imp('apps/local-server/src/chat-launch-files.js');
const { setAgentMcpServers } = await imp('apps/local-server/src/terminal-sessions.js');
const [OUT, CFG, DUMP, N = '3'] = process.argv.slice(2);
const MODEL = process.env.MODEL ?? 'claude-haiku-5-5', EFFORT = process.env.EFFORT ?? 'low', ARM = process.env.ARM ?? 'base';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
await fs.mkdir(OUT, { recursive: true });
const dump = JSON.parse(await fs.readFile(DUMP, 'utf8'));
setAgentMcpServers(Object.keys(dump).map(name => ({ name, command: process.execPath, args: [path.join(HERE, 'stub-mcp.mjs'), DUMP, name], chatOnly: true, autoApprove: true })));
const after = [], t = { after: fn => after.push(fn) }, chats = new Map();
const claudeBin = process.env.PROBE_CLAUDE || 'C:/Users/hsung/.local/bin/claude.exe';
const env = { CLAUDE_CONFIG_DIR: CFG, CLAUDE_CODE_ARTIFACT: '0', PROBE_CLAUDE: claudeBin, PROBE_EXTRA: process.env.PROBE_EXTRA ?? '', ...(process.env.PROBE_LEADIN && { PROBE_LEADIN: process.env.PROBE_LEADIN }), ...(process.env.PROBE_ENV && JSON.parse(process.env.PROBE_ENV)), ...(process.env.PROXY && { ANTHROPIC_BASE_URL: process.env.PROXY }) };
const opener = async (project, id, { cwd }, { onEvent }) => {
  await fs.mkdir(project.directory, { recursive: true });
  const chat = await openChatSession({ directory: project.directory, id, projectId: project.id, cwd, agent: 'claude', executable: process.execPath, executableArgs: [path.join(HERE, 'claude-wrap.mjs')], env, prepare: chatLaunchFiles(path.join(OUT, 'data')),
    tagInMessage: () => true, defaults: { model: MODEL, effort: EFFORT }, onEvent });
  await chat.set({ permissionMode: 'bypassPermissions' });
  chats.set(id, chat);
  return chat;
};
const r = await orchRig(t, { contextMode: 'pack', openReal: opener, gateWaitMs: 5 });
const sync = () => r.tick(Math.max(0, Date.now() - r.now()));
r.settings.runnerModel = { ...r.settings.runnerModel, claude: { model: MODEL, effort: EFFORT } };
const words = n => Array.from({ length: n }, () => randomBytes(3).toString('hex')).join(' ');
// the project notes (L1) of about the size of the real ones, new for every run so the topic's instructions are cold for the first session of it
await r.notes.set(r.allowed, `# Project notes\n- run ${ARM} ${randomBytes(6).toString('hex')}\n${words(420)}\n`);
await fs.writeFile(path.join(r.allowed, 'package.json'), '{ "name": "tiny", "private": true }\n');
const out = [];
for (let i = 1; i <= Number(N); i++) {
  const startedAt = Date.now(); sync();
  // a task as long as a real one (different for every session, so the message is never read from the cache)
  const task = `${words(700)}\n\nReply with exactly the word ready and nothing else.`;
  const made = await r.call('runner_start', { project: r.allowed, task, new_task: { title: `s${i}`, steps: [] }, topic: 'probe topic' });
  const id = made.runner, end = Date.now() + 150_000;
  while (Date.now() < end && !(r.chatAt('p-allowed', id)?.state().status === 'idle' && Date.now() - startedAt > 4000)) await sleep(400);
  await sleep(1500);
  const journal = await r.store.readJournal(r.entry.id, 2000), first = journal.find(line => line.kind === 'first_request' && line.runner === id);
  const session = r.chatAt('p-allowed', id)?.storedEvents().find(event => event.kind === 'session');
  const row = { arm: ARM, i, input: first?.input, read: first?.read, write: first?.write, hit: first?.hit, tools: session?.tools?.length, slash: session?.slashCommands?.length };
  out.push(row); console.log(JSON.stringify(row));
  if (i === 1 && session) await fs.writeFile(path.join(OUT, 'session.json'), JSON.stringify({ tools: session.tools, slashCommands: session.slashCommands, mcpProblems: session.mcpProblems }));
}
await fs.writeFile(path.join(OUT, 'result.json'), JSON.stringify(out, null, 2));
for (const chat of chats.values()) await chat.close().catch(() => {});
for (const fn of after.reverse()) await Promise.resolve(fn()).catch(() => {});
process.exit(0);

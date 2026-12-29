// Side chats (chat-side.js, side-guard.js): a conversation of its own that begins as a copy of the main one, only reads, and stays out of every other list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listChatSessions, openChatSession, seedChat } from '../apps/local-server/src/chat.js';
import { chatLaunchFiles } from '../apps/local-server/src/chat-launch-files.js';
import { cleanSides, SIDE_LIMIT, SIDE_RULE, sideLead, sideMeta, sideTitle } from '../apps/local-server/src/chat-side.js';
import { codexReads, readsOnly, sideGuardSettings, sideRefusal } from '../apps/local-server/src/side-guard.js';
import { recoverClaudeUsage } from '../apps/local-server/src/claude-chat-usage.js';
import { closedChats } from '../apps/local-server/src/closed-chats.js';
import { cliProjectFolder, listCliSessions } from '../apps/local-server/src/cli-sessions.js';
import { searchChats } from '../apps/local-server/src/chat-search.js';

// `end`: what still uses the folder (a chat's process, the server) goes first: hooks run in the order they were added.
const temp = async (t, end) => { const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ade-side-'))); t.after(async () => { await end?.(); await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }); return dir; };
const closing = chats => () => Promise.all(chats.map(chat => chat.close()));
const until = async (ready, message = 'did not settle') => { for (let i = 0; i < 500; i++) { if (await ready()) return; await new Promise(resolve => setTimeout(resolve, 20)); } assert.fail(message); };

test('a Bash line passes only when every command in it reads', () => {
  for (const line of ['ls -la', 'cat a.txt | head -20', "grep -rn 'function foo(' src", 'git log --oneline -5 && git status', 'git -C sub --no-pager diff HEAD~1 -- a.ts', 'sed -n 10,40p a.ts', "sed -n '1,5p;9p' a.ts", 'find . -name "*.ts" 2>/dev/null | wc -l', 'rg -n "a|b" src; pwd', 'git branch -a', 'sort a | uniq -c', 'ls missing 2>&1 | cat', 'cat a\\ b.txt', 'git stash list']) assert.equal(readsOnly(line), true, line);
  for (const line of ['', 'rm a', 'echo x > a', 'echo x >> a', 'cat a | tee b', 'ls; rm a', 'ls && rm a', 'ls & rm a', 'ls\nrm a', 'ls $(rm a)', 'ls `rm a`', 'cat "$(rm a)"', 'echo "`rm a`"', 'X=1 rm a', 'find . -delete', 'find . -exec rm {} +', 'sort -o a a', 'sort -uo a a', 'uniq a b', 'tree -o out', 'rg --pre ./x a', "sed -i s/a/b/ a", "sed -n 'w out' a", 'sed -n 1p -i a', 'git checkout .', 'git branch new', 'git -c core.pager=x log', 'git diff --output=x', 'git grep -Ovi a', 'git stash', 'git tag v1', 'cat <(rm a)', "ls # it's\nrm x # '", "cat 'open", 'cat "open', 'ls \\\nrm a', 'node -e 1', 'cat a 2> b', 'awk 1 a', 'xargs rm', './ls']) assert.equal(readsOnly(line), false, line);
});

test('a command Codex asks about is judged by the line its shell runs, in that shell\'s words', () => {
  const pwsh = line => `"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command '${line}'`;
  for (const command of ["/bin/zsh -lc 'cat a.txt | head'", "bash -c 'ls'", pwsh('Get-Content a.txt'), pwsh('get-childitem -Name | Select-Object -First 3'), pwsh('Select-String -Path src\\a.ts -Pattern "x"'), pwsh('git status')]) assert.equal(codexReads(command), true, command);
  for (const command of [undefined, '', 'cat a.txt', "/bin/zsh -lc 'rm a'", "/bin/zsh -lc 'ls' extra", "/bin/zsh -lc 'ls'; rm a", "python -c 'ls'", pwsh('Set-Content a hi'), pwsh('Get-Content a | Out-File b'), pwsh('gc a | % { rm $_ }'), pwsh('ls `; rm a'), pwsh('ls ’; rm a ’'),
    // A backslash ends nothing in PowerShell: the quote after it does close the text.
    `pwsh -Command 'gc "C:\\"; rm x; "'`]) assert.equal(codexReads(command), false, String(command));
});

test('the hook refuses whatever is not known to read, and on input it cannot read', async t => {
  for (const [tool, input] of [['Read', {}], ['Grep', {}], ['WebFetch', {}], ['AskUserQuestion', {}], ['Bash', { command: 'ls' }]]) assert.equal(sideRefusal(tool, input), null, tool);
  for (const [tool, input] of [['Edit', {}], ['Write', {}], ['NotebookEdit', {}], ['Bash', { command: 'rm a' }], ['Bash', { command: 'ls', run_in_background: true }], ['Bash', {}], ['PowerShell', { command: 'ls' }], ['Agent', {}], ['Skill', {}], ['mcp__ade_control__ade_restart', {}], ['SomethingNew', {}]]) assert.match(sideRefusal(tool, input), /읽기만/, tool);
  const script = fileURLToPath(new URL('../apps/local-server/src/side-guard.js', import.meta.url));
  const ask = input => { const run = spawnSync(process.execPath, [script], { input, encoding: 'utf8' }); return run.stdout ? JSON.parse(run.stdout).hookSpecificOutput : null; };
  assert.equal(ask(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: 'a' } })), null);
  assert.deepEqual([ask(JSON.stringify({ tool_name: 'Write', tool_input: {} })), ask('not json')].map(answer => answer.permissionDecision), ['deny', 'deny']);
  const [entry] = sideGuardSettings({ node: '/bin/node', script: "/it's/side-guard.js" }).hooks.PreToolUse;
  assert.equal(entry.matcher, '*'); assert.equal(entry.hooks[0].command, `'/bin/node' '/it'"'"'s/side-guard.js'`);

  // The same instructions as the main chat (its cache answers the first question), another settings file.
  const root = await temp(t), prepare = chatLaunchFiles(root), context = { chatId: 'c', projectId: 'p', agent: 'claude', interactiveUi: true, fileLinks: true, busTag: 'tag' };
  const [main, side] = [await prepare(root, context), await prepare(root, { ...context, side: true })];
  assert.equal(side.promptFile, main.promptFile);
  assert.match(await readFile(side.settingsFile, 'utf8'), /side-guard\.js/); assert.doesNotMatch(await readFile(main.settingsFile, 'utf8'), /side-guard\.js/);
});

test('a side chat is named by its question and starts only from a conversation it can copy', () => {
  assert.equal(sideTitle('> quoted\n> more\n\n왜   그래?\n둘째 줄'), '왜 그래? 둘째 줄'); assert.equal(sideTitle('> only a quote'), '');
  assert.ok(sideLead('왜?').startsWith(SIDE_RULE)); assert.equal(sideLead('/compact'), '');
  assert.deepEqual(cleanSides([{ id: 'a' }, { id: '../x' }, null, { id: 'b', title: 'B', extra: 1 }]), [{ id: 'a', title: '' }, { id: 'b', title: 'B' }]);
  assert.equal(cleanSides(Array.from({ length: 60 }, (_, i) => ({ id: `s${i}` }))).length, 40, 'side chats and helpers together');
  assert.deepEqual(cleanSides([{ id: 'c', agent: 'codex' }, { id: 'h', agent: 'codex', helper: { role: 'r', name: '그림', x: 1 }, owed: 5 }, { id: 'n', agent: 'other', helper: { role: 'r' }, owed: 5 }]),
    [{ id: 'c', title: '', agent: 'codex' }, { id: 'h', title: '', agent: 'codex', helper: { role: 'r', name: '그림' }, owed: 5 }, { id: 'n', title: '' }]);
  const from = (extra = {}) => sideMeta({ agent: 'claude', cwd: '/r', meta: { sessionId: 's', ...extra.meta }, state: { model: 'opus', effort: 'high' }, ...extra.top });
  const made = from({ meta: { permissionMode: 'bypassPermissions', resumeAt: 'u', chrome: true } });
  assert.deepEqual({ ...made.side, at: 0 }, { session: 's', at: 0, resumeAt: 'u', reads: true }); assert.equal(made.permissionMode, 'default'); assert.equal(made.model, 'opus'); assert.equal(made.effort, 'high'); assert.equal(made.sessionId, undefined);
  assert.equal(from({ top: { agent: 'codex' } }).sandbox, 'read-only');
  assert.throws(() => from({ top: { agent: 'grok' } }), { code: 'CHAT_UNSUPPORTED' }); assert.throws(() => from({ meta: { role: 'runner' } }), { code: 'CHAT_UNSUPPORTED' }); assert.throws(() => from({ meta: { side: { session: 'x' } } }), { code: 'CHAT_UNSUPPORTED' });
  assert.throws(() => from({ meta: { sessionId: undefined } }), { code: 'INVALID_INPUT' });
});

// A stand-in for `claude -p`: writes down how it was started and what it was told, and asks for the tool named in the message.
const FAKE = `import readline from 'node:readline'; import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2), at = args.indexOf('--resume'), session_id = args.includes('--fork-session') ? 'aaaaaaaa-0000-4000-8000-00000000fork'.replace('fork', '0f0f') : at < 0 ? 'aaaaaaaa-0000-4000-8000-000000000001' : args[at + 1];
const log = value => appendFileSync(process.env.SIDE_LOG, JSON.stringify(value) + '\\n'), send = value => process.stdout.write(JSON.stringify({ session_id, ...value }) + '\\n');
log({ args }); send({ type: 'system', subtype: 'init', model: 'fake', permissionMode: 'default', slash_commands: [], tools: [] });
const done = text => { send({ type: 'assistant', message: { id: 'm' + Math.random(), content: [{ type: 'text', text }] } }); send({ type: 'result', is_error: false, result: text, total_cost_usd: 0.01, duration_ms: 1, num_turns: 1 }); };
readline.createInterface({ input: process.stdin }).on('line', line => { const message = JSON.parse(line);
  if (message.type === 'control_request') return send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } });
  if (message.type === 'control_response') return done(message.response.response.behavior + '|' + (message.response.response.message ?? ''));
  if (message.type !== 'user') return; const text = message.message.content.at(-1).text; log({ text });
  const tool = /^tool (\\w+)$/.exec(text)?.[1]; if (tool) return send({ type: 'control_request', request_id: 'r' + Math.random(), request: { subtype: 'can_use_tool', tool_name: tool, input: { file_path: '/elsewhere/a' }, tool_use_id: 't' } });
  done('ok'); });`;
async function claude(t) {
  const opened = [], directory = await temp(t, closing(opened)), script = path.join(directory, 'fake.mjs'), log = path.join(directory, 'log.jsonl'); await writeFile(script, FAKE); await writeFile(log, '');
  const open = async (id, extra = {}) => { const chat = await openChatSession({ directory, id, projectId: 'p', cwd: directory, executable: process.execPath, executableArgs: [script], env: { SIDE_LOG: log, CLAUDE_CONFIG_DIR: path.join(directory, 'claude') }, ...extra }); opened.push(chat); return chat; };
  const said = async () => (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const idle = chat => until(() => chat.state().status === 'idle' && !chat.working()), last = chat => chat.replay(0).events.findLast(event => event.kind === 'message').blocks[0].text;
  return { directory, open, said, idle, last };
}

test('Claude: it forks the main session once, reads the rules once, and goes on in its own session', { timeout: 60_000 }, async t => {
  const { directory, open, said, idle, last } = await claude(t), main = await open('main', { defaults: { permissionMode: 'bypassPermissions', allowBypass: true } });
  assert.throws(() => main.sideSeed(), { code: 'INVALID_INPUT' });
  await main.send('본 질문'); await idle(main);
  await seedChat({ directory, id: 'side', events: [], meta: main.sideSeed() }); await main.setSides(list => [...list, { id: 'side' }]);
  let side = await open('side');
  assert.equal(side.role(), 'side'); assert.equal(side.state().side, true); assert.equal(main.role(), '');
  await main.nameSide('side', '> 인용\n\n왜?'); await main.nameSide('side', '다른 질문'); assert.deepEqual(main.state().sides, [{ id: 'side', title: '왜?' }]);
  // What was opened before the main chat went on still begins with the main chat as it is at the first question.
  side.startSideAt({ ...main.sideSeed().side, resumeAt: 'bbbbbbbb-0000-4000-8000-000000000001' });
  await side.send('왜?'); await idle(side); await side.send('그러면?'); await idle(side);
  const [, , started, first, second] = await said();
  assert.deepEqual(started.args.slice(started.args.indexOf('--resume'), started.args.indexOf('--fork-session') + 1), ['--resume', 'aaaaaaaa-0000-4000-8000-000000000001', '--resume-session-at', 'bbbbbbbb-0000-4000-8000-000000000001', '--fork-session']);
  assert.equal(first.text, `${SIDE_RULE}\n\n질문:\n왜?`); assert.equal(second.text, '그러면?');
  assert.deepEqual(side.replay(0).events.filter(event => event.kind === 'user').map(event => event.text), ['왜?', '그러면?'], 'the thread shows only what was typed');

  // A request that reaches the host: refused when it would change something, given without a card when the main chat runs without asking.
  await side.send('tool Write'); await idle(side); assert.match(last(side), /^deny\|.*읽기만/);
  await side.send('tool Read'); await idle(side); assert.equal(last(side), 'allow|');
  for (const change of [{ permissionMode: 'bypassPermissions' }, { worktree: true }]) await assert.rejects(side.set(change), { code: 'CHAT_UNSUPPORTED' });
  await assert.rejects(side.reset(), { code: 'CHAT_UNSUPPORTED' }); await assert.rejects(side.enterWorktree(), { code: 'CHAT_UNSUPPORTED' });

  await side.close(); side = await open('side'); await side.send('다시'); await idle(side);
  const again = (await said()).filter(entry => entry.args).at(-1).args; assert.ok(!again.includes('--fork-session')); assert.equal(again[again.indexOf('--resume') + 1], 'aaaaaaaa-0000-4000-8000-000000000f0f'); assert.equal((await said()).at(-1).text, '다시');

  // No list of conversations shows it, and /clear leaves it with the chat, not with the copy the history keeps.
  await main.reset(); assert.deepEqual(main.sides(), [{ id: 'side', title: '왜?' }]);
  const listed = await listChatSessions({ directory, agent: 'claude' }); assert.equal(listed.length, 1); assert.ok(!listed.some(chat => chat.id === 'side'));
  assert.equal(JSON.parse(await readFile(path.join(directory, 'chat', listed[0].id, 'meta.json'), 'utf8')).sides, undefined);
  assert.deepEqual((await closedChats({ directory, open: () => false })).map(chat => chat.id), [listed[0].id]);
  const folder = cliProjectFolder(path.join(directory, 'claude'), directory); await mkdir(folder, { recursive: true });
  for (const id of ['aaaaaaaa-0000-4000-8000-000000000f0f', 'aaaaaaaa-0000-4000-8000-000000000001']) await writeFile(path.join(folder, `${id}.jsonl`), [{ type: 'custom-title', customTitle: id }, { type: 'user', uuid: id, message: { role: 'user', content: '찾을 말' } }].map(line => JSON.stringify(line)).join('\n') + '\n');
  assert.deepEqual((await listCliSessions({ directory, cwd: directory, configDirs: [path.join(directory, 'claude')] })).map(item => item.sessionId), ['aaaaaaaa-0000-4000-8000-000000000001']);
  await writeFile(path.join(folder, 'eeeeeeee-0000-4000-8000-000000000001.jsonl'), JSON.stringify({ type: 'user', uuid: 'eeeeeeee-0000-4000-8000-000000000001', message: { role: 'user', content: '찾을 말' } }) + '\n');
  assert.deepEqual((await searchChats({ directory, agent: 'claude', query: '찾을 말', cwd: directory, configDirs: [path.join(directory, 'claude')] })).results.map(item => item.sessionId), ['eeeeeeee-0000-4000-8000-000000000001'], 'a plain CLI conversation is found, the copy in a side chat\'s session is not');
});

test('Claude: a main chat that asks before it reads elsewhere has a side chat that asks too', { timeout: 30_000 }, async t => {
  const { directory, open, idle, last } = await claude(t), main = await open('main'); await main.send('질문'); await idle(main);
  await seedChat({ directory, id: 'side', events: [], meta: main.sideSeed() }); const side = await open('side');
  await side.send('첫 질문'); await idle(side); await side.send('tool Read'); await until(() => side.state().status === 'attention');
  await side.approve(side.replay(0).approvals[0].requestId, { allow: true }); await idle(side); assert.equal(last(side), 'allow|');
});

test('Codex: it forks the whole thread, stays in the read-only sandbox, and refuses what it is asked for', { timeout: 30_000 }, async t => {
  const opened = [], directory = await temp(t, closing(opened)), fixture = fileURLToPath(new URL('./fixtures/fake-chat-rpc.mjs', import.meta.url));
  const open = async (id, env = {}) => { const chat = await openChatSession({ directory, id, cwd: directory, agent: 'codex', executable: process.execPath, executableArgs: [fixture, 'codex'], env: { CODEX_HOME: directory, ...env } }); opened.push(chat); return chat; };
  const idle = chat => until(() => chat.state().status === 'idle' && !chat.working()), main = await open('main'); await main.send('hello'); await idle(main);
  await seedChat({ directory, id: 'side', events: [], meta: main.sideSeed() });
  const side = await open('side', { EXPECT_WHOLE_FORK: '1', EXPECT_REJECT: '1', FAKE_CODEX_CHOICES: '["accept","cancel"]' });
  await side.send('왜?'); await idle(side); assert.notEqual(side.state().sessionId, main.state().sessionId); assert.equal(side.state().sandbox, 'read-only');
  await side.send('approval'); await idle(side); assert.equal(side.state().error, null); assert.equal(side.replay(0).approvals.length, 0);
});

test('what the main chat spent before the copy is not counted for the side chat', async t => {
  const dir = await temp(t), cwd = path.join(dir, 'work'), sessionId = 'cccccccc-0000-4000-8000-000000000001', folder = path.join(dir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); await mkdir(folder, { recursive: true });
  const line = (id, timestamp) => JSON.stringify({ type: 'assistant', timestamp, message: { id, model: 'x', usage: { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
  await writeFile(path.join(folder, `${sessionId}.jsonl`), [line('old', '2026-01-01T00:00:00Z'), line('new', '2026-01-01T00:10:00Z')].join('\n'));
  const events = [{ kind: 'session', sessionId, seq: 1 }], read = async since => [...(await recoverClaudeUsage(events, { configDir: dir, cwd, sessionId, since })).requests.keys()];
  assert.deepEqual(await read(undefined), ['old', 'new']); assert.deepEqual(await read(Date.parse('2026-01-01T00:05:00Z')), ['new']);
});

test('over the API: opened beside its chat, counted by it, ended and forgotten with it', { timeout: 60_000 }, async t => {
  let child; const stop = async () => { if (child?.exitCode !== null) return; const gone = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM'); await gone; };
  const data = await temp(t, stop), repo = await temp(t);
  child = spawn(process.execPath, ['apps/local-server/src/index.js'], { env: { ...process.env, ADE_PORT: '0', ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const [, origin, token] = /(http:\/\/127\.0\.0\.1:\d+)\/#token=(\w+)/.exec(await new Promise(resolve => child.stdout.once('data', chunk => resolve(String(chunk)))));
  const headers = { 'Content-Type': 'application/json', Origin: origin }; headers.Cookie = (await fetch(`${origin}/api/auth`, { method: 'POST', headers, body: JSON.stringify({ token }) })).headers.get('set-cookie').split(';')[0];
  const api = async (action, body, expected = 200) => { const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers, body: JSON.stringify(body) }), value = await response.json(); assert.equal(response.status, expected, `${action} ${JSON.stringify(value)}`); return value; };
  const project = await api('project/open', { path: repo }), call = (action, body, expected) => api(action, { projectId: project.id, ...body }, expected), chats = path.join(data, project.id, 'chat');
  const stored = async id => { await mkdir(path.join(chats, id), { recursive: true }); await writeFile(path.join(chats, id, 'meta.json'), JSON.stringify({ agent: 'claude', sessionId: 'dddddddd-0000-4000-8000-000000000001', cwd: repo })); await writeFile(path.join(chats, id, 'events.jsonl'), ''); };
  await stored('main'); await call('chat/open', { id: 'main', agent: 'claude' });
  for (let i = 0; i < SIDE_LIMIT; i++) await call('chat/side', { id: 'main', newId: `side-${i}` });
  assert.equal((await call('chat/side', { id: 'main', newId: 'one-more' }, 409)).error.code, 'CHAT_LIMIT');
  assert.equal((await call('chat/side', { id: 'nobody', newId: 'x' }, 404)).error.code, 'NOT_FOUND');
  assert.equal((await call('chat/open', { id: 'side-0', agent: 'claude' })).state.side, true);
  // Side chats do not take the project's places for chats, and one opens with all of those taken.
  for (let i = 0; i < 15; i++) await call('chat/open', { id: `chat-${i}`, agent: 'claude' });
  assert.equal((await call('chat/open', { id: 'chat-15', agent: 'claude' }, 400)).error.code, 'CHAT_LIMIT'); await call('chat/open', { id: 'side-1', agent: 'claude' });

  await call('chat/side-close', { id: 'main', sideId: 'side-0' }); assert.deepEqual(await readdir(path.join(chats, 'side-0')), ['meta.json'], 'what was said is gone; the note that its session is a side chat\'s stays');
  assert.equal((await call('chat/side-close', { id: 'main', sideId: 'chat-1' }, 404)).error.code, 'NOT_FOUND');
  await call('chat/close', { id: 'main' }); const again = await call('chat/open', { id: 'main', agent: 'claude' }); assert.equal(again.state.sides.length, SIDE_LIMIT - 1, 'they come back with their chat');
  assert.deepEqual((await readdir(path.join(chats, 'side-1'))).sort().includes('events.jsonl'), true);
  await call('chat/close', { id: 'main', forget: true }); assert.deepEqual(await readdir(path.join(chats, 'side-1')), ['meta.json']);
});

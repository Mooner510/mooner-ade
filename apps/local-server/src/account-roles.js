// Roles for accounts ("역할", 설정 › AI 툴 › 여러 계정, none by default): the user says which account does which kind of work ("이미지·리소스는 GPT"), and a chat hands
// such work over by itself. The chat goes on as it is; only that piece runs on the other account, whichever tool it belongs to, and what comes of it returns here.
//   settings.accountRoles   [{ id, name, work, agent, account, model?, effort?, off? }]: `work` tells the AI, in the user's words, what belongs to the role
//   meta.helper  (the helper's chat)  { main, role, name }: a stored chat of its own (chat.js) that does the work; it belongs to the chat `main` like a side chat does
//   meta.sides   (the main chat)      [{ id, title, agent, helper: { role, name }, owed? }] next to its side chats; `owed`: since when an answer is due to this chat
// The chat's agent reaches it through this MCP server: role_work gives the work and waits for a few minutes. What takes longer, or is still running when the app
// starts again, comes in as a message of ADE's. The helper has the chat's folder and its permission mode; what it asks is asked in its own tab beside the chat.
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { listenMcpHttp } from '../../desktop/builtin-plugins/mcp-shared.mjs';
import { ROTATION_AGENTS } from './account-rotation.js';
import { toolName } from './chat-cross.js';
import { sideTitle } from './chat-side.js';
import { digestEvents } from './orchestrator.js';

export const ROLES_SERVER = 'ade_roles';
export const isRoleTool = name => /^(?:mcp__)?ade_roles__role_(?:work|wait)$/.test(name);
// The end of an answer (`outcome`), which the page reads without opening it: the files that came with it and whose it is.
export const roleTail = content => { const files = content.lastIndexOf('\n받은 파일:\n'), at = files < 0 ? content.lastIndexOf('\n[역할: ') : files; return at < 0 ? '' : content.slice(at); };
export const MAX_ROLES = 12, HELPER_LIMIT = 12;
const MAX_RUNNING = 4, MAX_TASK = 60_000, MAX_REPORT = 60_000, MAX_FILES = 40;
// Codex calls tools from a script whose turn comes back after 30 seconds, again and again while it waits; its first line can ask for longer.
const EXEC_HINT = '- When you call these tools from an exec script, make this its first line, so that one call waits for the whole answer: // @exec: {"yield_time_ms": 250000}';
// Shorter than the five minutes some prompt caches live: the chat that waits comes back to a warm one.
const WAIT_MS = 4 * 60_000, SETTLE_MS = 400, RETRY_MS = 30_000;
// A helper that has answered but left something running in the background is given this long to be told of its end; then what it said is the result.
const LINGER_MS = 2 * 60_000;
// What Codex allows a tool call before it gives up on it (its own default is one minute).
const TOOL_TIMEOUT_SEC = 330;
// Claude Code cuts what a server says about itself at 2,048 characters.
const MAX_INSTRUCTIONS = 1950;
const ID = /^[\w-]{1,64}$/, MODEL = /^[\w.\[\]-]{1,100}$/, EFFORT = /^[a-z]{1,16}$/;
const line = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);

export function validAccountRoles(value) {
  return Array.isArray(value) && value.length <= MAX_ROLES && value.every((item, at) => item && typeof item === 'object' && !Array.isArray(item)
    && Object.keys(item).every(key => ['id', 'name', 'work', 'agent', 'account', 'model', 'effort', 'off'].includes(key))
    && ID.test(item.id ?? '') && value.findIndex(other => other.id === item.id) === at && line(item.name, 40) && line(item.work, 300)
    && ROTATION_AGENTS.includes(item.agent) && typeof item.account === 'string' && ID.test(item.account)
    && (item.model === undefined || (typeof item.model === 'string' && MODEL.test(item.model))) && (item.effort === undefined || (typeof item.effort === 'string' && EFFORT.test(item.effort)))
    && (item.off === undefined || typeof item.off === 'boolean'));
}
export const accountRoles = value => value !== undefined && validAccountRoles(value) ? value : [];

// ── the helper's chat ──
const text = value => typeof value === 'string' && value !== '';
export const cleanHelper = helper => helper && text(helper.main) && text(helper.role) ? { main: helper.main, role: helper.role, name: text(helper.name) ? helper.name : helper.role } : undefined;
export const HELPER_RULE = name => [
  `[역할 작업] 다른 AI 대화가 '${name}' 역할의 일을 맡기려고 연 대화입니다. 당신의 마지막 답만 그 대화로 돌아가고, 사용자는 이 대화를 보통 보지 않습니다.`,
  '- 맡은 일만 끝까지 하세요. 같은 폴더에서 그 대화도 일하고 있을 수 있으니, 맡은 일과 관계없는 파일은 고치지 마세요.',
  '- 정해지지 않은 것은 알맞게 정하고, 무엇을 그렇게 정했는지 답에 적으세요. 되묻는 것은 그것 없이는 할 수 없을 때만 하세요.',
  '- 마지막 답에는 한 일과 결과, 만들거나 고친 파일의 절대 경로, 하지 못한 것을 적으세요.'
].join('\n');
/** The meta a helper's chat starts from (chat.js seedChat). `meta` and `state` are the main chat's. */
export function helperMeta({ id, agent, cwd, meta, state }, { role, auth }) {
  const same = role.agent === agent;
  return {
    agent: role.agent, cwd, worktreePath: meta.worktreePath, addDirs: meta.addDirs, account: role.account, auth, model: role.model || undefined, effort: role.effort || undefined,
    permissionMode: state.permissionMode ?? meta.permissionMode, ...(same && agent === 'codex' && { sandbox: meta.sandbox ?? undefined, network: meta.network || undefined }),
    ...(role.id === ARTIFACT_ROLE && { artifact: true }),
    rotation: false, idleCompact: false, helper: cleanHelper({ main: id, role: role.id, name: role.name })
  };
}

// ── what the agent is told ──
// Codex has no Artifact tool, and the definitions of the one ADE can lend a Claude chat (artifact-account.js) are too long to give every Codex chat: there, making an
// artifact is a role of the account they are kept on.
const ARTIFACT_ROLE = 'artifact';
const place = role => `${toolName(role.agent)} '${role.label}'${role.model ? `, ${role.model}` : ''}`;
const clip = (value, max) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
// `max`: the length of a line. With many roles the account goes first, then the end of what the work is: the tool's own list has all of it.
const listing = (roles, max = Infinity) => roles.map(role => {
  const head = [`- ${role.name} (${clip(place(role), 60)}): `, `- ${role.name}: `].find(value => max - value.length >= Math.min(30, role.work.length));
  return head ? head + clip(role.work, max - head.length) : `- ${role.name}`;
}).join('\n');
export function rolesPrompt(roles) {
  const rules = list => `The user has set who does which kind of work. When a request, or a part of one, is work of a role below, hand that part over with role_work on your own, without asking first; do everything else yourself.
Roles:
${list}
- The helper sees nothing of this conversation. Put all it needs in \`task\`: the goal, the user's wishes in their words, paths, sizes, formats, where to save, what to report.
- It works in this chat's folder with this chat's permissions. Leave the files it works on alone until it is done.
- Look at what comes back before you use it. Tell the user the outcome and who did it, not the whole report. Pictures and videos under 받은 파일 already show in this chat: do not show them again. To have it changed, call role_work again with \`helper\`.
- Several pieces at once: \`background\` true. Each result comes in as a message.
- When a role cannot take the work (its limit, a sign-in), say so and do it yourself if you can.
- In plan mode, name the role in your plan instead of calling it.`;
  return rules(listing(roles, Math.floor((MAX_INSTRUCTIONS - rules('').length) / roles.length) - 1));
}
const toolsFor = roles => [
  { name: 'role_work', description: 'Hands a piece of work to the account the user chose for that kind of work, and waits up to 4 minutes for the result. If it takes longer, the answer says so and the result comes in later as a message.',
    inputSchema: { type: 'object', properties: {
      role: { type: 'string', enum: roles.map(role => role.name), description: `Whose work it is:\n${listing(roles)}` },
      task: { type: 'string', description: "The whole brief, in the user's language. The helper sees nothing of this conversation." },
      helper: { type: 'string', description: 'The id of an earlier helper of this role, to have its result changed or carried on. It remembers what it did.' },
      background: { type: 'boolean', description: 'true: do not wait. The result comes in as a message.' }
    }, required: ['role', 'task'], additionalProperties: false }, _meta: { 'anthropic/alwaysLoad': true } },
  { name: 'role_wait', description: 'Waits up to 4 more minutes for work that was handed over with role_work.',
    inputSchema: { type: 'object', properties: { helper: { type: 'string', description: 'The id from role_work. Without it: whichever is done first.' } }, additionalProperties: false } }
];
const said = (value, isError = false) => ({ ...(isError && { isError: true }), content: [{ type: 'text', text: value }] });
const when = at => { const date = new Date(at), today = new Date(), clock = date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }); return date.toDateString() === today.toDateString() ? clock : `${date.getMonth() + 1}월 ${date.getDate()}일 ${clock}`; };

// `roles()`: the setting. `artifactAccount()`: the account artifacts are kept on, or ''. `find(agent, id)`: an account as agent-accounts.js knows it.
// `room(agent, id, model)`: null, or what keeps the account from being used (account-rotation.js). `authOf(agent, id)`: how it signs in.
// `host`: main(projectId, id) / open(projectId, id): an open chat; seed(projectId, main, id, meta), reopen(projectId, main, side): opens a helper; close(projectId, id): ends and forgets one;
//         owns(self): whether a call comes from the chat it names; settled(id): resolves when the chat is not on its way to another tool.
export function createAccountRoles({ roles, artifactAccount = () => '', find, room, authOf = () => 'login', host, waitMs = WAIT_MS, settleMs = SETTLE_MS, retryMs = RETRY_MS, lingerMs = LINGER_MS }) {
  let link = null, server = null;
  const waits = new Map();  // helper id -> Set of the calls that wait for it
  const checks = new Map(); // helper id -> timer
  const starting = new Map(); // main chat id -> helpers on their way

  // The roles a chat can hand work to now. One that names the very account and model the chat runs on is its own work.
  function usable({ agent, account, model }) {
    const list = roles().filter(role => !role.off).map(role => ({ ...role, found: find(role.agent, role.account) }));
    const kept = agent === 'codex' && artifactAccount() ? find('claude', artifactAccount()) : null;
    if (kept?.kind === 'claude-login') list.push({ id: ARTIFACT_ROLE, name: '아티팩트', work: 'claude.ai 아티팩트(웹 페이지)를 만들거나 고치는 일. 링크가 결과로 돌아온다.', agent: 'claude', account: kept.id, found: kept });
    const seen = new Set();
    return list.filter(role => role.found && !(role.agent === agent && role.found.id === (find(agent, account)?.id ?? account) && (!role.model || role.model === model)) && !seen.has(role.name) && seen.add(role.name))
      .map(({ found, ...role }) => ({ ...role, label: found.label ?? '', signedOut: found.signedOut === true }));
  }
  const rolesOf = chat => { const state = chat.state(); return usable({ agent: chat.agent, account: chat.accountId?.() ?? state.account?.id, model: state.model }); };
  const helpersOf = main => main.sides().filter(side => side.helper);
  const patch = (main, id, change) => main.setSides(list => list.map(side => side.id === id ? { ...side, ...change } : side));

  // ── the end of a piece of work ──
  // Pictures land in the helper's own media folder, which only its chat may show: the chat that asked gets its own copy.
  async function bringMedia(main, helper, since) {
    const files = [], pairs = [];
    for (const name of await fs.readdir(helper.mediaDir).catch(() => [])) {
      const from = path.join(helper.mediaDir, name), info = await fs.stat(from).catch(() => null);
      if (!info?.isFile() || info.mtimeMs < since - 2000 || files.length >= MAX_FILES) continue;
      const { name: base, ext } = path.parse(name);
      let to = path.join(main.mediaDir, name);
      try {
        await fs.mkdir(main.mediaDir, { recursive: true, mode: 0o700 });
        for (let copy = 2; copy < 100; copy++) {
          const there = await fs.stat(to).catch(() => null);
          if (!there || (there.size === info.size && (await fs.readFile(to)).equals(await fs.readFile(from)))) break;
          to = path.join(main.mediaDir, `${base}-${copy}${ext}`);
        }
        await fs.copyFile(from, to);
        files.push(to); pairs.push([from, to]);
      } catch { /* the path in the answer still names the original */ }
    }
    const rename = value => pairs.reduce((all, [from, to]) => all.replaceAll(from, to).replaceAll(from.replaceAll('\\', '/'), to.replaceAll('\\', '/')), value);
    return { files, rename };
  }
  const signature = side => `[역할: ${side.helper.name} · 도우미 ID: ${side.id}]`;
  async function outcome(main, helper, side) {
    const digest = digestEvents(helper.storedEvents()), state = helper.state(), answer = digest.lastAnswer && digest.lastAnswer.at >= side.owed ? digest.lastAnswer.text.trim() : '';
    const ended = digest.lastResult && digest.lastResult.at >= side.owed ? digest.lastResult.status : null, limit = digest.limitStop || state.limitWait;
    const { files, rename } = await bringMedia(main, helper, side.owed).catch(() => ({ files: [], rename: value => value }));
    const failed = ended === 'success' ? '' : limit ? `맡은 계정이 사용 한도에 닿아 끝내지 못했습니다.${state.limitWait?.resetsAt ? ` ${when(state.limitWait.resetsAt)}에 초기화됩니다.` : ''}`
      : digest.loginRequired && state.account?.kind === 'token' ? '맡은 계정의 토큰이 만료되었거나 취소되어 끝내지 못했습니다. 설정 › AI 툴에서 새 토큰으로 바꿔야 합니다.'
      : digest.loginRequired ? '맡은 계정의 로그인이 풀려 끝내지 못했습니다. 설정 › AI 툴에서 다시 로그인해야 합니다.'
      : ended === 'interrupted' ? '사용자가 이 작업을 멈췄습니다.' : `끝내지 못했습니다.${digest.error?.message ? ` ${digest.error.message}` : ''}`;
    const touched = [...digest.touched].slice(0, MAX_FILES);
    const body = [failed, answer && (failed ? `멈추기 전까지의 답:\n${rename(answer)}` : rename(answer)) || (!failed && '답 없이 끝났습니다.')].filter(Boolean).join('\n\n');
    const left = state.liveTasks?.length ?? 0;
    // Neither an end nor an error: the app or the PC went down in the middle of it.
    return { ok: !failed, cut: Boolean(failed) && !ended && !limit && !digest.error, text: [body.length > MAX_REPORT ? `${body.slice(0, MAX_REPORT)}\n…(뒤가 잘렸습니다. 전체는 이 도우미의 탭에 있습니다.)` : body,
      files.length && `받은 파일:\n${files.join('\n')}`, touched.length && `바뀐 파일(폴더 기준):\n${touched.join('\n')}`, left > 0 && `도우미가 켜 둔 백그라운드 작업 ${left}개는 계속 돕니다.`, signature(side)].filter(Boolean).join('\n\n') };
  }
  const calm = id => { clearTimeout(checks.get(id)?.timer); checks.delete(id); };
  function check(projectId, id, after = settleMs, linger = false) {
    if (linger && checks.get(id)?.linger) return; // counted from when it fell quiet
    calm(id);
    const timer = setTimeout(() => { checks.delete(id); void settle(projectId, id).catch(() => {}); }, after); timer.unref?.();
    checks.set(id, { timer, linger });
  }
  const settling = new Set();
  async function settle(projectId, id) {
    const helper = host.open(projectId, id), mainId = helper?.helper()?.main;
    if (!mainId || settling.has(id)) return;
    settling.add(id);
    try {
      await host.settled?.(mainId);
      const main = host.main(projectId, mainId), side = main?.sides().find(item => item.id === id);
      if (!side?.owed || helper.state().status !== 'idle') return;
      const result = await outcome(main, helper, side), waiting = [...waits.get(id) ?? []];
      if (helper.state().status !== 'idle') return; // it was told something else meanwhile
      if (waiting.length) { await patch(main, id, { owed: undefined }); for (const done of waiting) done(result); return; }
      // A chat does not begin to work by itself because the app came back up: the user is told, the agent is not.
      if (result.cut) { await patch(main, id, { owed: undefined }); main.note(`'${side.helper.name}'에 맡긴 일 '${side.title}'이(가) 끝나기 전에 멈췄습니다. 이어서 하려면 채팅에서 말하세요.`, 'account_role'); return; }
      // Nobody waits any more: it comes in as a message, into the running turn when there is one.
      const note = `맡긴 일의 결과가 왔습니다.\n\n${result.text}`;
      try { await main.send(note, [], { steer: true, by: 'ade' }); } catch { return check(projectId, id, retryMs); } // the chat cannot take it now (its limit, a change under way)
      await patch(host.main(projectId, main.id) ?? main, id, { owed: undefined });
    } finally { settling.delete(id); }
  }
  // Resolves with the result, or null when it takes longer than `ms`. `gone`: the call was given up.
  const waitFor = (ids, ms, gone) => new Promise(resolve => {
    let timer = null;
    const done = result => { clearTimeout(timer); for (const id of ids) { waits.get(id)?.delete(done); if (!waits.get(id)?.size) waits.delete(id); } resolve(result); };
    for (const id of ids) (waits.get(id) ?? waits.set(id, new Set()).get(id)).add(done);
    timer = setTimeout(done, ms, null); timer.unref?.();
    gone?.(() => done(null));
  });
  // The work is no longer wanted: nothing of it is reported, and whoever waits is told why.
  async function drop(projectId, main, sides, why) {
    for (const side of sides) { await patch(main, side.id, { owed: undefined }); calm(side.id); for (const done of [...waits.get(side.id) ?? []]) done({ ok: false, text: `${why}\n\n${signature(side)}` }); }
    await Promise.all(sides.map(side => host.open(projectId, side.id)?.interrupt().catch(() => {})));
  }
  function stillAt(projectId, side) {
    const asks = host.open(projectId, side.id)?.state().status === 'attention';
    return `${asks ? '도우미가 사용자의 승인이나 답을 기다리고 있습니다. 이 채팅 옆의 도우미 탭에서 사용자가 답해야 이어집니다.' : '아직 일하는 중입니다.'} 다른 일을 이어서 하거나 role_wait로 더 기다리세요. 끝나면 결과가 이 대화에 메시지로 들어옵니다.\n\n${signature(side)}`;
  }

  // ── the tools ──
  async function work(projectId, main, args, gone) {
    const list = rolesOf(main), named = String(args.role ?? '').trim(), role = list.find(item => item.name === named) ?? list.find(item => item.name.toLowerCase() === named.toLowerCase());
    if (!role) return said(`그런 역할이 없습니다: ${named.slice(0, 80)}. 있는 역할: ${list.map(item => item.name).join(', ') || '없음'}`, true);
    const task = typeof args.task === 'string' ? args.task.trim() : '';
    if (!task) return said('task에 맡길 일을 적으세요.', true);
    if (task.length > MAX_TASK) return said(`task가 너무 깁니다(${MAX_TASK}자까지). 긴 자료는 파일로 두고 경로를 적으세요.`, true);
    if (main.state().permissionMode === 'plan') return said('계획 모드에서는 일을 맡길 수 없습니다. 계획에 어느 역할에 맡길지 적으세요.', true);
    if (role.signedOut) return said(`'${role.name}' 역할의 계정(${place(role)})이 로그아웃되어 있습니다. 설정 › AI 툴에서 다시 로그인해야 합니다. 직접 할 수 있으면 직접 하고, 사용자에게 알리세요.`, true);
    const full = await room(role.agent, role.account, role.model ?? null).catch(() => null);
    if (full?.kind === 'token') return said(`'${role.name}' 역할의 계정(${place(role)})의 토큰이 만료되었거나 취소되었습니다. 설정 › AI 툴에서 새 토큰으로 바꿔야 합니다. 직접 할 수 있으면 직접 하고, 사용자에게 알리세요.`, true);
    if (full) return said(`'${role.name}' 역할의 계정(${place(role)})이 ${full.label}에 닿았습니다.${full.resetsAt ? ` ${when(full.resetsAt)}에 초기화됩니다.` : ''} 직접 할 수 있으면 직접 하고, 사용자에게 알리세요.`, true);
    let side = null, helper = null;
    const wanted = typeof args.helper === 'string' ? args.helper.trim() : '';
    if (wanted) {
      side = helpersOf(main).find(item => item.id === wanted);
      if (!side) return said('그 ID의 도우미가 없습니다. helper 없이 새로 맡기세요. 이전에 한 일은 task에 적어야 합니다.', true);
      if (side.helper.role !== role.id) return said(`그 도우미의 역할은 '${side.helper.name}'입니다.`, true);
      if (side.owed) return said(stillAt(projectId, side), true);
      helper = host.open(projectId, side.id) ?? await host.reopen(projectId, main, side);
      if (helper.state().status !== 'idle') return said('그 도우미는 지금 사용자와 이야기하는 중입니다. 잠시 뒤에 맡기거나 helper 없이 새로 맡기세요.', true);
    } else {
      const running = helpersOf(main).filter(item => item.owed).length + (starting.get(main.id) ?? 0);
      if (running >= MAX_RUNNING) return said(`이미 ${running}개가 일하는 중입니다. 하나가 끝난 뒤 맡기세요.`, true);
      starting.set(main.id, (starting.get(main.id) ?? 0) + 1);
      try {
        const old = helpersOf(main);
        for (const item of old.filter(item => !item.owed).slice(0, Math.max(0, old.length - HELPER_LIMIT + 1))) { await main.setSides(all => all.filter(other => other.id !== item.id)); calm(item.id); await host.close(projectId, item.id); }
        const id = randomUUID();
        helper = await host.seed(projectId, main, id, main.helperSeed({ role, auth: authOf(role.agent, role.account) }));
        side = { id, title: sideTitle(task), agent: role.agent, helper: { role: role.id, name: role.name } };
        await main.setSides(all => [...all, side]);
      } finally { const left = starting.get(main.id) - 1; if (left) starting.set(main.id, left); else starting.delete(main.id); }
    }
    const first = !wanted;
    side = { ...side, owed: Date.now() };
    await patch(main, side.id, { owed: side.owed });
    // Listened for before it starts: a very short piece of work can be done before the send returns.
    const waited = args.background === true ? null : waitFor([side.id], waitMs, gone);
    try { await helper.send(first ? `${HELPER_RULE(role.name)}\n\n맡은 일:\n${task}` : task, [], { by: 'ade', artifact: role.id === ARTIFACT_ROLE }); }
    catch (error) {
      await patch(main, side.id, { owed: undefined });
      for (const done of [...waits.get(side.id) ?? []]) done(null);
      if (first) { await main.setSides(all => all.filter(item => item.id !== side.id)); await host.close(projectId, side.id); }
      return said(`'${role.name}' 역할(${place(role)})을 시작하지 못했습니다. ${error.message ?? ''} 직접 할 수 있으면 직접 하고, 사용자에게 알리세요.`.replace(/\s+/g, ' '), true);
    }
    if (!waited) return said(`맡겼습니다(${place(role)}). 끝나면 결과가 이 대화에 메시지로 들어옵니다.\n\n${signature(side)}`);
    const result = await waited;
    return result ? said(result.text, !result.ok) : said(stillAt(projectId, side));
  }
  async function wait(projectId, main, args, gone) {
    const wanted = typeof args.helper === 'string' ? args.helper.trim() : '', owed = helpersOf(main).filter(item => item.owed && (!wanted || item.id === wanted));
    if (!owed.length) return said(wanted ? '그 도우미가 하는 일이 없습니다. 결과는 이미 돌아왔습니다.' : '지금 맡긴 일이 없습니다.', true);
    for (const side of owed) if (!checks.has(side.id)) check(projectId, side.id); // it may have ended just now
    const result = await waitFor(owed.map(side => side.id), waitMs, gone);
    return result ? said(result.text, !result.ok) : said(stillAt(projectId, owed[0]));
  }
  async function route(message, { self, gone }) {
    if (message.id === undefined) return null;
    const reply = body => ({ id: message.id, ...body }), main = host.owns(self) ? host.main(self.projectId, self.chatId) : null, list = main ? rolesOf(main) : [];
    if (message.method === 'initialize') return reply({ result: { protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: ROLES_SERVER, version: '1' }, ...(list.length && { instructions: rolesPrompt(list) }) } });
    if (message.method === 'ping') return reply({ result: {} });
    if (message.method === 'tools/list') return reply({ result: { tools: list.length ? toolsFor(list) : [] } });
    if (message.method !== 'tools/call') return reply({ error: { code: -32601, message: `Method not found: ${message.method}` } });
    if (!main) return reply({ result: said('이 채팅을 찾을 수 없습니다.', true) });
    const { name } = message.params ?? {}, args = message.params?.arguments && typeof message.params.arguments === 'object' ? message.params.arguments : {};
    if (name !== 'role_work' && name !== 'role_wait') return reply({ error: { code: -32602, message: `Unknown tool: ${String(name).slice(0, 80)}` } });
    try { return reply({ result: await (name === 'role_work' ? work : wait)(self.projectId, main, args, gone) }); }
    catch (error) { return reply({ result: said(`맡기지 못했습니다. ${error.message ?? ''}`.trim(), true) }); }
  }
  return {
    async start({ linkFile }) {
      const saved = await fs.readFile(linkFile, 'utf8').then(JSON.parse).catch(() => null);
      const token = /^[0-9a-f]{48}$/.test(saved?.token ?? '') ? saved.token : randomBytes(24).toString('hex');
      server = await listenMcpHttp({ token, port: Number.isInteger(saved?.port) ? saved.port : 0, route });
      server.unref();
      link = { url: `http://127.0.0.1:${server.address().port}/mcp`, token };
      if (saved?.token !== token || saved?.port !== server.address().port) await fs.writeFile(linkFile, JSON.stringify({ port: server.address().port, token }), { mode: 0o600 });
    },
    usable,
    // What a chat gets among its MCP servers, or null. Only a chat of the user's own: none of the orchestration mode, no side chat, no helper.
    // `accounts`: who does the work, for the screen. `prompt`: the same rules for Codex, which reads no server's instructions. `stamp`: what they are, so that a change reaches a chat that is open (chat.js launchKeyOf).
    server(context, env) {
      if (!link || context.role || context.side || context.scheduler || !ROTATION_AGENTS.includes(context.agent)) return null;
      const list = usable(context);
      if (!list.length) return null;
      return { name: ROLES_SERVER, http: link, env, accounts: list.map(role => ({ agent: role.agent, role: role.name, found: find(role.agent, role.account) })), autoApprove: true, toolTimeoutSec: TOOL_TIMEOUT_SEC, prompt: `# Work the user gave to other accounts\n${rolesPrompt(list)}\n${EXEC_HINT}`, stamp: JSON.stringify(list.map(({ signedOut, ...role }) => role)) };
    },
    // Something happened in a helper's chat: its answer may be complete.
    onState(projectId, id, state) {
      const helper = host.open(projectId, id), main = helper && host.main(projectId, helper.helper()?.main);
      if (!main) return;
      main.sideAsks(id, state.status === 'attention');
      if (state.status !== 'idle') calm(id);
      else if (main.sides().some(side => side.id === id && side.owed)) check(projectId, id, ...(state.liveTasks?.length ? [lingerMs, true] : []));
    },
    // The main chat is open (again): what it is still owed is looked for. An agent that outlived the app goes on by itself (index.js chat/open reopens it).
    async opened(projectId, id) {
      const main = host.main(projectId, id);
      for (const side of main ? helpersOf(main) : []) {
        if (side.owed && !host.open(projectId, side.id)) await host.reopen(projectId, main, side).catch(() => {});
        const helper = host.open(projectId, side.id);
        if (helper) this.onState(projectId, side.id, helper.state());
        else if (side.owed) await patch(main, side.id, { owed: undefined }); // its record is gone
      }
    },
    // The user stopped the main chat's turn: what that turn waited for stops too. Work it had left to run on its own goes on.
    async stopped(projectId, id) {
      const main = host.main(projectId, id);
      if (main) await drop(projectId, main, helpersOf(main).filter(side => side.owed && waits.has(side.id)), '사용자가 멈췄습니다.');
    },
    // The conversation the work was for ended (the chat is closed, or was cleared): all of it stops.
    async ended(projectId, id) {
      const main = host.main(projectId, id);
      if (main) await drop(projectId, main, helpersOf(main).filter(side => side.owed), '사용자가 이 대화를 끝냈습니다.');
    },
    // The user removed a helper: whoever waits for it is told.
    closed(projectId, id, side) { calm(side); host.main(projectId, id)?.sideAsks(side, false); for (const done of [...waits.get(side) ?? []]) done({ ok: false, text: '사용자가 이 작업을 지웠습니다.' }); },
    close() { for (const id of [...checks.keys()]) calm(id); server?.close(); server = null; link = null; }
  };
}

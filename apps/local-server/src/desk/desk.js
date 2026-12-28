// The desk (docs/DESK.md): one place the user speaks to. A message is written down at once, sorted to a chat by one short model call (router.js) or by the
// user, and sent there as the user's own words; what it became, and what each chat answers or asks, comes back here. The chats are the user's ordinary chats
// in their tabs: the desk holds no conversation of its own and does no work.
//
// The list of requests is the desk's, not an agent's. A chat gets one job at a time: words about what it does now ('fix', a question) go into its running
// turn, another job ('add', 'ship') waits here until that turn is over, so a request never makes it drop what it was doing or promise to do it later.
//   A request: { id, at, text, images, previews, state, kind, to?, alt?, sent?, note?, reason?, result?, endedAt?, of? }
//     state: 'routing' (being sorted) | 'choose' (the user picks the chat: only for what a wrong guess could not take back) | 'waiting' (its chat works, or every place is taken) | 'working' (sent) | 'done' | 'failed' | 'stopped'
//     to:    { projectId, root, chatId, agent, title } or, before a new chat exists, { root, fresh: true }
//     hold:  a waiting one whose chat was stopped or failed: it goes only when the user says so
//     soon:  a waiting one whose chat is only just starting: it goes by itself as soon as the chat takes words
//     pr:    it makes the pull request of the project's bundle
//     v1:    it was open in Orchestrator V1 (from-v1.js); the key it had there
//     guess: nobody could tell for sure which chat it is for: it went to the likeliest one (or a new one), and the row offers to move it
//     picks: for a 'choose', the likeliest chats (ids), shown as buttons
//     why:   why its new chat runs on another Provider than usual (provider.js)
//     ran:   { model, effort } its chat answered with
//     files: the ids of the messages of its turn that name files the chat made (ADE_ARTIFACT lines)
//     direct: the user said it in the chat itself, a chat the desk opened: it stands here too, and its work goes into the bundle like the rest
//     limit: its chat stopped at the plan's limit ({ on, at }: it goes on by itself then)
//     of:    the message it was split from (several requests of one message share it)
//   host: what the local server lends this module
//     chats()                     -> [{ projectId, root, project, chatId, agent, title, working, asking, asked, minutes, first, last, reply }] the user's open chats, last spoken to first
//     projects()                  -> [{ root, name }] open and recent projects
//     chat(projectId, chatId)     -> an open chat session or null
//     reopen(to)                  -> the session of a chat that is no longer open (its conversation goes on)
//     start({ root, text, images, previews }) -> { projectId, root, chatId, agent, why?, sending } a new chat with this as its first message (its own worktree when it
//                                 can); `sending` rejects when that message was refused, and then the chat is gone again
//     full()                      -> Promise<boolean>, every place for a working chat is taken
//     outcome(chat, since)        -> { status, text } how the turn of a message sent at `since` ended, or null when it was cut off
//     landed(request)             a chat finished a request: its work goes into the project's bundle (bundle.js); returns { state, … } to say of it, or nothing
//     changed()                   tells the windows
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault } from '../files.js';
import { keepCorrupt } from '../keep-corrupt.js';
import { KINDS } from './router.js';
import { answerOf, asksBack, namesFiles } from './digest.js';
import { userSaid } from '../user-words.js';
import { PROVIDER_NAME } from './provider.js';

export const DESK = { kept: 300, shown: 150, said: 5, candidates: 14, textMax: 100_000, resultMax: 100_000, shownMax: 8000, settleMs: 400, soonMs: 600, lostMs: 30_000, sameMs: 60_000, recentMs: 10 * 60_000 };
const OPEN = new Set(['routing', 'choose', 'waiting', 'working']);
const HOLD = new Set(['add', 'ship']); // another job for the chat: after what it does now
const GRAVE = new Set(['stop', 'ship']); // stopped work and a merge cannot be taken back: never sent on a guess
const clip = (value, max) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
const line = (value, max = 80) => clip(String(value ?? '').replace(/\s+/g, ' ').trim(), max);
const keyOf = to => to?.chatId ? `${to.projectId}\0${to.chatId}` : '';
export const misroutedText = text => `[MoonerADE 안내] 방금 전달된 「${line(text, 120)}」은 다른 채팅에 갈 말이 잘못 온 것입니다. 그 요청은 무시하고, 그것 때문에 바꾼 것이 있으면 되돌린 뒤 하던 일을 계속하세요.`;

export function createDesk({ file, imageDir, host, router, now = Date.now, newId = randomUUID, settle = ms => new Promise(resolve => setTimeout(resolve, ms).unref?.()) }) {
  let requests = [], chain = Promise.resolve(), running = false, saving = Promise.resolve();
  const landing = new Set(); // chats whose finished work is going into the bundle: their next job waits, everything else goes on
  const replies = new Map(); // chat key -> the text of its last answer in the turn that runs
  const named = new Map(); // chat key -> the messages of that turn that name files
  const serial = job => { const next = chain.then(job, job); chain = next.catch(() => {}); return next; };
  const write = data => { saving = saving.then(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, data, { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, file); } finally { await fs.unlink(tmp).catch(() => {}); }
  }).catch(error => console.warn(`오케스트레이터 기록을 저장하지 못했습니다: ${error.message}`)); return saving; };
  // Finished ones past the limit go, oldest first; what is still open never does.
  async function save() {
    let spare = requests.length - DESK.kept;
    if (spare > 0) requests = requests.filter(item => OPEN.has(item.state) || spare-- <= 0);
    host.changed();
    await write(JSON.stringify({ version: 1, requests }));
  }
  const imageFile = id => path.join(imageDir, `${id}.json`);
  const imagesOf = async item => item.images ? JSON.parse(await fs.readFile(imageFile(item.of ?? item.id), 'utf8')) : [];
  const dropImages = async item => { if (item.images && !requests.some(other => other !== item && (other.of ?? other.id) === (item.of ?? item.id) && OPEN.has(other.state))) await fs.rm(imageFile(item.of ?? item.id), { force: true }).catch(() => {}); };
  const find = id => { const item = requests.find(one => one.id === id); if (!item) throw fault('NOT_FOUND', '요청을 찾지 못했습니다.', 404); return item; };
  const holdLine = key => { for (const item of on(key, 'waiting')) item.hold = true; };
  const on = (key, state) => requests.filter(item => item.state === state && keyOf(item.to) === key);

  const loaded = serial(async () => {
    let data = null;
    try { data = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') await keepCorrupt(file, error); }
    requests = (Array.isArray(data?.requests) ? data.requests : []).filter(item => item && typeof item.id === 'string' && typeof item.text === 'string' && typeof item.state === 'string');
    // Being sorted when the app stopped: sorted again (begin). One that had its chat may have been sent already: the user is asked instead of it going twice.
    for (const item of requests) if (item.state === 'routing' && item.to) { item.state = 'choose'; item.reason = '보내는 중에 앱이 다시 시작되었습니다.'; if (item.to.chatId) item.picks = [item.to.chatId]; delete item.to; }
  });

  const finish = async (item, state, patch = {}) => { const ran = item.to?.chatId && host.chat(item.to.projectId, item.to.chatId)?.state(); if (ran?.model) item.ran = { model: ran.model, ...(ran.effort && { effort: ran.effort }) }; item.state = state; item.endedAt = now(); for (const [name, value] of Object.entries(patch)) item[name] = value; if (state !== 'failed') await dropImages(item); };
  const targetOf = chat => ({ projectId: chat.projectId, root: chat.root, chatId: chat.chatId, agent: chat.agent, title: line(chat.title || chat.first, 60) });

  // ---- sending ----
  function begun(item, { sending, why, ...started }) {
    if (why) item.why = why; else delete item.why;
    Object.assign(item, { to: { ...started, title: line(item.text, 60) }, state: 'working', sent: { at: now(), how: 'new' } });
    // Refused after all (not signed in, no worktree): it can be tried again, in a new chat.
    sending?.catch(error => serial(async () => {
      if (item.state !== 'working' || item.to.chatId !== started.chatId) return;
      delete item.sent; Object.assign(item, { state: 'failed', to: { root: started.root, fresh: true }, endedAt: now(), reason: error?.message || '채팅을 시작하지 못했습니다.' }); await save();
    }));
  }
  const session = async to => host.chat(to.projectId, to.chatId) ?? host.reopen(to);
  async function deliver(item, { force = false } = {}) {
    delete item.reason; delete item.hold; delete item.soon; delete item.limit;
    try {
      if (item.to.fresh) {
        if (!force && await host.full()) { item.state = 'waiting'; return; }
        begun(item, await host.start({ root: item.to.root, text: item.text, images: await imagesOf(item), previews: item.previews ?? [] }));
        return;
      }
      const chat = await session(item.to), key = keyOf(item.to), working = chat.working(), blocked = chat.state().status === 'attention';
      const wait = !force && HOLD.has(item.kind) && (working || blocked || on(key, 'waiting').some(other => other !== item && !other.hold && other.at < item.at) || on(key, 'working').length > 0 || held(key) || landing.has(key));
      if (wait || (blocked && item.kind !== 'stop')) { item.state = 'waiting'; return; }
      const images = await imagesOf(item);
      if (item.kind === 'stop' && (working || blocked)) {
        for (const other of on(key, 'working')) await finish(other, 'stopped');
        holdLine(key);
        await chat.interrupt();
        for (let i = 0; i < 25 && (chat.working() || chat.state().status === 'attention'); i++) await settle(200);
      }
      const steer = chat.working();
      await chat.send(item.text, images, { steer, previews: item.previews ?? [] });
      Object.assign(item, { state: 'working', sent: { at: now(), how: steer ? 'steer' : 'turn' } });
    } catch (error) {
      // Its turn is open but its agent is not up yet (a new chat's worktree and process take seconds): not a failure, the words go in when it is.
      if (error?.code === 'CHAT_BUSY') { Object.assign(item, { state: 'waiting', soon: true }); void settle(DESK.soonMs).then(poke); return; }
      Object.assign(item, { state: 'failed', endedAt: now(), reason: error?.message || '보내지 못했습니다.' });
    }
  }
  // A chat that asked the user something keeps its line of jobs until the user answered it (a request sent after that answer clears it).
  const asked = new Set();
  const held = key => asked.has(key);

  async function pump() {
    if (!running) return;
    let moved = false;
    for (const item of requests.filter(one => one.state === 'waiting' && !one.hold)) {
      if (item.state !== 'waiting' || item.hold) continue;
      const before = item.state; await deliver(item); moved ||= item.state !== before;
    }
    if (moved) await save();
  }
  let poked = false;
  function poke() { if (!running || poked || !requests.some(item => item.state === 'waiting')) return; poked = true; void serial(async () => { poked = false; await pump(); }).catch(error => console.warn(`오케스트레이터 대기열을 처리하지 못했습니다: ${error.message}`)); }

  // ---- sorting ----
  // The chats a message may go to: the open ones, and the desk's own latest that were closed since (going back on finished work reaches who did it).
  function candidates() {
    const open = host.chats().slice(0, DESK.candidates), have = new Set(open.map(chat => chat.chatId)), roots = new Map(host.projects().map(project => [project.root, project.name]));
    for (const item of [...requests].reverse()) {
      if (open.length >= DESK.candidates || now() - item.at > 24 * 3600_000) break;
      if (!item.to?.chatId || have.has(item.to.chatId) || !roots.has(item.to.root)) continue;
      have.add(item.to.chatId);
      const mine = requests.filter(one => one.to?.chatId === item.to.chatId);
      open.push({ ...item.to, project: roots.get(item.to.root), working: false, asking: false, minutes: Math.round((now() - item.at) / 60_000), first: mine[0].text, last: mine.slice(-3).map(one => one.text), reply: line(mine.findLast(one => one.result)?.result, 330) });
    }
    return open;
  }
  function aim(item, to, chats, projects) {
    if (to === 'new') { const project = projects.find(one => one.name === item.project); item.to = { root: project.root, fresh: true }; }
    else item.to = targetOf(chats.find(chat => chat.chatId === to));
  }
  // One after another: words said right after a request are often about it, and its chat is only known once that one is sorted and sent.
  let sorting = Promise.resolve();
  const sort = id => sorting = sorting.then(() => sortOne(id)).catch(error => console.warn(`오케스트레이터가 배정하지 못했습니다: ${error.message}`));
  // Told by the words alone it could be several chats. The user is not asked: a job of its own gets a new chat, and words about something going on ("제목은
  // 영어로") go to the likeliest chat, since a new one would not know what they are about. Wrong, they are moved with one press.
  function guess(item, { kind, alt, project }, chats, projects) {
    const recent = requests.findLast(one => one !== item && one.to?.chatId && one.at < item.at && item.at - one.at < DESK.recentMs && chats.some(chat => chat.chatId === one.to.chatId))?.to.chatId;
    const likely = [...new Set([alt, recent, ...chats.map(chat => chat.chatId)])].filter(chatId => chats.some(chat => chat.chatId === chatId));
    const home = [project, chats.find(chat => chat.chatId === likely[0])?.project, projects[0]?.name].find(name => name && projects.some(one => one.name === name));
    if (GRAVE.has(kind) && likely.length !== 1) return { picks: likely.slice(0, 2) };
    if (likely.length && (GRAVE.has(kind) || (kind !== 'add' && alt !== 'new'))) return { to: likely[0] };
    return home ? { to: 'new', project: home } : { picks: likely.slice(0, 2) };
  }
  async function sortOne(id) {
    const item = requests.find(one => one.id === id);
    if (!item || item.state !== 'routing') return;
    const chats = candidates(), projects = host.projects();
    let items;
    try {
      const said = requests.filter(one => one.to?.chatId && one.at < item.at).slice(-DESK.said).map(one => ({ chatId: one.to.chatId, text: one.text }));
      const context = { chats, projects: [...new Set(projects.map(project => project.name))], said, text: item.text, images: item.images };
      ({ items } = await router.route(context).catch(first => router.route(context, true).catch(() => { throw first; }))); // once more: a process that died, an answer that was not JSON, a plan used up
    } catch (error) {
      await serial(async () => { if (item.state === 'routing') { item.state = 'choose'; item.kind = 'add'; item.picks = chats.slice(0, 2).map(chat => chat.chatId); item.reason = error?.message || '배정하지 못했습니다.'; await save(); } });
      return;
    }
    await serial(async () => {
      if (item.state !== 'routing') return; // the user picked or cancelled meanwhile
      if (items.length > 1) item.of = item.id;
      const parts = items.map((part, index) => index ? { ...item, id: newId(), at: item.at + index / 1000 } : item);
      if (parts.length > 1) requests.splice(requests.indexOf(item) + 1, 0, ...parts.slice(1));
      for (const [index, part] of parts.entries()) {
        const { to, alt, project, kind, text } = items[index];
        part.kind = kind; part.project = project;
        if (text && parts.length > 1) part.text = text;
        if (alt) part.alt = alt;
        if (to !== 'ask') { aim(part, to, chats, projects); continue; }
        const best = guess(part, items[index], chats, projects);
        if (!best.to) { part.state = 'choose'; part.picks = best.picks; continue; }
        part.guess = true; if (best.project) part.project = best.project;
        aim(part, best.to, chats, projects);
      }
      await save(); // where each goes is written down before it goes: after a restart nothing is sent a second time
      for (const part of parts) if (part.state === 'routing') { asked.delete(keyOf(part.to)); await deliver(part); }
      await save();
    });
  }

  // Not in the line of the desk's own work: a merge takes seconds, and the user's next words must not wait for it.
  function land(item) {
    const key = keyOf(item.to); landing.add(key);
    void Promise.resolve().then(() => host.landed(item)).catch(error => ({ state: 'failed', text: error?.message || '합치지 못했습니다.' }))
      .then(note => serial(async () => { landing.delete(key); if (note) item.note = note; else delete item.note; await save(); await pump(); }))
      .catch(error => console.warn(`오케스트레이터가 합친 결과를 적지 못했습니다: ${error.message}`));
  }

  // ---- what the chats tell ----
  // A steered message the running turn has not taken in yet opens the next turn: its request is not over with this one.
  async function ended(projectId, chatId, event, reply, files) {
    await settle(DESK.settleMs);
    await serial(async () => {
      const key = `${projectId}\0${chatId}`, chat = host.chat(projectId, chatId), text = event.status === 'success' ? String(event.text || reply || '').trim() : reply;
      if (asksBack(text)) asked.add(key); else asked.delete(key);
      let over = on(key, 'working').filter(item => item.sent.at <= event.at && (item.sent.how !== 'steer' || item.sent.taken || !chat?.working()));
      // It went on by itself after the plan's limit: what it had to do is done now.
      if (!over.length && event.status === 'success') over = requests.filter(item => item.state === 'failed' && item.limit && keyOf(item.to) === key).slice(-1);
      if (!over.length) {
        // The chat was asked to commit or to solve a conflict (host.landed): its work is looked at again now.
        const open = event.status === 'success' && requests.findLast(item => item.state === 'done' && keyOf(item.to) === key && item.note && ['dirty', 'conflict', 'failed'].includes(item.note.state));
        if (open) land(open);
        poke(); return;
      }
      const last = over.at(-1), state = event.status === 'success' ? 'done' : event.status === 'interrupted' ? 'stopped' : 'failed';
      for (const item of over) await finish(item, state, item === last ? { ...(text && { result: clip(text, DESK.resultMax) }), ...(asksBack(text) && { asks: true }), ...(files.length && { files }), ...(last.direct && { seen: true }), ...(state === 'failed' && failure(chat)) } : { with: last.id });
      if (state === 'done' && last.limit) { delete last.limit; delete last.reason; delete last.seen; }
      if (state !== 'done') holdLine(key);
      await save();
      if (state === 'done' && !last.pr) land(last);
      await pump();
    });
  }
  function failure(chat) {
    const wait = chat?.state().limitWait;
    if (!wait) return { reason: '채팅이 오류로 끝났습니다.' };
    // It goes on with another account by itself (여러 계정 돌려쓰기): what it comes to is told by its next turn, like after a reset.
    if (wait.moving) return { reason: `${PROVIDER_NAME[chat.agent] ?? 'AI'} 사용 한도에 닿아 다른 계정으로 이어서 합니다.`, limit: { on: false, at: null } };
    return { reason: `${PROVIDER_NAME[chat.agent] ?? 'AI'} 사용 한도에 닿아 멈췄습니다.`, limit: { on: wait.on === true, at: wait.resetsAt ?? null } };
  }
  // Words typed in the chat itself, not here. Only for a chat the desk opened: its work goes into the bundle, so what it was told and came to belongs on the list.
  async function direct(projectId, chatId, said) {
    await settle(DESK.settleMs);
    await serial(async () => {
      const key = `${projectId}\0${chatId}`, mine = requests.filter(item => keyOf(item.to) === key);
      if (!mine.some(item => item.sent?.how === 'new') || mine.some(item => item.text.trim() === said.text && item.sent && Math.abs(item.sent.at - said.at) < DESK.sameMs)) return;
      requests.push({ id: newId(), at: said.at, text: said.text, images: 0, kind: 'add', to: { ...mine.at(-1).to }, state: 'working', sent: { at: said.at, how: 'turn' }, direct: true });
      await save();
    });
  }
  // What no event told: the app was restarted while a chat worked, or its tab was closed. After a restart the chat is opened again to see what became of it.
  async function check({ open = false } = {}) {
    if (!running || !requests.some(item => item.state === 'working')) return;
    await serial(async () => {
      let any = false;
      for (const item of requests.filter(one => one.state === 'working' && (open || now() - one.sent.at > DESK.lostMs))) {
        const chat = open ? await session(item.to).catch(() => null) : host.chat(item.to.projectId, item.to.chatId);
        if (chat && (chat.working() || chat.state().status === 'attention')) continue;
        any = true;
        if (!chat) { await finish(item, 'stopped', { reason: '채팅이 닫혀 결과를 받지 못했습니다.' }); continue; }
        const ended = host.outcome(chat, item.sent.at), done = ended?.status === 'success';
        await finish(item, done ? 'done' : 'stopped', { ...(ended?.text && { result: clip(ended.text, DESK.resultMax) }), ...(ended?.files?.length && { files: ended.files }), ...(!ended && { reason: '답을 받기 전에 끊겼습니다.' }) });
        if (done && !item.pr) land(item);
      }
      if (any) { await save(); await pump(); }
    });
  }
  function onChatEvent(projectId, chatId, event) {
    if (!running) return; // off (Orchestrator V1 is used): what the chats did meanwhile is read when it is on again (check)
    const key = `${projectId}\0${chatId}`;
    if (event.kind === 'user') { replies.delete(key); named.delete(key); }
    const said = answerOf(event);
    if (said) replies.set(key, said);
    if (said && event.id && namesFiles(said)) named.set(key, [...named.get(key) ?? [], event.id]);
    if (event.kind === 'steer' && event.phase === 'applied') { const item = on(key, 'working').find(one => one.sent.how === 'steer' && !one.sent.taken && one.text.trim() === String(event.text ?? '').trim()); if (item) item.sent.taken = true; }
    if (event.kind === 'steer' && event.phase === 'cancelled' && !event.resent) void serial(async () => { const item = on(key, 'working').find(one => one.sent.how === 'steer' && !one.sent.taken && one.text.trim() === String(event.text ?? '').trim()); if (item) { await finish(item, 'stopped', { reason: '채팅에서 보내기를 취소했습니다.' }); await save(); } });
    // The user spoke in the chat itself: whatever it asked is answered there.
    if (event.kind === 'user' && !event.by) {
      asked.delete(key);
      const words = userSaid(event, DESK.textMax);
      if (words && !words.text.startsWith('/')) void direct(projectId, chatId, words).catch(error => console.warn(`오케스트레이터가 채팅에서 한 말을 적지 못했습니다: ${error.message}`));
    }
    if (event.kind === 'result') { const reply = replies.get(key) ?? '', files = named.get(key) ?? []; replies.delete(key); named.delete(key); void ended(projectId, chatId, event, reply, files).catch(error => console.warn(`오케스트레이터가 채팅의 끝을 적지 못했습니다: ${error.message}`)); }
  }

  const view = item => ({ id: item.id, at: item.at, text: item.text, images: item.images ?? 0, previews: item.previews ?? [], state: item.state, ...(item.kind && { kind: item.kind }), ...(item.to && { to: item.to }), ...(item.hold && { hold: true }), ...(item.soon && { soon: true }), ...(item.pr && { pr: true }), ...(item.v1 && { v1: true }), ...(item.alt && { alt: item.alt }), ...(item.guess && { guess: true }), ...(item.picks?.length && { picks: item.picks }), ...(item.project && { project: item.project }),
    ...(item.sent && { how: item.sent.how, sentAt: item.sent.at }), ...(item.reason && { reason: item.reason }), ...(item.why && { why: item.why }), ...(item.ran && { ran: item.ran }), ...(item.result && { result: item.result.slice(0, DESK.shownMax) }), ...(item.result?.length > DESK.shownMax && { cut: true }), ...(item.files?.length && { files: item.files }), ...(item.limit && { limit: item.limit }), ...(item.asks && { asks: true }), ...(item.note && { note: item.note }), ...(item.endedAt && { endedAt: item.endedAt }), ...(item.with && { with: item.with }), ...(item.seen && { seen: true }) });
  const pick = input => {
    if (input?.chatId) { const chat = candidates().find(one => one.chatId === input.chatId); if (!chat) throw fault('NOT_FOUND', '채팅을 찾지 못했습니다.', 404); return targetOf(chat); }
    const project = host.projects().find(one => one.root === input?.root);
    if (!project) throw fault('NOT_FOUND', '프로젝트를 찾지 못했습니다.', 404);
    return { root: project.root, fresh: true };
  };

  return {
    loaded,
    async begin() { await loaded; running = true; await check({ open: true }); for (const item of requests) if (item.state === 'routing' && !item.to) void sort(item.id); poke(); },
    // Orchestrator V1 is used instead: nothing is sent and nothing is looked at until `begin` again. The list stays as it is.
    pause() { running = false; replies.clear(); named.clear(); },
    poke, check, onChatEvent,
    // Work Orchestrator V1 had open: on the list as if it had been said here. What a chat does now goes on, the rest is held for the user's word.
    adopt({ key, text, to, working }) {
      return serial(async () => {
        if (requests.some(item => item.v1 === key)) return;
        // Its chat works on something said here before it was handed to V1: that is the same work, not a second one.
        const same = working && on(keyOf(to), 'working').at(-1);
        if (same) { same.v1 = key; await save(); return; }
        requests.push({ id: newId(), at: now(), text: clip(text, DESK.textMax), images: 0, kind: 'add', v1: key, ...(to && { to }),
          ...(working ? { state: 'working', sent: { at: now(), how: 'turn' } } : to ? { state: 'waiting', hold: true } : { state: 'choose' }) });
        await save();
      });
    },
    async list() { await loaded; return requests.slice(-DESK.shown).map(view); },
    // What waits for the user: a chat to pick, a request that could not be sent.
    open: () => requests.filter(item => item.state === 'choose' || (item.state === 'waiting' && item.hold) || (item.state === 'failed' && !item.seen)).length,
    raw: () => requests,
    // The whole of a long answer: the list carries its beginning only.
    async answer(id) { await loaded; return { text: find(id).result ?? '' }; },
    // An answer nobody has looked at yet.
    news: () => requests.some(item => item.state === 'done' && item.result && !item.seen),
    // The user's words. `to` ({ chatId } or { root }) skips the sorting: an answer to a chat's card, or a chat picked by hand.
    async send({ text = '', images = [], previews = [], to, kind }) {
      const words = typeof text === 'string' ? text : '';
      if ((!words.trim() && !images.length) || words.length > DESK.textMax || words.includes('\0')) throw fault('INVALID_INPUT', '보낼 내용을 입력하세요.');
      await loaded;
      const target = to && pick(to), item = { id: newId(), at: now(), text: words, images: images.length, ...(previews.length && { previews }), state: 'routing' };
      if (images.length) { await fs.mkdir(imageDir, { recursive: true }); await fs.writeFile(imageFile(item.id), JSON.stringify(images), { mode: 0o600 }); }
      // On the list at once, whatever is being sent just now.
      requests.push(item); host.changed();
      if (target) {
        Object.assign(item, { to: target, kind: KINDS.includes(kind) ? kind : target.fresh ? 'add' : 'fix' });
        void serial(async () => { if (item.state !== 'routing') return; asked.delete(keyOf(target)); await deliver(item); await save(); });
      } else {
        void serial(save);
        void sort(item.id);
      }
      return view(item);
    },
    // A chat opened for the user's click (the bundle's pull request): on the list like their words, so what it answers comes back here.
    track({ text, root, start }) {
      return serial(async () => {
        const item = { id: newId(), at: now(), text, images: 0, kind: 'ship', pr: true, to: { root, fresh: true }, state: 'routing' };
        begun(item, await start()); requests.push(item); await save(); return view(item);
      });
    },
    // Finished work that did not get into the bundle: once more.
    land(id) { return serial(async () => { const item = find(id); if (item.state !== 'done' || !item.note || item.note.state === 'merged' || landing.has(keyOf(item.to))) throw fault('CONFLICT', '다시 합칠 수 없는 요청입니다.', 409); item.note = { ...item.note, telling: true }; land(item); await save(); return view(item); }); },
    // The bundle's work is in the user's own folder now: the finished requests that made it say so.
    brought(root, branch) { return serial(async () => { for (const item of requests) if (item.to?.root === root && item.note?.state === 'merged' && item.note.branch === branch) item.note.brought = true; await save(); }); },
    // To another chat, or a new one. Sent already: the chat that got it is told to leave it, and the words go on to the right one.
    move(id, input) {
      return serial(async () => {
        const item = find(id), target = pick(input);
        if (!['routing', 'choose', 'waiting', 'working', 'failed'].includes(item.state)) throw fault('CONFLICT', '이미 끝난 요청입니다.', 409);
        if (keyOf(target) && keyOf(target) === keyOf(item.to)) return view(item);
        if (item.state === 'working') { const chat = host.chat(item.to.projectId, item.to.chatId); if (chat) await chat.send(misroutedText(item.text), [], { by: 'ade', steer: chat.working() }).catch(() => {}); }
        item.to = target; item.kind ??= 'add'; item.moved = true; item.state = 'routing'; // 'working' would count as a job before itself
        delete item.sent; delete item.alt; delete item.endedAt; delete item.guess; delete item.picks; delete item.why; delete item.limit; delete item.reason;
        await deliver(item); await save(); return view(item);
      });
    },
    // A waiting request goes now: into the running turn, or past the limit of working chats. A failed one, or one that was cut off, tries again.
    now(id) {
      return serial(async () => {
        const item = find(id);
        if (!(['waiting', 'failed'].includes(item.state) || (item.state === 'stopped' && item.reason)) || !item.to || item.pr) throw fault('CONFLICT', '지금 보낼 수 없는 요청입니다.', 409);
        delete item.endedAt; await deliver(item, { force: true }); await save(); return view(item);
      });
    },
    // Not sent yet: it is dropped. Being worked on: the chat is stopped.
    cancel(id) {
      return serial(async () => {
        const item = find(id);
        if (!OPEN.has(item.state) && item.state !== 'failed') return view(item);
        if (item.state === 'working') await host.chat(item.to.projectId, item.to.chatId)?.interrupt?.();
        await finish(item, 'stopped'); await save(); return view(item);
      });
    },
    // The results the user has looked at.
    seen(ids) { return serial(async () => { let any = false; for (const item of requests) if (ids.includes(item.id) && !item.seen) { item.seen = any = true; } if (any) await save(); }); },
    // Finished requests off the list; the chats keep their conversations.
    clear() { return serial(async () => { const over = requests.filter(item => !OPEN.has(item.state)); requests = requests.filter(item => OPEN.has(item.state)); for (const item of over) await dropImages(item); await save(); }); },
    async stop() { running = false; router.stop(); await chain; await saving; }
  };
}

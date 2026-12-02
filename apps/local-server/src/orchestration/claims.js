// The claim table (docs/ORCHESTRATOR.md, "선점표"): which runner is editing which files. Runners of every orchestrator share one table
// (`<dataRoot>/orchestration/claims.json`), so two of them never edit the same file of a shared folder without knowing of each other.
//   A claim is { id, folder, path, kind: 'file' | 'dir', projectId, chatId, orchId, runnerId, taskId?, at, note? }: `folder` is the checkout the
//   runner works in, `path` a file or folder inside it ('' is the whole folder). Claims are compared as full paths, so runners that each work in
//   their own git worktree never collide, and runners in the same folder do.
//   A claim is an agreement, not a lock: nothing stops an agent from writing. What ADE adds is the knowledge: a claim is refused while another
//   runner holds the place, and a turn that changed files another runner holds, or files outside the orchestrator's projects, is told to the
//   orchestrator and shown to the user (`turn_changes`, the list of files a turn changed).
//   An ordinary chat of the ADE mode claims nothing; the files its last turns changed count as a weak claim for a while, and a runner that claims
//   them is told so.
//   host: what the local server lends this module
//     chat(projectId, chatId)            -> an open chat session or undefined
//     member(projectId, chatId)          -> { role: 'orchestrator' | 'runner', orchId } for a chat of the orchestration mode, else null
//     allowed(orchId, runner, folder)    -> whether the runner may work in that folder (its project, its worktree, the orchestrator's projects)
//     note(orchId, runnerId, line)       a line for the orchestrator's next notice (wake.js)
//     notice(orchId, { by, notice })     a card for the user (inbox.js)
//     changed()                          tells the windows
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault, serial } from '../files.js';
import { defineTool } from './tools.js';

export const CLAIMS = { perRunner: 64, perCall: 32, total: 2000, weakMs: 60 * 60_000, weakFiles: 400, named: 8 };
const inside = (child, parent) => { const relative = path.relative(parent, child); return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)); };
const clip = (value, max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const full = claim => path.join(claim.folder, claim.path);
// Two claims meet when they name the same place or one is a folder that holds the other.
const meets = (a, b) => { const x = full(a), y = full(b); return x === y || (a.kind === 'dir' && inside(y, x)) || (b.kind === 'dir' && inside(x, y)); };
const covers = (claim, file) => { const place = full(claim); return place === file || (claim.kind === 'dir' && inside(file, place)); };
const valid = item => item && typeof item === 'object' && ['id', 'folder', 'path', 'projectId', 'chatId', 'orchId', 'runnerId'].every(key => typeof item[key] === 'string') && path.isAbsolute(item.folder) && ['file', 'dir'].includes(item.kind) && Number.isFinite(item.at);

export function createClaims({ root, store, host, now = Date.now, newId = randomUUID }) {
  const file = path.join(root, 'claims.json'), write = serial();
  let cache = null;
  const all = async () => cache ??= await fs.readFile(file, 'utf8').then(text => { const list = JSON.parse(text); return Array.isArray(list) ? list.filter(valid) : []; }, error => { if (error.code === 'ENOENT') return []; throw error; }).catch(() => []);
  const save = async list => {
    cache = list;
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, JSON.stringify(list), { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, file); }
    finally { await fs.unlink(tmp).catch(() => {}); }
  };
  // `keep(claim)` says which stay. Returns how many went.
  const drop = keep => write(async () => {
    const list = await all(), next = list.filter(keep);
    if (next.length !== list.length) { await save(next); host.changed(); }
    return list.length - next.length;
  });
  // What ordinary chats changed lately: chat -> { title, files: Map(full path -> when) }. Kept in memory only: it is a hint, and it is stale after a restart anyway.
  const touched = new Map();
  function weak(claim) {
    const found = [];
    for (const [, entry] of touched) {
      let last = 0;
      for (const [place, at] of entry.files) if (now() - at < CLAIMS.weakMs && (place === full(claim) || (claim.kind === 'dir' && inside(place, full(claim))))) last = Math.max(last, at);
      if (last) found.push({ chat: entry.title || 'a chat of the ADE mode', minutesAgo: Math.max(0, Math.round((now() - last) / 60_000)) });
    }
    return found;
  }

  // Who holds a claim, as another agent reads it.
  async function holder(claim) {
    const entry = await store.get(claim.orchId).catch(() => null), runner = entry ? (await store.ledger(claim.orchId).catch(() => null))?.runners.find(item => item.id === claim.runnerId) : null;
    return { runner: runner?.title ?? '', orchestrator: entry?.title ?? '', agent: runner?.agent ?? '', chat: claim.chatId };
  }
  const describe = who => `runner "${clip(who.runner || 'unnamed', 60)}"${who.orchestrator ? ` of orchestrator "${clip(who.orchestrator, 60)}"` : ''}`;
  // The runner behind a tool call, and the folder it works in right now (its own worktree when it has one).
  async function runnerOf(caller) {
    const runner = (await store.ledger(caller.orch)).runners.find(item => item.id === caller.chatId && item.projectId === caller.projectId);
    if (!runner) throw fault('FORBIDDEN', 'This chat is not a runner of this orchestrator.', 403);
    const state = host.chat(caller.projectId, caller.chatId)?.state(), cwd = state?.cwd || runner.cwd;
    return { runner, folder: await fs.realpath(cwd).catch(() => path.resolve(cwd)) };
  }
  async function place(folder, value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 1024 || value.includes('\0')) throw fault('INVALID_INPUT', 'Each path must be text: a file or a folder inside your working folder ("." for all of it).');
    const target = path.resolve(folder, value.trim());
    if (!inside(target, folder)) throw fault('INVALID_INPUT', `"${clip(value, 120)}" is outside your working folder (${folder}). Claim only what is inside it.`);
    const kind = target === folder || /[\\/]$/.test(value.trim()) || await fs.stat(target).then(stat => stat.isDirectory(), () => false) ? 'dir' : 'file';
    return { folder, path: path.relative(folder, target), kind };
  }
  const paths = value => { if (!Array.isArray(value) || !value.length || value.length > CLAIMS.perCall) throw fault('INVALID_INPUT', `"paths" must list 1 to ${CLAIMS.perCall} files or folders.`); return value; };

  const api = {
    // claim: every path nobody else holds becomes the runner's; the others come back with who holds them.
    async claim(caller, args) {
      const { runner, folder } = await runnerOf(caller), wanted = await Promise.all(paths(args.paths).map(item => place(folder, item)));
      if (args.note !== undefined && (typeof args.note !== 'string' || args.note.length > 200)) throw fault('INVALID_INPUT', '"note" must be text of up to 200 characters.');
      const answer = await write(async () => {
        const list = await all(), mine = list.filter(item => item.runnerId === runner.id && item.orchId === caller.orch), next = [...list], claimed = [], held = [];
        for (const want of wanted) {
          const other = list.find(item => !(item.runnerId === runner.id && item.orchId === caller.orch) && meets(item, want));
          if (other) { held.push({ want, other }); continue; }
          claimed.push(want);
          // What an own claim already covers needs no second line.
          if (mine.some(item => covers(item, full(want))) || next.some(item => item.at === undefined && covers(item, full(want)))) continue;
          next.push({ id: newId(), ...want, projectId: caller.projectId, chatId: caller.chatId, orchId: caller.orch, runnerId: runner.id, ...(runner.taskId && { taskId: runner.taskId }), ...(args.note?.trim() && { note: clip(args.note, 200) }) });
        }
        const added = next.filter(item => item.at === undefined);
        if (mine.length + added.length > CLAIMS.perRunner) throw fault('CLAIM_LIMIT', `You would hold more than ${CLAIMS.perRunner} claims. Claim folders instead of single files, or release what you no longer edit.`, 409);
        if (next.length > CLAIMS.total) throw fault('CLAIM_LIMIT', 'The claim table is full. Tell your orchestrator.', 409);
        for (const item of added) item.at = now();
        if (added.length) await save(next);
        return { claimed, held, added: added.length };
      });
      if (answer.added) host.changed();
      const held = await Promise.all(answer.held.map(async ({ want, other }) => { const who = await holder(other); return { path: want.path || '.', by: describe(who), chat: who.chat, theirs: other.path || '.', since: new Date(other.at).toISOString(), ...(other.note && { note: other.note }) }; }));
      const recent = answer.claimed.flatMap(want => weak(want).map(found => ({ path: want.path || '.', ...found })));
      return { claimed: answer.claimed.map(want => want.path || '.'), ...(held.length && { held }), ...(recent.length && { recent }),
        note: [held.length ? 'What is "held" is another runner\'s: do not edit it. Do the parts that do not need it, agree on the order with its holder (agent_bus send_message to its chat), or report it with task_done blocked.' : '',
          recent.length ? 'What is "recent" was changed by a chat of the ADE mode a short while ago, which may still be working there: look at the file\'s state (git status, git diff) before you edit it.' : '',
          'Release what you no longer edit (release). task_done done releases everything you hold.'].filter(Boolean).join(' ') };
    },
    // release: some of the runner's claims, or all of them.
    async release(caller, args) {
      const { runner, folder } = await runnerOf(caller), own = item => item.runnerId === runner.id && item.orchId === caller.orch;
      if (args.paths === undefined) return { released: await drop(item => !own(item)) };
      const wanted = (await Promise.all(paths(args.paths).map(item => place(folder, item)))).map(full);
      return { released: await drop(item => !(own(item) && wanted.includes(full(item)))) };
    },
    // claims_list: the whole table, as an orchestrator reads it.
    async list(orchId) {
      const list = await all();
      return { claims: await Promise.all(list.map(async item => { const who = await holder(item); return { id: item.id, folder: item.folder, path: item.path || '.', kind: item.kind, by: describe(who), runner: item.runnerId, yours: item.orchId === orchId, since: new Date(item.at).toISOString(), ...(item.note && { note: item.note }) }; })) };
    },
    // claims_release: an orchestrator takes back what its own runners hold (one claim, or everything of one runner).
    async releaseBy(orchId, args) {
      if ((args.claim === undefined) === (args.runner === undefined)) throw fault('INVALID_INPUT', 'Name one of "claim" (a claim id from claims_list) or "runner" (a runner id).');
      const list = await all(), token = String(args.claim ?? args.runner);
      const hit = list.filter(item => item.orchId === orchId && (args.claim !== undefined ? item.id === token || (token.length >= 4 && item.id.startsWith(token)) : item.runnerId === token || (token.length >= 4 && item.runnerId.startsWith(token))));
      if (!hit.length) throw fault('NOT_FOUND', 'No claim of your runners matches. claims_list shows them; another orchestrator\'s claims are released by that orchestrator or by the user.', 404);
      const ids = new Set(hit.map(item => item.id));
      return { released: await drop(item => !ids.has(item.id)) };
    },
    // What the window shows for one orchestrator: what its runners hold, and what others hold inside the same folders.
    async board(orchId, roots = []) {
      const list = await all(), near = item => item.orchId === orchId || roots.some(folder => inside(full(item), folder) || inside(folder, item.folder));
      return Promise.all(list.filter(near).map(async item => { const who = await holder(item); return { id: item.id, folder: item.folder, path: item.path, kind: item.kind, runnerId: item.runnerId, runner: who.runner, mine: item.orchId === orchId, ...(item.orchId !== orchId && { orchestrator: who.orchestrator }), at: item.at, ...(item.note && { note: item.note }) }; }));
    },
    // The user releases a claim in the window.
    releaseById: id => drop(item => item.id !== id),
    dropRunner: (orchId, runnerId) => drop(item => !(item.orchId === orchId && item.runnerId === runnerId)),
    dropOrch: orchId => drop(item => item.orchId !== orchId),
    count: async (orchId, runnerId) => (await all()).filter(item => item.orchId === orchId && item.runnerId === runnerId).length,
    // After a start of the server: claims of runners that are gone (retired, or their orchestrator deleted) leave the table.
    async recover() {
      const alive = new Map();
      for (const entry of await store.list()) if (!entry.archivedAt) alive.set(entry.id, new Set((await store.ledger(entry.id)).runners.filter(item => item.state !== 'archived').map(item => item.id)));
      await drop(item => alive.get(item.orchId)?.has(item.runnerId) === true);
    },

    // ---- what the server tells this module ----
    // Every chat event passes here; only the list of files a turn changed is looked at.
    onChatEvent(projectId, chatId, event) {
      if (event?.kind !== 'turn_changes' || typeof event.top !== 'string' || !Array.isArray(event.files) || !event.files.length) return;
      const files = event.files.map(item => item?.path).filter(item => typeof item === 'string' && item).map(item => path.join(event.top, item));
      const member = host.member(projectId, chatId);
      if (!member) { // an ordinary chat: what it changed is a weak claim for a while
        const key = `${projectId}\0${chatId}`, entry = touched.get(key) ?? { title: '', files: new Map() };
        entry.title = host.chat(projectId, chatId)?.state().chatTitle || entry.title;
        for (const item of files.slice(0, CLAIMS.weakFiles)) entry.files.set(item, now());
        for (const [item, at] of entry.files) if (now() - at >= CLAIMS.weakMs) entry.files.delete(item);
        touched.set(key, entry);
        for (const [other, value] of touched) if (![...value.files.values()].some(at => now() - at < CLAIMS.weakMs)) touched.delete(other);
        return;
      }
      if (member.role !== 'runner') return;
      void (async () => {
        const runner = (await store.ledger(member.orchId)).runners.find(item => item.id === chatId && item.projectId === projectId);
        if (!runner) return;
        const name = `runner ${runner.id.slice(0, 8)} "${clip(runner.title, 60)}"`, shown = list => list.slice(0, CLAIMS.named).map(item => path.relative(event.top, item));
        const lines = [];
        if (!await host.allowed(member.orchId, runner, event.top)) {
          lines.push(`changed ${files.length} file${files.length === 1 ? '' : 's'} in ${event.top}, which is outside your projects (${shown(files).join(', ')}${files.length > CLAIMS.named ? ', …' : ''}). The user was told. Find out why, and have it undone unless the user wanted it.`);
          await host.notice(member.orchId, { by: runner.id, notice: { type: 'outside', folder: event.top, files: shown(files), count: files.length } });
        }
        const list = await all(), byHolder = new Map();
        for (const item of files) {
          const other = list.find(claim => !(claim.runnerId === runner.id && claim.orchId === member.orchId) && covers(claim, item));
          if (other) byHolder.set(other.runnerId, { claim: other, files: [...(byHolder.get(other.runnerId)?.files ?? []), item] });
        }
        for (const { claim, files: hit } of byHolder.values()) {
          const who = await holder(claim);
          lines.push(`changed ${hit.length} file${hit.length === 1 ? '' : 's'} that ${describe(who)} holds a claim on (${shown(hit).join(', ')}${hit.length > CLAIMS.named ? ', …' : ''}). The user was told. Check both runners' work for a conflict before either goes on.`);
          await host.notice(member.orchId, { by: runner.id, notice: { type: 'claimed', folder: event.top, files: shown(hit), count: hit.length, holder: who.runner, ...(claim.orchId !== member.orchId && who.orchestrator && { orchestrator: who.orchestrator }) } });
        }
        if (lines.length) host.note(member.orchId, `${runner.id}\0files`, `${name} ${lines.join(' It also ')}`);
      })().catch(() => {});
    }
  };

  const list = { type: 'array', items: { type: 'string' }, description: 'Files or folders inside your working folder, relative to it ("." is all of it; a folder covers everything in it).' };
  defineTool({ name: 'claim', roles: ['runner'],
    description: `Claim the files or folders you are about to edit, so no other runner edits them at the same time. Do it before the first edit in a folder other chats share (a runner in its own git worktree shares nothing and needs no claim). Up to ${CLAIMS.perCall} paths a call; a folder covers everything in it, so claim the area you work in rather than every file. The answer lists what is now yours ("claimed") and what another runner holds ("held", with its chat). note: a few words on what you do there.`,
    inputSchema: { type: 'object', properties: { paths: list, note: { type: 'string' } }, required: ['paths'], additionalProperties: false },
    run: (caller, args) => api.claim(caller, args) });
  defineTool({ name: 'release', roles: ['runner'],
    description: 'Give up claims you no longer need: the paths you name (as you claimed them), or all of yours when you name none.',
    inputSchema: { type: 'object', properties: { paths: list }, additionalProperties: false },
    run: (caller, args) => api.release(caller, args) });
  defineTool({ name: 'claims_list', roles: ['orchestrator'], annotations: { readOnlyHint: true },
    description: 'The claim table: which runner holds which files or folders, your runners\' and other orchestrators\'. Look here before you start two runners in the same folder, and when a runner reports that something is held.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: caller => api.list(caller.orch) });
  defineTool({ name: 'claims_release', roles: ['orchestrator'],
    description: 'Take back claims of your own runners: one claim (claim: its id from claims_list) or everything a runner holds (runner: its id). Use it for a runner that is stuck or that forgot to release; a claim of another orchestrator\'s runner is not yours to release.',
    inputSchema: { type: 'object', properties: { claim: { type: 'string' }, runner: { type: 'string' } }, additionalProperties: false },
    run: (caller, args) => api.releaseBy(caller.orch, args) });
  return api;
}

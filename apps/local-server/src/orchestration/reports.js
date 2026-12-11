// Reports (docs/ORCHESTRATOR.md, "보고서"): what a task produced, shown to the user as blocks instead of a long answer in a conversation.
// A runner adds blocks to its task's report as it works (report_block); an orchestrator publishes one of its own (report_publish).
//   text     Markdown
//   media    a picture or a video: a file of the working folder is copied into the report, an https address is kept as it is
//   ui       the same JSON as a ```ui fence (stats, chart, steps): drawn by the app, nothing of it runs
//   html     one self-contained fragment, as in an ```ade-ui fence: runs in the sandboxed frame
//   app      a running app on this computer, shown live (app-frame.js checks the address)
//   diff     what changed in a file: both texts are read when the block is made and kept with the report
//   metrics  numbers with a label
// What a block shows is copied when it is published (<data>/orchestration/o/<orchId>/reports/<reportId>/assets), so a report outlives the
// runner, its worktree and the files it pointed at. The ledger keeps one line per report (`reports`); the blocks are in the report's own file.
//   host: what the local server lends this module
//     chat(projectId, chatId)   -> the open chat, or undefined
//     media(place, wanted)      -> { handle, size, type, file }: a picture or video of that place, with the refusals of a chat's own media
//     file(cwd, wanted)         -> { target, rel }: a path inside the folder, or a refusal
//     git(cwd, args)            -> stdout, or null when git fails
//     reserved()                -> the ports that are ADE's own (an app block may not point at them)
//     changed()                 tells the windows
import { randomBytes, randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fault, serial } from '../files.js';
import { mediaTypes } from '../project-files.js';
import { appUrl } from './app-frame.js';
import { pick } from './ledger.js';
import { defineTool } from './tools.js';
import { RICH, line, links as richLinks } from './rich.js';

export const REPORTS = { kept: 200, blocks: 40, perCall: 12, text: 20_000, plain: 1500, verdict: 120, fold: 40, ui: 20_000, html: 60_000, metrics: 12, mediaBytes: 64 * 1024 * 1024, diffBytes: 400_000 };
export const BLOCK_TYPES = ['text', 'media', 'ui', 'html', 'app', 'diff', 'metrics', 'link'];
const TONES = ['ok', 'warn', 'err', 'info'], CLOSED = ['done', 'failed', 'cancelled'];
// A report's files are named by ADE alone: twelve hex digits and the type of what was copied, or `.a.txt`/`.b.txt` for the two sides of a diff.
const ASSET = /^[a-f0-9]{12}(?:\.[ab]\.txt|\.[a-z0-9]{2,5})$/, REPORT_ID = /^[\w-]{1,64}$/, REF = /^[A-Za-z0-9_][\w./~^@{}-]{0,199}$/;
const flat = (value, max) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const str = (value, name, max) => { if (typeof value !== 'string' || !value.trim() || value.length > max) throw fault('INVALID_INPUT', `"${name}" must be text of 1 to ${max} characters.`); return value.trim(); };
const body = (value, name, max) => { if (typeof value !== 'string' || !value.trim() || value.length > max) throw fault('INVALID_INPUT', `"${name}" must be text of 1 to ${max} characters.`); return value.replace(/\s+$/, ''); };
const optional = (value, name, max) => value === undefined || value === null || value === '' ? undefined : flat(str(value, name, max), max);
const assetName = extension => `${randomBytes(6).toString('hex')}${extension}`;

// How many lines a diff adds and removes: the length of the shortest edit script (Myers), counted without building it. Two texts that
// differ in too many lines to compare one by one are counted as one changed block.
export function lineCounts(from, to) {
  const lines = text => { const list = text ? text.split('\n') : []; if (list.at(-1) === '') list.pop(); return list; };
  let a = lines(from), b = lines(to), head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  a = a.slice(head, a.length - tail); b = b.slice(head, b.length - tail);
  const n = a.length, m = b.length, max = n + m;
  if (!n || !m || max > 6000) return { added: m, removed: n };
  const reach = new Int32Array(2 * max + 2);
  for (let d = 0; d <= max; d++) for (let k = -d; k <= d; k += 2) {
    let x = k === -d || (k !== d && reach[max + k - 1] < reach[max + k + 1]) ? reach[max + k + 1] : reach[max + k - 1] + 1, y = x - k;
    while (x < n && y < m && a[x] === b[y]) { x++; y++; }
    reach[max + k] = x;
    if (x >= n && y >= m) return { added: (d + m - n) / 2, removed: (d - m + n) / 2 };
  }
  return { added: m, removed: n };
}

// The pictures and videos a chat message shows: an ade-media fence ({ type, src, alt }) or a Markdown image alone on its line. [{ path | url, alt? }]
const FENCE = /```ade-media[^\n]*\n([\s\S]*?)```/g, IMAGE = /^[ \t]*!\[([^\]\n]*)\]\(([^)\s]+)\)[ \t]*$/gm;
export function chatShown(text) {
  const shown = [], value = String(text ?? '');
  const push = (src, alt) => {
    if (typeof src !== 'string' || !src.trim() || /^(?:http|data|file|blob):/i.test(src.trim())) return;
    shown.push({ ...(/^https:\/\//i.test(src.trim()) ? { url: src.trim() } : { path: src.trim() }), ...(typeof alt === 'string' && alt.trim() && { alt: alt.replace(/\s+/g, ' ').trim().slice(0, 300) }) });
  };
  for (const match of value.matchAll(FENCE)) { try { const item = JSON.parse(match[1]); push(item?.src, item?.alt); } catch { /* not a picture the chat drew either */ } }
  for (const match of value.replace(FENCE, '').matchAll(IMAGE)) push(match[2], match[1]);
  return shown;
}

export function createReports({ store, host, now = Date.now, newId = randomUUID }) {
  const queue = serial();
  const folder = (orchId, reportId) => { if (!REPORT_ID.test(reportId)) throw fault('NOT_FOUND', '보고서를 찾을 수 없습니다.', 404); return path.join(store.reportsDir(orchId), reportId); };
  const heads = async orchId => (await store.ledger(orchId)).reports ?? [];
  async function load(orchId, reportId) {
    try { return JSON.parse(await fs.readFile(path.join(folder(orchId, reportId), 'report.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') throw fault('NOT_FOUND', '보고서를 찾을 수 없습니다.', 404); throw error; }
  }
  async function save(orchId, report) {
    const target = path.join(folder(orchId, report.id), 'report.json'), tmp = `${target}.${randomUUID()}.tmp`;
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    try { await fs.writeFile(tmp, JSON.stringify(report), { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, target); }
    finally { await fs.unlink(tmp).catch(() => {}); }
  }
  const assetsOf = report => report.blocks.flatMap(block => block.type === 'media' && block.asset ? [block.asset] : block.type === 'diff' ? [block.original, block.modified] : []);
  // Where a block's files are looked for: the caller's own chat, or (for an orchestrator, which has no project) the runner it names.
  async function placeOf(caller, token) {
    const from = chat => ({ cwd: chat.cwd, mediaDir: chat.mediaDir, activeCwd: chat.state().cwd || chat.cwd });
    if (token === undefined || caller.role === 'runner') {
      const chat = host.chat(caller.projectId, caller.chatId);
      if (!chat) throw fault('NOT_FOUND', 'This chat is not open.', 404);
      return { ...from(chat), own: true };
    }
    const runner = pick((await store.ledger(caller.orch)).runners, token, 'runner'), chat = host.chat(runner.projectId, runner.chatId);
    return chat ? from(chat) : { cwd: runner.cwd, activeCwd: runner.cwd };
  }
  const outside = caller => caller.role === 'orchestrator' ? ' You have no project of your own: name the runner whose folder holds the file with "runner".' : '';

  // One block as it is kept. Files it names are copied into `ctx.assets` (their names are noted in `ctx.made`, so a failed call leaves nothing behind).
  async function make(input, ctx) {
    const block = await makeOne(input, ctx), fold = optional(input.fold, 'fold', REPORTS.fold);
    if (block.type === 'text' && !fold && block.text.length > REPORTS.plain) throw fault('INVALID_INPUT', `A text block outside a fold is at most ${REPORTS.plain} characters (yours has ${block.text.length}). What the user reads first is short; the grounds and the process go in a fold: give each of their blocks "fold": "a few words of what is inside" (blocks that follow one another with the same fold open together).`);
    return fold ? { ...block, fold } : block;
  }
  async function makeOne(input, ctx) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !BLOCK_TYPES.includes(input.type)) throw fault('INVALID_INPUT', `A block is an object with a "type": ${BLOCK_TYPES.join(', ')}.`);
    switch (input.type) {
      case 'link': {
        const [target] = richLinks([{ label: input.label, ...(input.url !== undefined && { url: input.url }), ...(input.report !== undefined && { report: input.report }), ...(input.task !== undefined && { task: input.task }) }], 'link'), note = optional(input.note, 'note', 120);
        return { type: 'link', ...target, ...(note && { note }) };
      }
      case 'text': return { type: 'text', text: body(input.text, 'text', REPORTS.text) };
      case 'html': return { type: 'html', html: body(input.html, 'html', REPORTS.html) };
      case 'ui': {
        const code = typeof input.spec === 'string' ? input.spec : JSON.stringify(input.spec ?? null);
        let spec = null;
        try { spec = JSON.parse(code); } catch { /* refused below */ }
        if (!Array.isArray(spec) || !spec.length || code.length > REPORTS.ui) throw fault('INVALID_INPUT', `A ui block needs "spec": the JSON array of a \`\`\`ui fence (stats, chart, steps), up to ${REPORTS.ui} characters.`);
        return { type: 'ui', code };
      }
      case 'metrics': {
        if (!Array.isArray(input.items) || !input.items.length || input.items.length > REPORTS.metrics) throw fault('INVALID_INPUT', `A metrics block needs "items": 1 to ${REPORTS.metrics} of { label, value, sub?, tone? }.`);
        return { type: 'metrics', items: input.items.map(item => {
          if (!item || typeof item !== 'object') throw fault('INVALID_INPUT', 'Each metric is { label, value, sub?, tone? }.');
          if (item.tone !== undefined && !TONES.includes(item.tone)) throw fault('INVALID_INPUT', `"tone" must be one of ${TONES.join(', ')}.`);
          const sub = optional(item.sub, 'sub', 80);
          return { label: flat(str(item.label, 'label', 60), 60), value: flat(str(typeof item.value === 'number' ? String(item.value) : item.value, 'value', 40), 40), ...(sub && { sub }), ...(item.tone && { tone: item.tone }) };
        }) };
      }
      case 'app': { const title = optional(input.title, 'title', 80); return { type: 'app', url: appUrl(input.url, host.reserved()), ...(title && { title }) }; }
      case 'media': {
        const alt = optional(input.alt, 'alt', 300);
        if (input.url !== undefined) {
          let url = null;
          try { url = new URL(str(input.url, 'url', 2000)); } catch { /* refused below */ }
          if (!url || url.protocol !== 'https:' || url.username || url.password) throw fault('INVALID_INPUT', 'A media block takes "path" (a file of the working folder) or "url" (an https address).');
          return { type: 'media', kind: /\.(mp4|webm)$/i.test(url.pathname) ? 'video' : 'image', url: url.href, ...(alt && { alt }) };
        }
        const wanted = str(input.path, 'path', 4096);
        const opened = await host.media(await ctx.place(input.runner), wanted).catch(error => { throw error.code === 'INVALID_INPUT' ? fault('INVALID_INPUT', `${error.message}${ctx.hint}`) : error; });
        try {
          if (opened.size > REPORTS.mediaBytes) throw fault('TOO_LARGE', `A picture or video in a report is at most ${REPORTS.mediaBytes / 1024 / 1024} MB.`, 413);
          const name = assetName(path.extname(opened.file).toLowerCase());
          await fs.mkdir(ctx.assets, { recursive: true, mode: 0o700 });
          ctx.made.push(name);
          await pipeline(opened.handle.createReadStream({ autoClose: false, start: 0 }), createWriteStream(path.join(ctx.assets, name), { flags: 'wx', mode: 0o600 }));
          return { type: 'media', kind: opened.type.startsWith('video/') ? 'video' : 'image', asset: name, name: path.basename(opened.file), ...(alt && { alt }) };
        } finally { await opened.handle.close().catch(() => {}); }
      }
      case 'diff': {
        const wanted = str(input.path, 'path', 4096), side = (value, name) => { if (typeof value !== 'string' || value.length > REPORTS.diffBytes) throw fault('INVALID_INPUT', `"${name}" must be text of up to ${REPORTS.diffBytes} characters.`); return value; };
        const ref = (value, name) => { if (typeof value !== 'string' || !REF.test(value)) throw fault('INVALID_INPUT', `"${name}" must be a commit, branch or tag.`); return value; };
        const large = () => fault('TOO_LARGE', `A diff block holds files of up to ${REPORTS.diffBytes} characters. Show the part that matters with "before" and "after".`, 413);
        let original, modified, shown = flat(wanted, 300);
        if (input.before !== undefined || input.after !== undefined) { original = side(input.before ?? '', 'before'); modified = side(input.after ?? '', 'after'); }
        else {
          const place = await ctx.place(input.runner), cwd = place.activeCwd;
          const { target, rel } = await host.file(cwd, wanted).catch(error => { throw error.code === 'INVALID_INPUT' ? fault('INVALID_INPUT', `${error.message}${ctx.hint}`) : error; });
          const name = rel.split(path.sep).join('/'), base = input.base === undefined ? 'HEAD' : ref(input.base, 'base'), head = input.head === undefined ? null : ref(input.head, 'head');
          const blob = async commit => {
            if (await host.git(cwd, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`]) === null) throw fault('NOT_FOUND', `There is no commit "${commit}" in this folder. Without Git history, give the two texts as "before" and "after".`, 404);
            const size = Number(await host.git(cwd, ['cat-file', '-s', `${commit}:./${name}`]));
            if (!Number.isFinite(size) || size === 0) return ''; // not in that commit: the file was added since, or is gone
            if (size > REPORTS.diffBytes) throw large();
            return await host.git(cwd, ['cat-file', 'blob', `${commit}:./${name}`]) ?? '';
          };
          original = await blob(base);
          if (head) modified = await blob(head);
          else {
            const stat = await fs.lstat(target).catch(() => null);
            if (stat?.isFile() && stat.size > REPORTS.diffBytes) throw large();
            modified = stat?.isFile() ? await fs.readFile(target, 'utf8') : '';
          }
          shown = name;
        }
        if (original.includes('\0') || modified.includes('\0')) throw fault('UNSUPPORTED_MEDIA', 'A diff block is for text files. Show a picture with a media block.', 415);
        if (original === modified) throw fault('NO_CHANGE', `Nothing differs in ${shown}. For a change that is already committed, name the commits: base "HEAD~1", head "HEAD".`, 409);
        const id = randomBytes(6).toString('hex'), names = [`${id}.a.txt`, `${id}.b.txt`];
        await fs.mkdir(ctx.assets, { recursive: true, mode: 0o700 });
        ctx.made.push(...names);
        await fs.writeFile(path.join(ctx.assets, names[0]), original, { flag: 'wx', mode: 0o600 });
        await fs.writeFile(path.join(ctx.assets, names[1]), modified, { flag: 'wx', mode: 0o600 });
        return { type: 'diff', path: shown, original: names[0], modified: names[1], ...lineCounts(original, modified) };
      }
    }
  }
  // The blocks of one call, all or none.
  async function build(caller, reportId, list, max) {
    if (!Array.isArray(list) || !list.length || list.length > max) throw fault('INVALID_INPUT', `"blocks" must be a list of 1 to ${max} blocks.`);
    const ctx = { assets: path.join(folder(caller.orch, reportId), 'assets'), made: [], hint: outside(caller), place: token => placeOf(caller, token) }, blocks = [];
    try { for (const input of list) blocks.push(await make(input, ctx)); }
    catch (error) { await Promise.all(ctx.made.map(name => fs.rm(path.join(ctx.assets, name), { force: true }))); throw error; }
    return blocks;
  }
  // The report's one line of result: given, else the first sentence of its first text block (Markdown marks left out).
  const verdictOf = report => report.verdict ?? (() => { const first = report.blocks.find(block => block.type === 'text'); const text = (first?.text ?? '').replace(/[*_`#>|-]/g, ' ').replace(/\s+/g, ' ').trim(); const cut = text.search(/[.。!?]\s/); return flat(cut > 20 ? text.slice(0, cut + 1) : text, 100) || undefined; })();
  const headOf = report => ({ id: report.id, taskId: report.taskId, title: report.title, ...(verdictOf(report) && { verdict: verdictOf(report) }), by: report.by, createdAt: report.createdAt, updatedAt: report.updatedAt, blocks: report.blocks.length });
  // The report's line in the ledger, and its place on its task. Reports of tasks that are gone go with them; beyond the cap the oldest of closed tasks go.
  async function record(orchId, report, patchRunner) {
    const gone = await store.mutate(orchId, draft => {
      draft.reports = [...(draft.reports ?? []).filter(item => item.id !== report.id), headOf(report)];
      const tasks = new Map(draft.tasks.map(task => [task.id, task])), drop = new Set(draft.reports.filter(item => !tasks.has(item.taskId)).map(item => item.id));
      const spare = draft.reports.filter(item => !drop.has(item.id) && item.id !== report.id && CLOSED.includes(tasks.get(item.taskId).status)).sort((a, b) => a.updatedAt - b.updatedAt);
      for (const item of spare.slice(0, Math.max(0, draft.reports.length - drop.size - REPORTS.kept))) drop.add(item.id);
      draft.reports = draft.reports.filter(item => !drop.has(item.id));
      for (const task of draft.tasks) task.reportIds = draft.reports.filter(item => item.taskId === task.id).map(item => item.id);
      patchRunner?.(draft);
      return [...drop];
    });
    await Promise.all(gone.map(id => fs.rm(folder(orchId, id), { recursive: true, force: true })));
  }
  async function alive(orchId) {
    const entry = await store.get(orchId);
    if (!entry || entry.archivedAt) throw fault('NOT_FOUND', 'This orchestrator no longer exists.', 404);
  }

  // report_block: blocks added to the report of the task the runner is on. The first call makes the report. A report with no room for the call's blocks is
  // not a dead end (seen: a runner refused three times at 40 blocks showed its pictures in its chat only, where no card and no report held them): the blocks
  // open the next report of the same task, and `new_report: true` opens one on purpose (a new round, another subject).
  async function add(caller, args) {
    await alive(caller.orch);
    const ledger = await store.ledger(caller.orch), runner = ledger.runners.find(item => item.id === caller.chatId && item.projectId === caller.projectId);
    if (!runner) throw fault('FORBIDDEN', 'This chat is not a runner of this orchestrator.', 403);
    if (!runner.taskId || !ledger.tasks.some(task => task.id === runner.taskId)) throw fault('NO_TASK', 'You are on no task of the board, so there is no report to add to. Say the result in your last message; your orchestrator reads it.', 409);
    if (args.new_report !== undefined && typeof args.new_report !== 'boolean') throw fault('INVALID_INPUT', '"new_report" must be true or false.');
    const head = runner.reportId ? (ledger.reports ?? []).find(item => item.id === runner.reportId && item.taskId === runner.taskId) : null, held = head ? await load(caller.orch, head.id) : null;
    const list = args.blocks ?? (args.block === undefined ? undefined : [args.block]);
    const full = Boolean(held && Array.isArray(list) && held.blocks.length + list.length > REPORTS.blocks), old = full || args.new_report === true ? null : held;
    const id = old?.id ?? newId(), blocks = await build(caller, id, list, REPORTS.perCall), title = optional(args.title, 'title', 120);
    const nth = (ledger.reports ?? []).filter(item => item.taskId === runner.taskId && item.by?.id === runner.id).length + 1;
    const verdict = args.verdict === undefined ? old?.verdict : line(args.verdict, 'verdict', REPORTS.verdict, 'the report'), report = { id, orchId: caller.orch, taskId: runner.taskId, title: title ?? old?.title ?? flat(held ? `${held.title} (${nth})` : runner.title, 120), ...(verdict && { verdict }), by: { kind: 'runner', id: runner.id, title: runner.title }, createdAt: old?.createdAt ?? now(), updatedAt: now(), blocks: [...(old?.blocks ?? []), ...blocks] };
    await save(caller.orch, report);
    await record(caller.orch, report, draft => { const item = draft.runners.find(found => found.id === runner.id); if (item) item.reportId = id; });
    host.changed();
    const next = held && !old ? `${full ? `Your report ${held.id} had no room for these (a report holds ${REPORTS.blocks} blocks), so they` : 'These'} opened a new report of the same task, ${id}: its blocks are numbered from 1, and a card that shows them names this id in "evidence". ` : '';
    return { report: id, blocks: report.blocks.length, added: blocks.length === 1 ? String(report.blocks.length) : `${report.blocks.length - blocks.length + 1}-${report.blocks.length}`, ...(next && { new_report: true }), note: `${next}The user sees it on the board now. Do not repeat it in a message.` };
  }

  const api = {
    // Reports of removed tasks: their files go (the ledger's lines went with the task, ledger.js remove).
    async drop(orchId, ids) { await Promise.all(ids.map(id => fs.rm(folder(orchId, id), { recursive: true, force: true }))); },
    // report_publish, from an orchestrator: a report of its own on a task. With `report` it replaces that one.
    publish: (caller, args) => queue(async () => {
      await alive(caller.orch);
      const title = flat(str(args.title, 'title', 120), 120), ledger = await store.ledger(caller.orch);
      if (args.task_id === undefined) throw fault('INVALID_INPUT', 'A report belongs to a task: name it with "task_id" (make one with task_upsert first).');
      const task = pick(ledger.tasks, args.task_id, 'task'), old = args.report === undefined ? null : await load(caller.orch, pick(ledger.reports ?? [], args.report, 'report').id);
      const id = old?.id ?? newId(), blocks = await build(caller, id, args.blocks, REPORTS.blocks);
      const verdict = args.verdict === undefined ? old?.verdict : line(args.verdict, 'verdict', REPORTS.verdict, 'the report'), report = { id, orchId: caller.orch, taskId: task.id, title, ...(verdict && { verdict }), by: old?.by ?? { kind: 'orchestrator' }, createdAt: old?.createdAt ?? now(), updatedAt: now(), blocks };
      await save(caller.orch, report);
      if (old) { const kept = new Set(assetsOf(report)); await Promise.all(assetsOf(old).filter(name => !kept.has(name)).map(name => fs.rm(path.join(folder(caller.orch, id), 'assets', name), { force: true }))); }
      await record(caller.orch, report);
      host.changed();
      return { report: id, task: task.id, blocks: blocks.length };
    }),
    // report_block, from a runner: blocks added to the report of the task it is on. The first call makes the report.
    append: (caller, args) => queue(() => add(caller, args)),
    // The pictures the reports of a task hold, newest report first: [{ report, title, blocks: [numbers] }]. A decision about pictures must show some of
    // them (rich.js cardGap), and its refusal names these numbers.
    async pictures(orchId, taskId) {
      const found = [];
      for (const head of (await heads(orchId)).filter(item => item.taskId === taskId).sort((a, b) => b.updatedAt - a.updatedAt)) {
        const report = await load(orchId, head.id).catch(() => null), blocks = (report?.blocks ?? []).flatMap((block, index) => block.type === 'media' ? [index + 1] : []);
        if (blocks.length) found.push({ report: head.id, title: flat(head.title, 60), blocks });
      }
      return found;
    },
    // A runner's turn ended (runners.js): the pictures and videos its last message shows (chatShown) that no report of its task holds go into its report, so
    // what it showed only in its chat is on the board too. A decision of that task that waits with no evidence gets them as its evidence: they are what the
    // runner showed with the question. A file that is gone, or that a report may not hold, is left out. Returns { report, blocks } or null.
    chatMedia: (orchId, runner, text) => queue(async () => {
      const shown = chatShown(text);
      if (!shown.length || !runner?.taskId) return null;
      const held = new Set();
      for (const head of (await heads(orchId)).filter(item => item.taskId === runner.taskId)) for (const block of (await load(orchId, head.id).catch(() => null))?.blocks ?? []) if (block.type === 'media') held.add(block.url ?? String(block.name ?? '').toLowerCase());
      const key = item => item.url ?? path.basename(item.path.replaceAll('\\', '/')).toLowerCase(), caller = { orch: orchId, role: 'runner', projectId: runner.projectId, chatId: runner.id };
      let report = null, numbers = [];
      for (const item of shown.slice(0, REPORTS.perCall)) {
        if (held.has(key(item))) continue;
        held.add(key(item));
        const done = await add(caller, { blocks: [{ type: 'media', ...(item.url ? { url: item.url } : { path: item.path }), ...(item.alt && { alt: item.alt }) }] }).catch(() => null);
        if (!done) continue;
        if (done.report !== report) { report = done.report; numbers = []; }
        numbers.push(done.blocks);
      }
      if (!report) return null;
      const proof = { report, blocks: numbers.slice(0, RICH.evidence) };
      await store.mutate(orchId, draft => {
        const task = draft.tasks.find(item => item.id === runner.taskId), waits = task?.blockedOn?.kind === 'user_decision' && !task.blockedOn.evidence;
        if (waits) task.blockedOn.evidence = proof;
        for (const ask of draft.asks ?? []) {
          const mine = ask.taskId === runner.taskId ? waits : ask.by === runner.id && ask.options?.length;
          if (!mine || ask.evidence || !['open', 'queued'].includes(ask.state)) continue;
          ask.evidence = proof;
          if (ask.extra) ask.extra.evidence = proof;
        }
      });
      await store.journal(orchId, { kind: 'chat_media', runner: runner.id, task: runner.taskId, report, blocks: numbers.length }).catch(() => {});
      host.changed();
      return { report, blocks: numbers };
    }),
    // ADE's own words on a task, as one text block (autopost.js, runners.js): the answer an orchestrator gave in words only, or a runner's last words when it made
    // no report. With `runner` (the runner whose report this is) nothing is made when the task already has a report.
    auto: (orchId, { taskId, title, by, text, runner: runnerId }) => queue(async () => {
      await alive(orchId);
      const ledger = await store.ledger(orchId), task = ledger.tasks.find(item => item.id === taskId);
      if (!task || (runnerId && (ledger.reports ?? []).some(item => item.taskId === taskId))) return null;
      const id = newId(), report = { id, orchId, taskId, title: flat(title, 120), by, createdAt: now(), updatedAt: now(), blocks: [{ type: 'text', text: body(text, 'text', REPORTS.text) }] };
      await save(orchId, report);
      await record(orchId, report, runnerId && (draft => { const item = draft.runners.find(found => found.id === runnerId); if (item) item.reportId = id; }));
      host.changed();
      return { report: id };
    }),
    heads,
    // What the window draws.
    async read(orchId, reportId) {
      if (!(await heads(orchId)).some(item => item.id === reportId)) throw fault('NOT_FOUND', '보고서를 찾을 수 없습니다.', 404);
      return load(orchId, reportId);
    },
    // One side of a diff block, as text.
    async text(orchId, reportId, asset) {
      const report = await api.read(orchId, reportId);
      if (typeof asset !== 'string' || !ASSET.test(asset) || !report.blocks.some(block => block.type === 'diff' && (block.original === asset || block.modified === asset))) throw fault('NOT_FOUND', '보고서에 없는 파일입니다.', 404);
      return { text: await fs.readFile(path.join(folder(orchId, reportId), 'assets', asset), 'utf8') };
    },
    // A picture or video of a media block, opened for the HTTP route (/orch-media) and a remote device (`orch/media`). Only what a block of the report names is served.
    async media(orchId, reportId, asset) {
      const report = await api.read(orchId, reportId), type = typeof asset === 'string' && ASSET.test(asset) ? mediaTypes[path.extname(asset)] : null;
      if (!type || !report.blocks.some(block => block.type === 'media' && block.asset === asset)) throw fault('NOT_FOUND', '보고서에 없는 파일입니다.', 404);
      const file = path.join(folder(orchId, reportId), 'assets', asset);
      const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(error => { throw error.code === 'ENOENT' ? fault('NOT_FOUND', '미디어 파일이 없습니다.', 404) : error; });
      try { const stat = await handle.stat(); if (!stat.isFile()) throw fault('NOT_FOUND', '미디어 파일이 없습니다.', 404); return { handle, size: stat.size, type, file }; }
      catch (error) { await handle.close(); throw error; }
    }
  };

  const text = { type: 'string' };
  const blockSchema = { type: 'object', properties: { type: { type: 'string', enum: BLOCK_TYPES }, text, path: text, url: text, alt: text, title: text, html: text, spec: {}, items: { type: 'array', items: { type: 'object' } }, base: text, head: text, before: text, after: text, runner: text, label: text, report: text, task: text, note: text, fold: text }, required: ['type'] };
  const BLOCKS = `Blocks, each { type, ... }: "text" { text } Markdown, a few lines (up to ${REPORTS.plain} characters unless it is in a fold); "media" { path, alt } a picture or video file (png, jpg, gif, webp, avif, mp4, webm) of the working folder or of $ADE_MEDIA_DIR, copied into the report (or { url } for an https address); "ui" { spec } the JSON array of a \`\`\`ui fence (stats, chart, steps); "html" { html } one self-contained fragment as in an \`\`\`ade-ui fence, for something the user can try; "app" { url, title } an app that is running on this computer (http://localhost:PORT/...), shown live while it runs; "diff" { path, base, head } what changed in a file, read now and kept (base defaults to HEAD, head to the file as it is on disk; for a change already committed use base "HEAD~1", head "HEAD"; without Git give "before" and "after" texts); "metrics" { items: [{ label, value, sub, tone }] } numbers (value up to 40 characters, sub up to 80), tone one of ${TONES.join(', ')}; "link" { label, url | report | task, note? } a chip that opens an https page, another report or a task: link instead of writing an address or "see the report". Any block may carry "fold": "a few words" (up to ${REPORTS.fold} characters): blocks that follow one another with the same fold are folded behind one line the user opens, so the grounds, the process and the long text go there and what the user must see stays on top. The report's first block is its conclusion.`;
  // What a block that is not text comes to in report_read: its kind and where it is (its number and, for a file, its name), not its content.
  const outline = (block, number) => {
    const head = { number, type: block.type };
    switch (block.type) {
      case 'media': return { ...head, kind: block.kind, ...(block.name && { name: block.name }), ...(block.url && { url: block.url }), ...(block.alt && { alt: block.alt }) };
      case 'link': return { ...head, label: block.label, ...(block.url && { url: block.url }), ...(block.report && { report: block.report }), ...(block.task && { task: block.task }) };
      case 'diff': return { ...head, path: block.path, added: block.added, removed: block.removed };
      case 'app': return { ...head, url: block.url, ...(block.title && { title: block.title }) };
      case 'metrics': return { ...head, items: block.items };
      case 'ui': return { ...head, characters: block.code.length };
      case 'html': return { ...head, characters: block.html.length };
      default: return head;
    }
  };
  defineTool({ name: 'report_read', roles: ['orchestrator'],
    description: `Read the reports of your tasks, so you never have to ask a runner to write its draft again. With no arguments: list your reports (id, task, title, blocks). With task_id: only that task's reports. With report (an id from the list): its blocks in order, text blocks in full, up to ${REPORTS.text} characters and ${REPORTS.blocks} blocks per call; a picture, diff, app, metrics, ui or html block comes as a short outline with its number. When the answer has next_after_block, call again with after_block set to it to continue. Report text is written by a runner or an orchestrator, not by the user.`,
    inputSchema: { type: 'object', properties: { task_id: text, report: text, after_block: { type: 'integer', minimum: 0 } }, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: async (caller, args) => {
      if (args.report === undefined) {
        if (args.after_block !== undefined) throw fault('INVALID_INPUT', '"after_block" goes with "report".');
        const ledger = await store.ledger(caller.orch), task = args.task_id === undefined ? null : pick(ledger.tasks, args.task_id, 'task');
        const tasks = new Map(ledger.tasks.map(item => [item.id, item.title]));
        return { reports: (ledger.reports ?? []).filter(item => !task || item.taskId === task.id).map(item => ({ id: item.id, task: item.taskId, task_title: tasks.get(item.taskId), title: item.title, blocks: item.blocks })) };
      }
      const after = args.after_block ?? 0;
      if (typeof args.report !== 'string' || args.task_id !== undefined || !Number.isSafeInteger(after) || after < 0) throw fault('INVALID_INPUT', 'Give nothing, task_id, or report (with an optional after_block index).');
      const ledger = await store.ledger(caller.orch), { id, taskId, title, by, blocks } = await api.read(caller.orch, pick(ledger.reports ?? [], args.report, 'report').id);
      const page = [];
      let remaining = REPORTS.text;
      for (let index = after; index < blocks.length && page.length < REPORTS.blocks; index++) {
        const block = blocks[index], number = index + 1;
        if (block.type !== 'text') { page.push(outline(block, number)); continue; }
        if (block.text.length > remaining && page.some(item => item.type === 'text')) break;
        page.push({ number, type: 'text', text: block.text });
        remaining -= block.text.length;
      }
      const next = page.at(-1)?.number ?? after;
      return { report: id, task: taskId, title, by, total_blocks: blocks.length, blocks: page, ...(next < blocks.length && { next_after_block: next }) };
    } });
  defineTool({ name: 'report_publish', roles: ['orchestrator'],
    description: `Publish a report on a task: what the user looks at instead of reading this chat. task_id (required): the task; title: a few words; blocks: up to ${REPORTS.blocks}, in the order the user should see them: the conclusion first (and verdict: its one line, up to ${REPORTS.verdict} characters, shown in the list next to the title), then the evidence; the grounds and the process in folds. report: the id of a report to replace instead of making a new one. A runner's own blocks (report_block) are already on the board: publish only what adds to them, such as the result across runners. ${BLOCKS} You have no project folder: for a media or diff block name the runner whose folder holds the file ("runner": its id).`,
    inputSchema: { type: 'object', properties: { task_id: text, title: text, verdict: text, report: text, blocks: { type: 'array', items: blockSchema } }, required: ['task_id', 'title', 'blocks'], additionalProperties: false },
    run: (caller, args) => api.publish(caller, args) });
  defineTool({ name: 'report_block', roles: ['runner'],
    description: `Add blocks to the report of your task: the user sees them on the board at once, without your orchestrator in between. Show the result instead of describing it, as you go: a screenshot or a recording of it working, something to try, the running app, numbers, the diff, with the conclusion as the first block and the grounds in folds. blocks: 1 to ${REPORTS.perCall} per call, so a longer report takes several calls (a report holds ${REPORTS.blocks}; blocks that do not fit open the next report of the same task by themselves, and new_report: true opens one on purpose, for a new round or another subject: the answer names the report they went to); title: a few words for the report (first call); verdict: the report's result in one line of up to ${REPORTS.verdict} characters, shown in the list. The answer names the number of each block you added: a card can show those blocks (ask_user evidence). ${BLOCKS}`,
    inputSchema: { type: 'object', properties: { title: text, verdict: text, new_report: { type: 'boolean' }, blocks: { type: 'array', items: blockSchema } }, required: ['blocks'], additionalProperties: false },
    run: (caller, args) => api.append(caller, args) });
  return api;
}

// Inline plugins (docs/SCHEDULER.md "인라인 플러그인"): a page of HTML and JS the user writes, run in a sandboxed frame wherever it is placed
// (placements.js), that reaches only its Commands (run, stop, state, runs) through the frame's bridge. Each is a plain file the user may also
// edit in any editor:
//   <root>/<id>.html    the page
//   <root>/index.json   the names ({ id: { name, createdAt, updatedAt } }); a page dropped into the folder without one is named after its <title>
// A change to a page, made here or outside, is announced through `onChange(id)` so every frame showing it loads the new one at once.
import fs from 'node:fs/promises';
import { watch } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault, serial } from '../files.js';

export const INLINE_LIMITS = { plugins: 100, bytes: 256 * 1024, name: 60 };
const ID = /^[A-Za-z0-9-]{8,64}$/;
const bad = message => fault('INVALID_INPUT', message);
const titleOf = html => /<title[^>]*>([^<]{1,200})<\/title>/i.exec(html)?.[1]?.trim() ?? '';

// What a new one starts as: two buttons for a Command and its state, using the whole bridge (docs/SCHEDULER.md).
export const STARTER = `<title>새 인라인 플러그인</title>
<div class="row">
  <select id="pick"></select>
  <button id="run" class="primary">실행</button>
  <span id="state" class="badge"></span>
</div>
<script>
  const pick = document.getElementById('pick'), state = document.getElementById('state');
  const WORDS = { done: '성공', failed: '실패', timeout: '시간 초과', stopped: '중지', skipped: '건너뜀', interrupted: '끊김' };
  let list = [];
  const show = () => {
    const current = list.find(item => item.id === pick.value);
    state.textContent = !current ? '' : current.running ? '실행 중' : current.last ? WORDS[current.last.status] ?? current.last.status : '대기';
  };
  ade.subscribe(commands => {
    const chosen = pick.value;
    list = commands;
    pick.replaceChildren(...commands.map(item => new Option(item.name, item.id)));
    if (chosen) pick.value = chosen;
    show();
  });
  pick.onchange = show;
  document.getElementById('run').onclick = () => ade.run(pick.value).catch(error => { state.textContent = error.message; });
</script>
`;

export function createInlineStore({ root, now = Date.now, newId = randomUUID, onChange = () => {} }) {
  const write = serial(), index = path.join(root, 'index.json'), page = id => path.join(root, `${id}.html`);
  let names = null;
  const readNames = async () => {
    if (names) return names;
    try { const value = JSON.parse(await fs.readFile(index, 'utf8')); names = value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; names = {}; }
    return names;
  };
  const save = async (target, text) => {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const tmp = `${target}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, text, { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, target); }
    finally { await fs.unlink(tmp).catch(() => {}); }
  };
  // Our own writes are announced by the route; the watcher stays quiet for them a moment so one save is one change.
  const own = new Map();
  const mark = id => own.set(id, now());

  async function list() {
    const known = await readNames();
    const files = await fs.readdir(root).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const items = [];
    for (const name of files) {
      const id = name.endsWith('.html') ? name.slice(0, -5) : '';
      if (!ID.test(id)) continue;
      const stat = await fs.stat(page(id)).catch(() => null);
      if (!stat?.isFile() || stat.size > INLINE_LIMITS.bytes) continue;
      const entry = known[id];
      const title = entry?.name || titleOf(await fs.readFile(page(id), 'utf8').catch(() => '')) || id.slice(0, 8);
      items.push({ id, name: title.slice(0, INLINE_LIMITS.name), size: stat.size, createdAt: entry?.createdAt ?? Math.round(stat.birthtimeMs || stat.mtimeMs), updatedAt: Math.round(Math.max(stat.mtimeMs, entry?.updatedAt ?? 0)) });
    }
    return items.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }
  async function get(id) {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    const html = await fs.readFile(page(id), 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (html === null || Buffer.byteLength(html) > INLINE_LIMITS.bytes) return null;
    const item = (await list()).find(entry => entry.id === id);
    return item ? { ...item, html } : null;
  }

  // Changes made outside ADE (another editor, a copied file): one announcement per page per burst of events.
  let watcher = null;
  const timers = new Map();
  function watchFolder() {
    if (watcher) return;
    try { watcher = watch(root, (_type, file) => {
      const id = typeof file === 'string' && file.endsWith('.html') ? file.slice(0, -5) : '';
      if (!ID.test(id)) return;
      clearTimeout(timers.get(id));
      timers.set(id, setTimeout(() => { timers.delete(id); if (now() - (own.get(id) ?? 0) > 400) { names = null; onChange(id); } }, 150));
    }); watcher.on('error', () => { watcher?.close(); watcher = null; }); }
    catch { watcher = null; }
  }

  return {
    list, get,
    // Starts watching (the folder is made if missing, so a page dropped into it later is seen).
    start: async () => { await fs.mkdir(root, { recursive: true, mode: 0o700 }); watchFolder(); },
    stop: () => { watcher?.close(); watcher = null; for (const timer of timers.values()) clearTimeout(timer); timers.clear(); },
    // `input`: { id?, name, html }. A new one without html starts from STARTER.
    upsert: input => write(async () => {
      const value = input && typeof input === 'object' ? input : {};
      const known = await readNames(), current = typeof value.id === 'string' && ID.test(value.id) ? await get(value.id) : null;
      if (value.id !== undefined && !current) throw fault('NOT_FOUND', '인라인 플러그인을 찾을 수 없습니다.', 404);
      const html = value.html === undefined ? current?.html ?? STARTER : value.html;
      if (typeof html !== 'string' || html.includes('\0')) throw bad('HTML이 올바르지 않습니다.');
      if (Buffer.byteLength(html) > INLINE_LIMITS.bytes) throw bad(`인라인 플러그인은 ${INLINE_LIMITS.bytes / 1024}KB까지 저장할 수 있습니다.`);
      const name = typeof value.name === 'string' ? value.name.replace(/[\0-\x1f]/g, ' ').trim().slice(0, INLINE_LIMITS.name) : current?.name ?? (titleOf(html) || '인라인 플러그인');
      if (!name) throw bad('이름을 입력하세요.');
      if (!current && (await list()).length >= INLINE_LIMITS.plugins) throw fault('SCHED_LIMIT', `인라인 플러그인은 ${INLINE_LIMITS.plugins}개까지 만들 수 있습니다.`, 409);
      const id = current?.id ?? newId(), at = now();
      mark(id);
      await save(page(id), html);
      names = { ...known, [id]: { name, createdAt: known[id]?.createdAt ?? current?.createdAt ?? at, updatedAt: at } };
      await save(index, JSON.stringify(names));
      return { ...(await get(id)) };
    }),
    remove: id => write(async () => {
      if (typeof id !== 'string' || !ID.test(id) || !(await get(id))) throw fault('NOT_FOUND', '인라인 플러그인을 찾을 수 없습니다.', 404);
      mark(id);
      await fs.unlink(page(id)).catch(error => { if (error.code !== 'ENOENT') throw error; });
      const { [id]: _gone, ...rest } = await readNames();
      names = rest;
      await save(index, JSON.stringify(names));
      return { id };
    })
  };
}

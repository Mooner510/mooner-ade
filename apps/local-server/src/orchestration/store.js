// What ADE keeps about the orchestrators, in `<dataRoot>/orchestration/` (docs/ORCHESTRATOR.md). An orchestrator's memory lives here, not in its
// conversation: the conversation may be compacted or started over, the ledger stays.
//   index.json               the orchestrators: { id, chatId, title, agent, createdAt, order, archivedAt? }
//   home/<id>/               the folder an orchestrator's own chat runs in (empty: it works through its runners)
//   o/<id>/config.json       its own choices (settings.js orchConfig)
//   o/<id>/ledger.json       tasks, runners, questions to the user: what the board shows
//   o/<id>/journal.jsonl     append-only: decisions, costs, compactions, wake-ups
//   o/<id>/seen.json         what the user opened of its reports and finished tasks (seen.js)
// One process owns the folder, so what was read stays in memory; every write goes to a temporary file first and is renamed over the old one.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault, serial } from '../files.js';
import { LIMITS, ORCH_AGENTS, orchConfig, patchConfig } from './settings.js';

const ID = /^[A-Za-z0-9-]{8,64}$/;
const title = value => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
export const emptyLedger = () => ({ rev: 0, tasks: [], runners: [], asks: [], reports: [] });

// `onTitle(entry)`: an orchestrator's name changed. The name here is the only one: whatever renamed it (the list, its settings, orchestrator_rename,
// the chat's /rename or its tab, the automatic name), the chat that is its conversation then shows it too (index.js), so the agent bus and every screen read one value.
export function createOrchStore({ root, now = Date.now, newId = randomUUID, onTitle = () => {} }) {
  const write = serial(), cache = { index: null, configs: new Map(), ledgers: new Map(), seen: new Map() };
  // Called inside the write queue only.
  const loadSeen = async id => {
    if (cache.seen.has(id)) return cache.seen.get(id);
    const kept = await read(file('o', id, 'seen.json'), null);
    const value = kept && Number.isFinite(kept.since) ? { since: kept.since, reports: kept.reports ?? {}, tasks: kept.tasks ?? {} } : { since: now(), reports: {}, tasks: {} };
    if (!kept) await save(file('o', id, 'seen.json'), value);
    cache.seen.set(id, value);
    return value;
  };
  const file = (...parts) => path.join(root, ...parts);
  const read = async (target, fallback) => {
    try { return JSON.parse(await fs.readFile(target, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
  };
  const save = async (target, value) => {
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const tmp = `${target}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 }); await renameOver(tmp, target); }
    finally { await fs.unlink(tmp).catch(() => {}); }
  };
  // Windows refuses to rename over a file that something (a scanner, an indexer) has open for a moment: the mailbox and the journal write the ledger often
  // enough to meet that, so a few quick retries before giving up.
  const renameOver = async (from, to) => {
    for (let tries = 0; ; tries++) {
      try { return await fs.rename(from, to); }
      catch (error) { if (tries >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error; await new Promise(resolve => setTimeout(resolve, 20 * (tries + 1))); }
    }
  };
  const entry = item => item && typeof item === 'object' && ID.test(item.id ?? '') && ID.test(item.chatId ?? '') && ORCH_AGENTS.includes(item.agent)
    ? { id: item.id, chatId: item.chatId, title: title(item.title), agent: item.agent, createdAt: Number(item.createdAt) || 0, order: Number.isFinite(item.order) ? item.order : 0, ...(Number.isFinite(item.archivedAt) && { archivedAt: item.archivedAt }) } : null;
  const index = async () => cache.index ??= (await read(file('index.json'), [])).map(entry).filter(Boolean);
  const sorted = list => [...list].sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
  const need = async id => {
    const found = (await index()).find(item => item.id === id);
    if (!found) throw fault('NOT_FOUND', '오케스트레이터를 찾을 수 없습니다.', 404);
    return found;
  };
  const saveIndex = list => { cache.index = list; return save(file('index.json'), list); };

  return {
    root,
    homeRoot: file('home'),
    homeDir: id => file('home', id),
    // Where an orchestrator's reports are kept, one folder each (reports.js).
    reportsDir: id => file('o', id, 'reports'),
    list: async () => sorted(await index()),
    get: async id => (await index()).find(item => item.id === id) ?? null,
    // By the chat that is its conversation (a chat's record names its orchestrator; this is the other direction).
    byChat: async chatId => (await index()).find(item => item.chatId === chatId) ?? null,
    create: ({ title: name, agent = 'claude', config } = {}) => write(async () => {
      const list = await index();
      if (!ORCH_AGENTS.includes(agent)) throw fault('INVALID_INPUT', '오케스트레이터는 이 AI 에이전트로 만들 수 없습니다.');
      if (list.filter(item => !item.archivedAt).length >= LIMITS.orchestrators) throw fault('ORCH_LIMIT', `오케스트레이터는 최대 ${LIMITS.orchestrators}개까지 만들 수 있습니다.`);
      const made = { id: newId(), chatId: newId(), title: title(name) || `오케스트레이터 ${list.length + 1}`, agent, createdAt: now(), order: list.reduce((max, item) => Math.max(max, item.order), 0) + 1 };
      await fs.mkdir(file('home', made.id), { recursive: true, mode: 0o700 });
      const clean = orchConfig(config);
      await save(file('o', made.id, 'config.json'), clean); cache.configs.set(made.id, clean);
      await saveIndex([...list, made]);
      return made;
    }),
    update: (id, change) => write(async () => {
      const found = await need(id), next = { ...found };
      if (change.title !== undefined) { const name = title(change.title); if (!name) throw fault('INVALID_INPUT', '이름을 입력하세요.'); next.title = name; }
      if (change.order !== undefined) { if (!Number.isFinite(change.order)) throw fault('INVALID_INPUT', '잘못된 순서입니다.'); next.order = change.order; }
      if (change.archived !== undefined) {
        if (change.archived === true) next.archivedAt = found.archivedAt ?? now();
        else {
          if (found.archivedAt && (await index()).filter(item => !item.archivedAt).length >= LIMITS.orchestrators) throw fault('ORCH_LIMIT', `오케스트레이터는 최대 ${LIMITS.orchestrators}개까지 만들 수 있습니다.`);
          delete next.archivedAt;
        }
      }
      await saveIndex((await index()).map(item => item.id === id ? next : item));
      if (next.title !== found.title) { try { onTitle(next); } catch { /* the name is saved; showing it elsewhere is best effort */ } }
      return next;
    }),
    // The record and its ledger; the conversation itself is the caller's to remove (it is a chat of the home project).
    remove: id => write(async () => {
      const found = await need(id);
      await saveIndex((await index()).filter(item => item.id !== id));
      cache.configs.delete(id); cache.ledgers.delete(id);
      await fs.rm(file('o', id), { recursive: true, force: true });
      await fs.rm(file('scratch', id), { recursive: true, force: true }); // its scratch runners' folder (runners.js SCRATCH)
      await fs.rm(file('home', id), { recursive: true, force: true });
      return found;
    }),
    config: async id => { await need(id); if (!cache.configs.has(id)) cache.configs.set(id, orchConfig(await read(file('o', id, 'config.json'), {}))); return cache.configs.get(id); },
    setConfig: (id, patch) => write(async () => {
      await need(id);
      const current = cache.configs.get(id) ?? orchConfig(await read(file('o', id, 'config.json'), {})), next = patchConfig(current, patch);
      if (!next) throw fault('INVALID_INPUT', '설정 값이 올바르지 않습니다.');
      await save(file('o', id, 'config.json'), next); cache.configs.set(id, next);
      return next;
    }),
    ledger: async id => { await need(id); if (!cache.ledgers.has(id)) cache.ledgers.set(id, { ...emptyLedger(), ...await read(file('o', id, 'ledger.json'), {}) }); return cache.ledgers.get(id); },
    // `change(ledger)` edits a copy; what it returns is the caller's answer. A throw leaves the ledger as it was.
    mutate: (id, change) => write(async () => {
      await need(id);
      const current = cache.ledgers.get(id) ?? { ...emptyLedger(), ...await read(file('o', id, 'ledger.json'), {}) }, draft = structuredClone(current);
      const answer = await change(draft);
      draft.rev = current.rev + 1;
      await save(file('o', id, 'ledger.json'), draft); cache.ledgers.set(id, draft);
      return answer;
    }),
    // seen.js: made on first read, from now on (what was there before counts as seen). Read and changed in the write queue, so two marks sent at
    // once (a task and its report opened together) do not overwrite each other.
    seen: async id => {
      await need(id);
      return cache.seen.get(id) ?? write(() => loadSeen(id));
    },
    // change(seen) → the next seen, or the same object for no change; answers the seen kept.
    updateSeen: (id, change) => write(async () => {
      await need(id);
      const before = await loadSeen(id), next = await change(before);
      if (next !== before) { await save(file('o', id, 'seen.json'), next); cache.seen.set(id, next); }
      return next;
    }),
    journal: (id, record) => write(async () => {
      await need(id);
      await fs.mkdir(file('o', id), { recursive: true, mode: 0o700 });
      await fs.appendFile(file('o', id, 'journal.jsonl'), `${JSON.stringify({ at: now(), ...record })}\n`, { mode: 0o600 });
    }),
    readJournal: async (id, limit = 200) => {
      await need(id);
      const text = await fs.readFile(file('o', id, 'journal.jsonl'), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
      return text.split('\n').filter(Boolean).slice(-limit).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
    }
  };
}

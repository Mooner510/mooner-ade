// What the topic screens read besides the board (topics.ts): the topics' records from the server, which results the user has looked at, which
// picture a topic uses as its cover, and the pictures and videos of a topic's reports.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { Board, OrchState, Report, ReportBlock, ReportHead } from './store';
import type { InboxApi } from './Inbox';
import { boardOf } from './store';
import { keepsUnread, markTasksSeen, markTaskUnseen, useReadMap } from './report-read';
import { buildTopics, buildTurns, withTurns, type Topic, type TopicRecord } from './topics';

const RETRY_MS = 60_000;
// The topics' records: `orch/topics` answers `{ topics: TopicRecord[] }` (docs/plan/ORCH_CONTEXT_PACK_20261208.md: the topics' context layers). A server
// that has no such route says so once and is asked again after a minute: until then every task is a topic of its own (topics.ts buildTopics).
const missing = new Map<string, number>();
export function useTopicRecords(orchId: string | undefined, state: OrchState | null, enabled: boolean): TopicRecord[] {
  const [records, setRecords] = useState<{ orch: string; list: TopicRecord[] }>({ orch: '', list: [] }), turn = useRef(0), shown = useRef(0);
  useEffect(() => {
    if (!orchId || !enabled) return;
    if (Date.now() - (missing.get(orchId) ?? 0) < RETRY_MS) return;
    const mine = ++turn.current;
    void api<{ topics?: TopicRecord[] } | TopicRecord[]>('orch/topics', { id: orchId }).then(answer => {
      // The newest answer that came back wins, not only the answer to the newest question: while runners work the board changes every few seconds, and
      // dropping every answer a newer question overtook could leave the records never read.
      if (mine < shown.current) return;
      shown.current = mine;
      const list = Array.isArray(answer) ? answer : answer.topics ?? [];
      missing.delete(orchId);
      setRecords({ orch: orchId, list });
    // A failed read keeps what was read before: emptying the list turned every topic into its first task for a minute (its card titled by that task, and
    // the tasks it holds through its runners scattered as topics of their own).
    }, () => { if (mine >= shown.current) { missing.set(orchId, Date.now()); setRecords(previous => previous.orch === orchId ? previous : { orch: orchId, list: [] }); } });
  }, [orchId, state, enabled]);
  return records.orch === orchId ? records.list : [];
}

// ---- which results the user has looked at ----
// The server keeps it (orchestration/seen.js, the board's `unread`), so a result checked on one device is checked on every device and the phone. It used to be
// kept in each window's own storage (`ade.orch.seen.*`: a time per topic and the results checked one by one), so what the user checked on one device was
// all new again on the next. That record is now only what a server that sends no `unread` is read with, and what a window hands over once (`handOver`).
type Seen = { base: number; at: Record<string, number>; acked?: string[]; reopened?: string[] };
const seenKey = (orchId: string) => `ade.orch.seen.${orchId}`, handedKey = (orchId: string) => `ade.orch.seen.server.${orchId}`;
const readJson = <T,>(key: string, fallback: T): T => { try { const text = localStorage.getItem(key); return text ? JSON.parse(text) as T : fallback; } catch { return fallback; } };
const writeJson = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* a full or blocked storage only costs the memory of what was seen */ } };
// Whether this window had a record of its own before it was opened (a window never opened has no checks to hand over).
const hadRecord = new Map<string, boolean>();
export function useSeen(orchId: string | undefined) {
  const [seen, setSeen] = useState<Seen>({ base: Date.now(), at: {} }), read = useReadMap();
  useEffect(() => {
    if (!orchId) return;
    const known = readJson<Seen | null>(seenKey(orchId), null);
    if (!hadRecord.has(orchId)) hadRecord.set(orchId, Boolean(known));
    if (known) setSeen(known);
    else { const first = { base: Date.now(), at: {} }; writeJson(seenKey(orchId), first); setSeen(first); }
  }, [orchId]);
  const keeps = Boolean(orchId) && keepsUnread(orchId!);
  const change = useCallback((make: (previous: Seen) => Seen) => {
    if (!orchId) return;
    setSeen(previous => { const next = make(previous); writeJson(seenKey(orchId), next); return next; });
  }, [orchId]);
  // The results of one topic checked together ("모두 확인하고 치우기").
  const mark = useCallback((topicId: string, tasks: string[] = []) => {
    if (orchId && keepsUnread(orchId)) markTasksSeen(orchId, tasks);
    else change(previous => ({ ...previous, at: { ...previous.at, [topicId]: Date.now() } }));
  }, [orchId, change]);
  const ack = useCallback((taskId: string) => {
    if (orchId && keepsUnread(orchId)) markTasksSeen(orchId, [taskId]);
    else change(previous => ({ ...previous, acked: [...(previous.acked ?? []).filter(id => id !== taskId), taskId].slice(-200), reopened: (previous.reopened ?? []).filter(id => id !== taskId) }));
  }, [orchId, change]);
  // Back to the new ones: a checked result the user wants to look at again (nothing is deleted when one is checked).
  const unack = useCallback((taskId: string) => {
    if (orchId && keepsUnread(orchId)) markTaskUnseen(orchId, taskId);
    else change(previous => ({ ...previous, acked: (previous.acked ?? []).filter(id => id !== taskId), reopened: [...(previous.reopened ?? []).filter(id => id !== taskId), taskId].slice(-200) }));
  }, [orchId, change]);
  const acked = useMemo(() => new Set(seen.acked ?? []), [seen.acked]), reopened = useMemo(() => new Set(seen.reopened ?? []), [seen.reopened]);
  // The tasks the server counts as not looked at, as one set that changes only when its members do.
  const board = orchId ? boardOf(orchId) : undefined;
  const key = keeps && board ? (board.tasks ?? []).filter(task => read.task(orchId!, task.id)).map(task => task.id).join(',') : null;
  const unread = useMemo(() => key === null ? null : new Set(key ? key.split(',') : []), [key]);
  return { seen: seen.at, base: seen.base, acked, reopened, unread, mark, ack, unack };
}
// The first time a window meets a server that keeps what was looked at: what this window had checked is handed over (everything finished that its own
// record did not count as new is marked as looked at, and the results it had opened again are put back), so the first run after the change does not
// make old results new on the other devices. A window with no record of its own hands over nothing. Once per window and orchestrator.
function handOver(orchId: string, board: Board, records: TopicRecord[]) {
  if (localStorage.getItem(handedKey(orchId))) return;
  if (!hadRecord.has(orchId)) return; // the record is read by useSeen's effect first
  const stored = readJson<Seen | null>(seenKey(orchId), null);
  if (hadRecord.get(orchId) && stored) {
    const legacy = new Set(buildTopics(board, records, { seen: stored.at, base: stored.base, acked: new Set(stored.acked ?? []), reopened: new Set(stored.reopened ?? []) }).flatMap(topic => topic.fresh.map(task => task.id)));
    const finished = board.tasks.filter(task => (task.status === 'done' || task.status === 'failed') && !task.following);
    markTasksSeen(orchId, finished.filter(task => !legacy.has(task.id)).map(task => task.id));
    for (const id of stored.reopened ?? []) if (finished.some(task => task.id === id) && !(stored.acked ?? []).includes(id)) markTaskUnseen(orchId, id);
  }
  writeJson(handedKey(orchId), 1);
}

// ---- put off for later (나중에): the keys of what waits on the user (topics.ts Turn), kept in the window's storage ----
const laterKey = (orchId: string) => `ade.orch.later.${orchId}`;
export function useLater(orchId: string | undefined) {
  const [keys, setKeys] = useState<string[]>([]);
  useEffect(() => { setKeys(orchId ? readJson<string[]>(laterKey(orchId), []) : []); }, [orchId]);
  const put = useCallback((key: string, later: boolean) => {
    if (!orchId) return;
    setKeys(previous => { const next = later ? [...previous.filter(item => item !== key), key].slice(-200) : previous.filter(item => item !== key); writeJson(laterKey(orchId), next); return next; });
  }, [orchId]);
  const set = useMemo(() => new Set(keys), [keys]);
  return { set, put };
}
export type LaterApi = ReturnType<typeof useLater>;

// ---- the topics of the screen with what waits on the user placed inside them ----
export function useTopicScreen(board: Board | null, records: TopicRecord[], inbox: InboxApi, orchId: string | undefined) {
  const looked = useSeen(orchId), later = useLater(orchId);
  const asked = useMemo(() => {
    const out = new Map<string, number>();
    for (const ask of inbox.asks) if (ask.from.kind === 'runner') out.set(ask.from.id, (out.get(ask.from.id) ?? 0) + 1);
    for (const item of inbox.approvals) out.set(item.runner.id, (out.get(item.runner.id) ?? 0) + 1);
    return out;
  }, [inbox.asks, inbox.approvals]);
  // Until the records are read (or when reading them fails), the names and tasks the board carries stand in for them: a card is never titled by its first task.
  const known = useMemo(() => records.length || !board?.topics?.length ? records : board.topics.map(topic => ({ id: topic.id, title: topic.title, version: 0, understanding: '', taskIds: topic.taskIds })), [records, board?.topics]);
  const base = useMemo(() => buildTopics(board, known, { asks: asked, seen: looked.seen, base: looked.base, acked: looked.acked, reopened: looked.reopened, unread: looked.unread }), [board, known, asked, looked.seen, looked.base, looked.acked, looked.reopened, looked.unread]);
  const keeps = Boolean(board?.unread);
  useEffect(() => { if (orchId && board && board.id === orchId && keeps) handOver(orchId, board, known); }, [orchId, board, keeps, known]);
  const turns = useMemo(() => buildTurns(base,
    inbox.asks.map(ask => ({ id: ask.id, kind: ask.kind, runnerId: ask.from.kind === 'runner' ? ask.from.id : null, taskId: ask.taskId, topicId: ask.topicId, at: ask.at })),
    inbox.approvals.map(item => ({ id: item.approval.requestId, runnerId: item.runner.id, taskId: item.runner.taskId, topicId: item.runner.topicId })), later.set), [base, inbox.asks, inbox.approvals, later.set]);
  const topics = useMemo(() => withTurns(base, turns), [base, turns]);
  return { topics, turns, looked, later };
}

// ---- the picture a topic wears as its cover: the user's pick, else the newest ----
const coverKey = (orchId: string) => `ade.orch.cover.${orchId}`;
export function useCoverPin(orchId: string | undefined, topicId: string) {
  const [pins, setPins] = useState<Record<string, string>>({});
  useEffect(() => { if (orchId) setPins(readJson<Record<string, string>>(coverKey(orchId), {})); }, [orchId]);
  const pin = useCallback((mediaKey: string) => {
    if (!orchId) return;
    setPins(previous => { const next = { ...previous, [topicId]: mediaKey }; writeJson(coverKey(orchId), next); return next; });
  }, [orchId, topicId]);
  return { pinned: pins[topicId], pin };
}

// ---- the pictures and videos of a topic: the media blocks of the reports of its tasks ----
export type MediaItem = { key: string; kind: 'image' | 'video'; report: Report; head: ReportHead; by: string; at: number; auto: boolean };
const cache = new Map<string, Report>();
const MAX_REPORTS = 12;
export function useTopicMedia(orchId: string | undefined, board: Board | null, topic: Topic | undefined, enabled: boolean): MediaItem[] {
  const heads = useMemo(() => {
    if (!board || !topic) return [];
    const tasks = new Set(topic.subs.flatMap(sub => sub.task ? [sub.task.id] : []));
    return board.reports.filter(head => tasks.has(head.taskId) && head.blocks > 0).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_REPORTS);
  }, [board?.reports, topic?.subs]);
  const [reports, setReports] = useState<Report[]>([]);
  useEffect(() => {
    if (!orchId || !enabled) return;
    let live = true;
    void Promise.all(heads.map(async head => {
      const key = `${orchId}:${head.id}:${head.updatedAt}`, known = cache.get(key);
      if (known) return known;
      const report = await api<Report>('orch/report', { id: orchId, report: head.id });
      cache.set(key, report); if (cache.size > 60) cache.delete(cache.keys().next().value!);
      return report;
    }).map(read => read.catch(() => null))).then(list => { if (live) setReports(list.filter((report): report is Report => Boolean(report))); });
    return () => { live = false; };
  }, [orchId, enabled, heads]);
  return useMemo(() => reports.flatMap(report => report.blocks.flatMap((block, index): MediaItem[] => {
    if (block.type !== 'media') return [];
    const head = heads.find(item => item.id === report.id)!;
    return [{ key: `${report.id}:${index}`, kind: block.kind, report: { ...report, blocks: [block as ReportBlock] }, head, by: head.by.kind === 'runner' ? head.by.title : '오케스트레이터', at: head.updatedAt, auto: false }];
  })).sort((a, b) => b.at - a.at), [reports, heads]);
}

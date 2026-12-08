// What the topic screens read besides the board (topics.ts): the topics' records from the server, which results the user has looked at, which
// picture a topic uses as its cover, and the pictures and videos of a topic's reports.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { Board, OrchState, Report, ReportBlock, ReportHead } from './store';
import type { Topic, TopicRecord } from './topics';

const RETRY_MS = 60_000;
// The topics' records: `orch/topics` answers `{ topics: TopicRecord[] }` (docs/plan/ORCH_CONTEXT_PACK_20261208.md: the topics' context layers). A server
// that has no such route says so once and is asked again after a minute: until then every task is a topic of its own (topics.ts buildTopics).
const missing = new Map<string, number>();
export function useTopicRecords(orchId: string | undefined, state: OrchState | null, enabled: boolean): TopicRecord[] {
  const [records, setRecords] = useState<{ orch: string; list: TopicRecord[] }>({ orch: '', list: [] }), turn = useRef(0);
  useEffect(() => {
    if (!orchId || !enabled) return;
    if (Date.now() - (missing.get(orchId) ?? 0) < RETRY_MS) return;
    const mine = ++turn.current;
    void api<{ topics?: TopicRecord[] } | TopicRecord[]>('orch/topics', { id: orchId }).then(answer => {
      if (turn.current !== mine) return;
      const list = Array.isArray(answer) ? answer : answer.topics ?? [];
      missing.delete(orchId);
      setRecords({ orch: orchId, list });
    }, () => { if (turn.current === mine) { missing.set(orchId, Date.now()); setRecords({ orch: orchId, list: [] }); } });
  }, [orchId, state, enabled]);
  return records.orch === orchId ? records.list : [];
}

// ---- which results the user has looked at: a time per topic, kept in the window's storage ----
type Seen = { base: number; at: Record<string, number> };
const seenKey = (orchId: string) => `ade.orch.seen.${orchId}`;
const readJson = <T,>(key: string, fallback: T): T => { try { const text = localStorage.getItem(key); return text ? JSON.parse(text) as T : fallback; } catch { return fallback; } };
const writeJson = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* a full or blocked storage only costs the memory of what was seen */ } };
export function useSeen(orchId: string | undefined) {
  const [seen, setSeen] = useState<Seen>({ base: Date.now(), at: {} });
  useEffect(() => {
    if (!orchId) return;
    const known = readJson<Seen | null>(seenKey(orchId), null);
    if (known) setSeen(known);
    else { const first = { base: Date.now(), at: {} }; writeJson(seenKey(orchId), first); setSeen(first); }
  }, [orchId]);
  const mark = useCallback((topicId: string) => {
    if (!orchId) return;
    setSeen(previous => { const next = { ...previous, at: { ...previous.at, [topicId]: Date.now() } }; writeJson(seenKey(orchId), next); return next; });
  }, [orchId]);
  return { seen: seen.at, base: seen.base, mark };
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

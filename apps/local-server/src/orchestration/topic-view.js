// What the window reads of a topic (docs/plan/ORCH_CONTEXT_PACK_20261208.md 5.1, the "대주제" list and its overview page). Read-only views over what ADE already keeps:
// the topic's own files (topics.js: the understanding the cleanup session folds, the user's words, the closeouts), the board (tasks and runners that belong to it, the
// questions its runners ask) and the reports of its tasks (their pictures and videos). Nothing here is written but the card's cover, which the user picks.
//   cards(orchId)                     -> { topics: [card] }              the list: one card per topic
//   page(orchId, topicId)             -> the overview page of one topic
//   setCover(orchId, topicId, pick)   -> { cover }                       pick: { report, asset } | { report, url } | null (the automatic cover again)
// The user reads the overview and never writes it (the cleanup session and ADE fold it); the window shows media through `orch/media` (a report's asset) or the block's own url.
import { fault } from '../files.js';

const CLOSED = ['done', 'failed', 'cancelled'];
const flat = (value, max) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const HEADINGS = { Decided: 'decided', Learned: 'learned', Pitfalls: 'pitfalls', Open: 'open', Touched: 'touched' };
const bullets = text => String(text ?? '').split('\n').map(line => /^\s*[-*]\s+(.*)$/.exec(line)?.[1]?.trim()).filter(Boolean);
export const VIEW = { reports: 12, media: 40, closeouts: 10, cardReports: 4, summary: 200 };

// understanding.md: `# title`, free lines, then `## Decided`, `## Learned`, `## Pitfalls`, `## Open`, `## Touched` as bullet lists.
export function overviewOf(text) {
  const out = { text: String(text ?? '').trim(), head: '', decided: [], learned: [], pitfalls: [], open: [], touched: [] }, head = [];
  for (const part of out.text.split(/\n(?=## )/)) {
    const match = /^## (\w+)\s*\n?([\s\S]*)$/.exec(part), field = match && HEADINGS[match[1]];
    if (field) out[field] = bullets(match[2]); else head.push(part.replace(/^# .*\n?/, '').trim());
  }
  out.head = head.filter(Boolean).join('\n\n');
  return out;
}

export function createTopicView({ store, topics, reports }) {
  const have = (ledger, topic) => {
    const runners = ledger.runners.filter(item => item.topicId === topic.id && item.state !== 'archived'), ids = new Set(runners.map(item => item.id));
    const tasks = ledger.tasks.filter(task => task.topicId === topic.id || ledger.runners.some(runner => runner.taskId === task.id && runner.topicId === topic.id));
    // What waits for the user from this topic's runners (the orchestrator's own questions belong to no topic).
    const asks = (ledger.asks ?? []).filter(ask => ask.state === 'open' && ask.kind !== 'notice' && ids.has(ask.by));
    return { runners, tasks, asks };
  };
  const stepsOf = task => ({ done: task.steps.filter(step => step.state === 'done' || step.state === 'skipped').length, total: task.steps.length });
  const progress = tasks => {
    const steps = tasks.map(stepsOf), open = tasks.filter(task => !CLOSED.includes(task.status));
    return { tasks: tasks.length, open: open.length, done: tasks.filter(task => task.status === 'done').length, steps: { done: steps.reduce((sum, item) => sum + item.done, 0), total: steps.reduce((sum, item) => sum + item.total, 0) }, now: open.slice(0, 3).map(task => flat(task.title, 60)) };
  };
  // The pictures and videos of a report, newest report first by the caller.
  const mediaOf = (head, report) => report.blocks.filter(block => block.type === 'media' && (block.asset || block.url)).map(block => ({ report: head.id, reportTitle: head.title, task: head.taskId, kind: block.kind === 'video' ? 'video' : 'image', ...(block.asset ? { asset: block.asset } : { url: block.url }), ...(block.alt && { alt: block.alt }), at: head.updatedAt }));
  async function mediaFor(orchId, ledger, tasks, limit) {
    const ids = new Set(tasks.map(task => task.id)), heads = (ledger.reports ?? []).filter(head => ids.has(head.taskId)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit), out = [];
    for (const head of heads) { const report = await reports.read(orchId, head.id).catch(() => null); if (report) out.push({ head, report, media: mediaOf(head, report) }); }
    return out;
  }
  const same = (a, b) => a.report === b.report && (a.asset ? a.asset === b.asset : a.url === b.url);
  // The cover: the one the user picked while it still exists, else the newest picture of the topic's reports (a video only where there is no picture).
  const coverOf = (topic, found) => {
    const all = found.flatMap(item => item.media), picked = topic.cover && all.find(item => same(item, topic.cover));
    if (picked) return { ...picked, auto: false };
    const auto = all.find(item => item.kind === 'image') ?? all[0];
    return auto ? { ...auto, auto: true } : null;
  };
  const cardOf = (topic, ledger, found, summary, overview) => {
    const mine = have(ledger, topic);
    return { id: topic.id, title: topic.title, version: topic.version, createdAt: topic.createdAt, updatedAt: topic.updatedAt, summary: flat(overview.head || overview.decided[0] || '', VIEW.summary),
      progress: progress(mine.tasks), runners: { live: mine.runners.filter(item => item.state === 'live').length, total: mine.runners.length }, waiting: mine.asks.length, sessions: summary?.sessions ?? 0, cover: coverOf(topic, found) };
  };

  return {
    async cards(orchId) {
      const ledger = await store.ledger(orchId), list = await topics.list(orchId), summary = new Map((await topics.summary(orchId)).map(item => [item.id, item])), out = [];
      for (const topic of list) {
        const got = await topics.get(orchId, topic.id).catch(() => null);
        out.push(cardOf(topic, ledger, await mediaFor(orchId, ledger, have(ledger, topic).tasks, VIEW.cardReports), summary.get(topic.id), overviewOf(got?.understanding)));
      }
      return { topics: out.sort((a, b) => b.updatedAt - a.updatedAt) };
    },
    async page(orchId, topicId) {
      const got = await topics.get(orchId, topicId), topic = got.topic, ledger = await store.ledger(orchId), mine = have(ledger, topic), overview = overviewOf(got.understanding);
      const found = await mediaFor(orchId, ledger, mine.tasks, VIEW.reports), summary = (await topics.summary(orchId)).find(item => item.id === topic.id);
      const asker = ask => mine.runners.find(item => item.id === ask.by);
      return { ...cardOf(topic, ledger, found, summary, overview), updatedBy: topic.updatedBy ?? null, versions: got.versions ?? 0,
        // The fixed layer: what the topic is (the text the cleanup session wrote, folded by ADE from the sessions' closeouts) and what the user asked, in their words.
        overview, requests: bullets(got.requests),
        // The state layer: the topic's tasks (with their steps), who works on them, what waits for the user.
        state: { tasks: mine.tasks.map(task => ({ id: task.id, title: task.title, status: task.status, steps: stepsOf(task), reports: (task.reportIds ?? []).length, runners: mine.runners.filter(runner => runner.taskId === task.id).map(runner => ({ id: runner.id, title: flat(runner.title, 60), state: runner.state })) })),
          waiting: mine.asks.map(ask => ({ id: ask.id, question: flat(ask.question, 200), runner: asker(ask)?.title ?? '' })) },
        results: found.map(item => ({ report: item.head.id, title: item.head.title, task: item.head.taskId, by: item.head.by?.kind ?? 'runner', updatedAt: item.head.updatedAt, media: item.media.length })),
        media: found.flatMap(item => item.media).slice(0, VIEW.media),
        closeouts: (got.closeouts ?? []).slice(-VIEW.closeouts).map(item => ({ id: item.id, runner: item.title, at: item.at, none: Boolean(item.none), auto: Boolean(item.auto), decided: (item.decided ?? []).length, summary: item.summary ? flat(item.summary, 200) : undefined })) };
    },
    async setCover(orchId, topicId, pick) {
      const got = await topics.get(orchId, topicId), ledger = await store.ledger(orchId);
      if (pick === null || pick === undefined) return { cover: await topics.cover(orchId, topicId, null) };
      if (!pick || typeof pick.report !== 'string' || (typeof pick.asset !== 'string') === (typeof pick.url !== 'string')) throw fault('INVALID_INPUT', '"report" and one of "asset" or "url" name the picture or video of a report of this topic.');
      const found = await mediaFor(orchId, ledger, have(ledger, got.topic).tasks, 100);
      if (!found.some(item => item.media.some(media => same(media, pick)))) throw fault('NOT_FOUND', 'That picture or video is not in a report of this topic.', 404);
      return { cover: await topics.cover(orchId, topicId, pick) };
    }
  };
}

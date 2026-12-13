// What the window reads of the topics (docs/plan/ORCH_CONTEXT_PACK_20261208.md 5.1): the new orchestration screen's 대주제 list and overview page. One route, `orch/topics`,
// answers `{ topics: TopicRecord[] }`, one record per topic, read from the topic's own files (topics.js) and the board. Read-only: the understanding is written by the cleanup
// session and ADE (a closeout folds into it), the user only reads it. The screen puts the board's tasks, runners, reports and their pictures under each topic itself (the board
// and `orch/report` carry them), and keeps the cover the user picks; the record is what only the topic's files know.
//   TopicRecord = { id, title, version, updatedAt?, updatedBy?: 'ade' | 'orchestrator' | 'user', understanding: Markdown, taskIds, createdAt?, pending, versions, details }
//     understanding  `# title`, free lines (the first is the one-line definition), then `## Done` (one dated line per finished result), `## Decided`, `## Learned`, `## Pitfalls`, `## Open`, `## Next` (the order the orchestrator set), `## Touched` as bullet lists ('' before the first fold)
//     taskIds        the tasks of the board that belong to the topic (the topic of a task is also `topicId` on the task itself)
//     createdAt      when the topic was made: the screen folds a topic with no work left once it is not new (topics.ts emptiedTopic)
//     pending        closeouts of finished sessions that are not folded into the understanding yet
//     done           { at, text }[] oldest first: the outcomes of those closeouts, the lines "## Done" gets at the next fold
//     versions       { version, at, by }[] newest first, the current one included ('' for `by` where it was not kept)
//     details        { id, at, title, line }[] newest first: the detail index (what is too small for the understanding; topic_detail finds the text)
export const RECORDS = { details: 30 };

export function createTopicView({ store, topics }) {
  return {
    async records(orchId) {
      const ledger = await store.ledger(orchId), summary = new Map((await topics.summary(orchId)).map(item => [item.id, item])), out = [];
      for (const topic of await topics.list(orchId)) {
        const got = await topics.get(orchId, topic.id).catch(() => null);
        if (!got) continue;
        const taskIds = ledger.tasks.filter(task => task.topicId === topic.id || (!task.topicId && ledger.runners.some(runner => runner.taskId === task.id && runner.topicId === topic.id))).map(task => task.id);
        out.push({ id: topic.id, title: topic.title, version: topic.version, ...(topic.version > 0 && { updatedAt: topic.updatedAt, updatedBy: topic.updatedBy ?? 'ade' }), understanding: got.understanding, taskIds, ...(Number.isFinite(topic.createdAt) && { createdAt: topic.createdAt }),
          pending: summary.get(topic.id)?.unfolded ?? 0, versions: await topics.versionsOf(orchId, topic.id), details: await topics.detailIndex(orchId, topic.id, RECORDS.details),
          // What finished results put in place since the last fold: shown under "## Done" at once (a fold changes the understanding only every few results).
          done: got.closeouts.filter(item => !item.folded && item.outcome).map(item => ({ at: item.at, text: item.outcome })) });
      }
      return out;
    }
  };
}

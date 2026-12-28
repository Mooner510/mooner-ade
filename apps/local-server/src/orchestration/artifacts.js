// Pages an orchestrator or a runner published on claude.ai (the Artifact tool, the claude-artifacts server, the Docs connector) go on their task, so the user
// sees them on the board. The thread of a chat draws such a page as a card (web chat-model.ts artifactsOf), but the orchestration screen does not show the
// orchestrator's or a runner's thread: seen, an orchestrator published a page and opened it "for the user", both calls succeeded, and the page was nowhere
// on the board. Each one is kept on its task (`task.artifacts`: { url, title, by, at }, newest last), not in `links`: a task_done and a reopened task
// replace those, and a published page stays a result of the task.
//   Whose task: a runner's is the task it is on. An orchestrator's is the task its turn is about: the nearest task its tool calls (or their results) named
//   since the turn began, else the runner a notice of ADE that started the turn named. A page it published about no task becomes a finished task of its
//   own (the user asked for it in words, as autopost.js does for an answer).
//   host: what the local server lends this module
//     chat(projectId, chatId)       -> the open chat, or undefined
//     member(projectId, chatId)     -> { role, orchId } for a chat of the orchestration mode, else null
//     createTask(orchId, args, options)   (ledger.js upsert)
//     changed()
import fs from 'node:fs/promises';
import { artifactToolName } from '../artifact-account.js';

export const ARTIFACTS = { kept: 8, title: 80 };
const URL_RE = /https:\/\/claude\.ai\/artifact\/([A-Za-z0-9_-]{6,})(?![A-Za-z0-9_/-])/;
const RESERVED = /^(?:preview|temp|temporary|code|artifact|draft|new)$/i;
// The Artifact tool's actions that only read or describe (their results quote example links and other pages); `open` shows the page to the user, so it counts.
const READ_ACTION = /^(?:quickstart|guide|list|types?|read|get|describe|status|comments?|watch|unwatch)/i;
// MCP calls that write a page: the claude-artifacts server's publish and edit, the Docs connector's create / batch / update (web chat-model.ts ARTIFACT_WRITE_TOOL).
const WRITE_TOOL = /^mcp__.+__(?:batch|create|update|publish|publish_version|publish_files|edit_version|create_from_type|copy_file)$/;
export const isArtifactWrite = (name, input) => artifactToolName(name) === 'Artifact' ? !(typeof input?.action === 'string' && READ_ACTION.test(input.action)) : WRITE_TOOL.test(String(name ?? ''));
const flat = (value, max) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const textOf = content => typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => typeof part === 'string' ? part : part?.text ?? '').join('\n') : content?.text ?? JSON.stringify(content ?? '');
const titleIn = html => { const found = /<title[^>]*>([^<]{1,300})<\/title>/i.exec(String(html ?? '')); return found ? flat(found[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"), ARTIFACTS.title) : ''; };

// The page a successful call published or opened: its address, or null.
export function artifactUrl(name, input, result) {
  if (!isArtifactWrite(name, input) || result?.isError) return null;
  const text = textOf(result?.content);
  if (/^\s*<tool_use_error>/.test(text) || /nothing was published/i.test(text) && !/^opened/i.test(text.trim())) return null;
  const found = URL_RE.exec(text) ?? (artifactToolName(name) === 'Artifact' && typeof input?.url === 'string' ? URL_RE.exec(input.url) : null);
  return found && !RESERVED.test(found[1]) ? `https://claude.ai/artifact/${found[1]}` : null;
}
// The page's name: the call's title, else the <title> of the page it sent (or of the file it published), else its description, else nothing.
export async function artifactTitle(input, read = file => fs.readFile(file, 'utf8')) {
  if (typeof input?.title === 'string' && input.title.trim()) return flat(input.title, ARTIFACTS.title);
  const inline = titleIn(input?.content);
  if (inline) return inline;
  const file = typeof input?.file_path === 'string' && /\.html?$/i.test(input.file_path) ? input.file_path : null;
  if (file) { const read1 = titleIn(await Promise.resolve().then(() => read(file)).then(text => String(text).slice(0, 262_144), () => '')); if (read1) return read1; }
  return flat(input?.description, ARTIFACTS.title);
}

const TASKISH = ['task_id', 'task'];
// The task an orchestrator's call at `index` is about: walking back from it to the start of its turn, the nearest task a call named (task_id, task,
// a runner's task) or a result returned ("task"), else the runner an ADE notice that started the turn named. Ids may be shortened: matched by their start.
export function orchestratorTask(events, index, ledger) {
  const tasks = ledger?.tasks ?? [], runners = ledger?.runners ?? [];
  const taskOf = id => typeof id === 'string' && id.length >= 4 ? tasks.find(task => task.id === id || task.id.startsWith(id))?.id : undefined;
  const runnerTask = id => typeof id === 'string' && id.length >= 4 ? taskOf(runners.find(runner => runner.id === id || runner.id.startsWith(id))?.taskId) : undefined;
  for (let at = index; at >= 0; at--) {
    const event = events[at];
    if (event?.kind === 'tool_result') {
      let parsed = null;
      try { parsed = JSON.parse(textOf(event.content)); } catch {}
      const found = taskOf(parsed?.task) ?? taskOf(parsed?.task_id);
      if (found) return found;
    } else if (event?.kind === 'message' && event.role === 'assistant' && !event.parentToolUseId) {
      for (const block of [...(event.blocks ?? [])].reverse()) {
        if (block?.type !== 'tool_use' || !String(block.name).startsWith('mcp__orchestrator__')) continue;
        const input = block.input ?? {}, found = TASKISH.map(key => taskOf(input[key])).find(Boolean) ?? runnerTask(input.runner);
        if (found) return found;
      }
    } else if (event?.kind === 'user' && typeof event.text === 'string' && event.text.trim()) {
      // The turn began here: a notice of ADE about a runner names it ("runner 77ec9277 …"); the user's own words name no task.
      if (event.text.startsWith('[ADE')) for (const match of event.text.matchAll(/\brunner ([0-9a-f]{8})\b/g)) { const found = runnerTask(match[1]); if (found) return found; }
      return undefined;
    }
  }
  return undefined;
}

export function createArtifacts({ store, host }) {
  const done = new Set(); // chat + tool use ids already looked at
  async function put(orchId, taskId, page) {
    let placed = false;
    await store.mutate(orchId, draft => {
      // A page already on a task stays there (the orchestrator opening a runner's page again is not a page of another task).
      const holder = draft.tasks.find(task => (task.artifacts ?? []).some(item => item.url === page.url)) ?? draft.tasks.find(task => task.id === taskId);
      if (!holder) return;
      const old = (holder.artifacts ?? []).find(item => item.url === page.url);
      if (old) { if (page.title && !old.title) old.title = page.title; return; }
      holder.artifacts = [...(holder.artifacts ?? []), page].slice(-ARTIFACTS.kept);
      placed = true;
    });
    if (placed) { await store.journal(orchId, { kind: 'artifact', task: taskId, by: page.by }).catch(() => {}); host.changed(); }
    return placed;
  }
  async function look(projectId, chatId, event, member) {
    const events = host.chat(projectId, chatId)?.storedEvents?.() ?? [];
    let index = -1, use = null;
    for (let at = events.length - 1; at >= 0 && !use; at--) for (const block of events[at]?.kind === 'message' ? events[at].blocks ?? [] : []) if (block?.type === 'tool_use' && block.id === event.toolUseId) { use = block; index = at; }
    if (!use) return null;
    const url = artifactUrl(use.name, use.input, event);
    if (!url) return null;
    const ledger = await store.ledger(member.orchId), title = await artifactTitle(use.input);
    const known = ledger.tasks.find(task => (task.artifacts ?? []).some(item => item.url === url));
    if (known) return put(member.orchId, known.id, { url, title, by: member.role === 'runner' ? chatId : 'orchestrator', at: Date.now() });
    if (member.role === 'runner') {
      const runner = ledger.runners.find(item => item.id === chatId && item.projectId === projectId);
      return runner?.taskId ? put(member.orchId, runner.taskId, { url, ...(title && { title }), by: runner.id, at: Date.now() }) : null;
    }
    let taskId = orchestratorTask(events, index, ledger);
    if (!taskId) taskId = (await host.createTask(member.orchId, { title: title || '게시한 페이지', status: 'done', summary: flat(use.input?.description || title || url, 200) }, { quiet: true }))?.task;
    return taskId ? put(member.orchId, taskId, { url, ...(title && { title }), by: 'orchestrator', at: Date.now() }) : null;
  }
  return {
    // Every chat event passes here; only a tool result of an orchestrator or a runner is looked at.
    onChatEvent(projectId, chatId, event) {
      if (event?.kind !== 'tool_result' || event.isError || typeof event.toolUseId !== 'string') return;
      const member = host.member(projectId, chatId);
      if (member?.role !== 'orchestrator' && member?.role !== 'runner') return;
      const key = `${chatId}\0${event.toolUseId}`;
      if (done.has(key)) return;
      done.add(key);
      void look(projectId, chatId, event, member).catch(() => {});
    },
    look
  };
}

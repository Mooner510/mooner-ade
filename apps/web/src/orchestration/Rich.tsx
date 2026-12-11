// The parts a card or a report holds besides its one-line title (orchestration/rich.js): chips that open a page, a report or a task in place, the few numbers
// that decide it, a command to copy, and pictures of a report drawn inside the card. Each one is the same on a question, a thing to do, a result and a report.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { speak } from './speak';
import type { DiffLayoutChoice, Settings } from '../Editor';
import { Icon } from '../Icon';
import { Markdown } from '../Markdown';
import { ReportBlocks } from './ReportBlocks';
import { useReport } from './ReportViewer';
import { findReport, findTask, openItem, type Board, type Fact, type Link, type Orchestrator } from './store';

// A chip per link that leads somewhere: a page opens through the app's own "open external link?" dialog, a report or a task opens in place. A link to something
// that is gone from the board shows no chip.
export function LinkChips({ links, board, orch }: { links?: readonly Link[]; board: Pick<Board, 'reports' | 'tasks'>; orch?: Pick<Orchestrator, 'id'> }) {
  const shown = (links ?? []).filter(link => link.url || (link.report && findReport(board, link.report)) || (link.task && findTask(board, link.task)));
  if (!shown.length) return null;
  return <div className="tp-chips-row" role="group" aria-label="바로 가기">{shown.map((link, index) => link.url
    ? <a key={index} className="tp-lk" href={link.url} rel="noreferrer noopener" onClick={event => { event.preventDefault(); window.dispatchEvent(new CustomEvent('ade:link', { detail: link.url })); }}>{link.label}<Icon name="externalLink" size={12} /></a>
    : <button key={index} type="button" className="tp-lk" data-in="" onClick={() => openItem({ orchId: orch?.id, report: link.report, task: link.task })}>{link.label}<Icon name="chevronRight" size={12} /></button>)}</div>;
}

export function FactTiles({ facts }: { facts?: readonly Fact[] }) {
  if (!facts?.length) return null;
  return <div className="tp-tiles">{facts.map((fact, index) => <div key={index} className="tp-tile" data-tone={fact.tone}><small>{fact.label}</small><b>{fact.value}</b>{fact.sub && <small>{fact.sub}</small>}</div>)}</div>;
}

// A command in a box with a button that copies it: never a command lost in a sentence.
export function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return <code className="tp-cmd"><span>{text}</span><button type="button" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }, () => {}); }}>{copied ? '복사됨' : '복사'}</button></code>;
}

// Blocks of a report (pictures, numbers, a diff) drawn inside a card: what the asker put there to be seen, so the user need not look it up.
// `blocks: 'auto'`: a result written before results named their evidence: its report's first numbers and first picture, outside any fold (what the report shows
// first, not its process).
// `noText`: only what shows (numbers, pictures, a diff, an app): a result's card says its conclusion in its own lines, so a report's prose named as
// evidence (the conclusion again, the grounds at length: one real card ran to 6,600 pixels) stays in the report, a chip away.
export function Evidence({ board, orch, evidence, settings, onDiffLayout, noText }: { board: Pick<Board, 'id' | 'reports'>; orch: Pick<Orchestrator, 'id' | 'chatId'>; evidence: { report: string; blocks: number[] | 'auto' }; settings: Settings; onDiffLayout?(layout: DiffLayoutChoice): void; noText?: boolean }) {
  const head = findReport(board, evidence.report), { report } = useReport(orch.id, head ?? { id: '', taskId: '', title: '', by: { kind: 'orchestrator' }, createdAt: 0, updatedAt: 0, blocks: 0 }, Boolean(head));
  const picked = useMemo(() => {
    if (!report || !head) return null;
    const open = report.blocks.filter(block => !block.fold), blocks = evidence.blocks === 'auto' ? (['metrics', 'media'] as const).flatMap(type => open.filter(block => block.type === type).slice(0, 1)) : evidence.blocks.map(number => report.blocks[number - 1]);
    return { ...report, blocks: blocks.filter(block => block && !(noText && block.type === 'text')).map(block => ({ ...block, fold: undefined })) };
  }, [report, head, evidence.blocks, noText]);
  if (!picked?.blocks.length) return null;
  // Several pictures to choose between sit side by side (each opens large on a click), not one under another in a box that scrolls.
  const pics = picked.blocks.filter(block => block.type === 'media').length;
  return <div className="tp-evidence" data-pics={pics > 1 ? pics : undefined}><ReportBlocks orchId={orch.id} report={picked} author={{ projectId: '', chatId: orch.chatId }} sendTo={orch.chatId} settings={settings} onDiffLayout={onDiffLayout ?? (() => {})} /></div>;
}

// A line of text for the user's own words, the same on a question, a notice, a new result and one already checked: what is written goes with the thing it is about,
// through the button that says what it is for (answer, ask, have it done again). Enter sends with the first one and Shift+Enter breaks the line, as in the chat (Ctrl/Cmd+Enter sends when the chat's send key is set so); a composing Enter never sends.
// A card goes the moment its words are sent, so the line may be gone before the send is known to have worked: `run` may return a promise, and when it fails
// the words are kept under `draft` and written back when the card comes back (or here, while it still stands), so nothing typed is lost.
export type ReplyAction = { label: string; title?: string; kind?: 'pri' | 'rec'; run(text: string): void | Promise<unknown> };
const drafts = new Map<string, string>();
export const keepDraft = (key: string, text: string) => { drafts.set(key, text); if (drafts.size > 50) drafts.delete(drafts.keys().next().value!); };
// The draft keys whose line holds words right now: a card with one stays open when another is opened (Decisions.tsx useFolds).
const typing = new Set<string>();
export const isTyping = (key: string) => typing.has(key);
export function Reply({ label, placeholder, actions, draft, sendKey = 'enter' }: { label: string; placeholder: string; actions: ReplyAction[]; draft?: string; sendKey?: 'enter' | 'mod-enter' }) {
  const [text, setText] = useState(() => (draft ? drafts.get(draft) : undefined) ?? ''), [sent, setSent] = useState(''), [failed, setFailed] = useState(false);
  const alive = useRef(true);
  useEffect(() => { if (!draft) return; if (text.trim()) typing.add(draft); else typing.delete(draft); return () => { typing.delete(draft); }; }, [draft, text]);
  // The kept words are taken once they are on the line (an initializer may run twice, so it does not take them).
  useEffect(() => { alive.current = true; if (draft) drafts.delete(draft); return () => { alive.current = false; }; }, [draft]);
  const go = (action: ReplyAction) => {
    const value = text.trim(); if (!value) return;
    let result: void | Promise<unknown>;
    try { result = action.run(value); } catch { result = Promise.reject(new Error('send failed')); }
    // The words are kept from the moment they are sent: the card may be back (with a new line to write in) before the failure is known here.
    const later = Boolean(result && typeof (result as Promise<unknown>).then === 'function');
    if (draft && later) keepDraft(draft, value);
    setText(''); setSent(action.label); setFailed(false);
    if (later) void (result as Promise<unknown>).then(ok => ok, () => false).then(ok => {
      if (ok !== false) { if (draft) drafts.delete(draft); return; }
      if (draft) keepDraft(draft, value);
      if (alive.current) { setText(current => current || value); setSent(''); setFailed(true); }
    });
  };
  return <form className="tp-reply" onSubmit={event => { event.preventDefault(); if (actions[0]) go(actions[0]); }}>
    <textarea value={text} rows={1} aria-label={label} placeholder={placeholder} onChange={event => { setText(event.target.value); setSent(''); setFailed(false); }} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && actions[0] && (sendKey === 'mod-enter' ? event.ctrlKey || event.metaKey : !event.shiftKey && !event.altKey)) { event.preventDefault(); go(actions[0]); } }} />
    <span className="tp-reply-acts">{actions.map(action => <button key={action.label} type="button" className={`tp-btn${action.kind ? ` ${action.kind}` : ''}`} title={action.title} disabled={!text.trim()} onClick={() => go(action)}>{action.label}</button>)}</span>
    {sent && <small role="status" className="tp-reply-sent">보냈어요 ({sent})</small>}
    {failed && <small role="alert" className="tp-reply-sent" data-failed="">보내지 못했어요. 쓴 글은 그대로 두었어요</small>}
  </form>;
}

// What the user says about a result goes to the orchestrator as their own message, with the work it is about named, so the orchestrator knows which result is meant.
export { speak };
// A word about a task: once a conversation took it, the server is told the orchestrator has it to take up, so the task shows as in progress (not finished) until it has.
export const speakAbout = async (orch: Pick<Orchestrator, 'id' | 'chatId'>, taskId: string, text: string) => {
  const sent = await speak(orch, text);
  if (sent) void api('orch/task/follow', { id: orch.id, task: taskId }).catch(() => {});
  return sent;
};
export const aboutTask = (task: { id: string; title: string }) => `「${task.title}」 결과(작업 ${task.id.slice(0, 8)})`;

// A path written in backticks (`src/app.ts:42`) is a file of the project: it becomes the chat's file chip (click: open, choose the editor), as [[file:...]] does.
// Only what looks like a path: a slash, or a name with an extension; a bare word or a command stays code.
const PATH_IN_CODE = /`((?:[\w.@-]+\/)+[\w.@-]*|[\w@-][\w.@-]*\.[A-Za-z][A-Za-z0-9]{0,7})(?::\d+(?::\d+)?)?`/g;
export const chipPaths = (text: string) => text.replace(PATH_IN_CODE, (whole, _path: string) => `[[file:${whole.slice(1, -1)}]]`);
// Text of a card or a report, drawn as the chat draws a reply: file chips, links, code, pictures. `block` keeps the card's own text style.
export function Prose({ text, className }: { text: string; className?: string }) {
  return <div className={className}><Markdown text={chipPaths(text)} assistantReply /></div>;
}

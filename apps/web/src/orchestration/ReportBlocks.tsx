// The blocks of a report (server: orchestration/reports.js), drawn with what a chat draws its answers with: Markdown, the picture and video
// viewer, the native ```ui blocks, the sandboxed ```ade-ui frame and the diff view. Nothing here is a copy of those; a report only gives them
// another source (pictures and both sides of a diff were copied into the report) and another chat to answer to (the orchestrator's).
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../api';
import { ChatMedia } from '../ChatMedia';
import { lineChanges } from '../chat-model';
import { DiffView, type DiffLayoutChoice, type Settings } from '../Editor';
import { ImageGallery } from '../ImageGallery';
import { Markdown } from '../Markdown';
import { chipPaths } from './chip-paths';
import { parseUi, type Spec } from '../ui-spec';
import { UiSpecView } from '../UiBlocks';
import { ChatUiContext, UiFrame } from '../UiFrame';
import { AppFrame } from './AppFrame';
import { openItem, type Report, type ReportBlock } from './store';

type Shared = { orchId: string; reportId: string; sendTo: string; settings: Settings; onDiffLayout(layout: DiffLayoutChoice): void };

function ReportDiff({ block, shared }: { block: Extract<ReportBlock, { type: 'diff' }>; shared: Shared }) {
  const [sides, setSides] = useState<{ original: string; modified: string } | null>(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const side = (asset: string) => api<{ text: string }>('orch/report/text', { id: shared.orchId, report: shared.reportId, asset }).then(answer => answer.text);
    Promise.all([side(block.original), side(block.modified)]).then(([original, modified]) => { if (live) setSides({ original, modified }); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [shared.orchId, shared.reportId, block.original, block.modified]);
  // The server counted the lines when it read the two texts; a report kept from before it did is counted the chat's way.
  const count = useMemo(() => block.added !== undefined && block.removed !== undefined ? { added: block.added, removed: block.removed } : sides ? lineChanges(sides.original, sides.modified) : null, [block.added, block.removed, sides]);
  if (failed) return <p className="orch-report-note" role="status">변경 내용을 불러올 수 없어요.</p>;
  if (!sides) return <div className="orch-report-diff" aria-busy="true" />;
  return <div className="orch-report-diff"><DiffView original={sides.original} modified={sides.modified} path={block.path} settings={shared.settings} onLayoutChange={shared.onDiffLayout} compact minHeight={0}
    header={<span className="chat-diff-title"><span className="chat-diff-path" title={block.path}>{block.path}</span>{count && <span className="chat-diff-count"><span className="add">+{count.added}</span><span className="del">−{count.removed}</span></span>}</span>} /></div>;
}

const Block = memo(function Block({ block, shared }: { block: ReportBlock; shared: Shared }) {
  const chat = useMemo(() => block.type === 'media' && block.asset
    ? { projectId: '', chatId: shared.sendTo, enabled: true, fileChipLabel: shared.settings.chatFileChipLabel, mediaUrl: () => `/orch-media?${new URLSearchParams({ orch: shared.orchId, report: shared.reportId, asset: block.asset! })}`,
      orchMedia: { id: shared.orchId, report: shared.reportId, asset: block.asset } } : null,
  [block, shared.orchId, shared.reportId, shared.sendTo, shared.settings.chatFileChipLabel]);
  switch (block.type) {
    case 'text': return <div className="orch-report-text"><Markdown text={chipPaths(block.text)} assistantReply /></div>;
    case 'media': {
      const media = { type: block.kind, src: block.asset ? block.name ?? block.asset : block.url ?? '', alt: block.alt, remote: !block.asset };
      return chat ? <ChatUiContext.Provider value={chat}><ChatMedia media={media} /></ChatUiContext.Provider> : <ChatMedia media={media} />;
    }
    case 'ui': { const specs = parseUi(block.code); return specs?.length ? <UiSpecView chatId={shared.sendTo} specs={specs} /> : null; }
    case 'metrics': { const specs: Spec[] = [{ t: 'stats', items: block.items.map(item => ({ label: item.label, value: item.value, sub: item.sub ?? '', tone: item.tone ?? '' })) }]; return <UiSpecView chatId={shared.sendTo} specs={specs} />; }
    case 'html': return shared.settings.interactiveUi ? <UiFrame chatId={shared.sendTo} html={block.html} /> : <p className="orch-report-note" role="status">인터랙티브 UI가 꺼져 있어요.</p>;
    case 'app': return <AppFrame url={block.url} title={block.title} />;
    case 'diff': return <ReportDiff block={block} shared={shared} />;
    case 'link': return <p className="orch-report-link">{block.url
      ? <a className="tp-lk" href={block.url} rel="noreferrer noopener" onClick={event => { event.preventDefault(); window.dispatchEvent(new CustomEvent('ade:link', { detail: block.url })); }}>{block.label}</a>
      : <button type="button" className="tp-lk" data-in="" onClick={() => openItem({ orchId: shared.orchId, report: block.report, task: block.task })}>{block.label}</button>}{block.note && <small>{block.note}</small>}</p>;
    default: return null;
  }
});

// A fold of the report: its blocks are drawn only once it is opened (so a folded picture is not loaded before it is wanted).
function Fold({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className="orch-report-fold" onToggle={event => setOpen(event.currentTarget.open)}><summary>{title}<small>{count}개</small></summary>{open && <div className="orch-report-fold-body">{children}</div>}</details>;
}

// `author`: the chat that wrote the report (file chips and pictures named in its text are resolved there); `sendTo`: the orchestrator's chat,
// which gets what the user sends from a form in the report.
export const ReportBlocks = memo(function ReportBlocks({ orchId, report, author, sendTo, settings, onDiffLayout }: { orchId: string; report: Report; author: { projectId: string; chatId: string }; sendTo: string; settings: Settings; onDiffLayout(layout: DiffLayoutChoice): void }) {
  const chat = useMemo(() => ({ projectId: author.projectId, chatId: author.chatId, enabled: settings.interactiveUi, fileChipLabel: settings.chatFileChipLabel, sendTo }), [author.projectId, author.chatId, settings.interactiveUi, settings.chatFileChipLabel, sendTo]);
  const shared = useMemo(() => ({ orchId, reportId: report.id, sendTo, settings, onDiffLayout }), [orchId, report.id, sendTo, settings, onDiffLayout]);
  // Blocks that follow one another with the same `fold` sit behind one line the user opens; what is not folded stays on top.
  const groups = useMemo(() => {
    const out: { fold?: string; items: { block: ReportBlock; index: number }[] }[] = [];
    report.blocks.forEach((block, index) => { const last = out.at(-1); if (last && block.fold && last.fold === block.fold) last.items.push({ block, index }); else out.push({ fold: block.fold, items: [{ block, index }] }); });
    return out;
  }, [report.blocks]);
  // A picture opens in the enlarged view only inside an ImageGallery (the chat has one); without it the click had nothing to open.
  return <ChatUiContext.Provider value={chat}><ImageGallery><div className="orch-report-blocks">{groups.map((group, at) => group.fold
    ? <Fold key={at} title={group.fold} count={group.items.length}>{group.items.map(({ block, index }) => <Block key={index} block={block} shared={shared} />)}</Fold>
    : group.items.map(({ block, index }) => <Block key={index} block={block} shared={shared} />))}</div></ImageGallery></ChatUiContext.Provider>;
});

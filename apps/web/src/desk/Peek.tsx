// What is looked at beside the desk's conversation, without leaving it (docs/DESK.md "옆 창"): a chat as its own tab shows it (its whole course, its composer,
// its model, Effort and mode, its context and cost), or the files a request changed. The user goes on talking on the left meanwhile.
import { useCallback, useEffect, useState } from 'react';
import { api, type ChatAgent } from '../api';
import { ChatPane } from '../ChatPane';
import { DiffView, type Settings } from '../Editor';
import { Icon, IconButton } from '../Icon';
import { useChatCtx } from '../orchestration/chat-ctx';
import { PanelResizer, panelWidthStyle, useEdgeResize } from '../PanelResizer';
import type { QuickItem } from '../QuickInput';
import { FileRow } from '../TurnChanges';
import type { TurnFile } from '../turn-changes';
import type { Hub } from '../Workspace';
import { useSides } from './Changes';

export type PeekChat = { kind: 'chat'; root: string; chatId: string; agent: ChatAgent; title: string; project: string };
// `files`: with one spec each (git-graph.ts loadSpec); `projectId`: known when a chat's own change card asked.
export type PeekDiff = { kind: 'diff'; root: string; projectId?: string; title: string; files: { spec: string; path: string; row?: TurnFile }[]; at: number; more?: number };
export type PeekAt = PeekChat | PeekDiff;
export type PeekEnv = { hub: Hub; settings: Settings; setSettings(next: (previous: Settings) => Settings): void; onOpenSettings(agent?: ChatAgent): void; pick(title: string, items: QuickItem[]): Promise<string | null>; report(cause: unknown): void };
type Props = { at: PeekAt; active: boolean; env: PeekEnv; onPick(index: number): void; onBack?(): void; onClose(): void; onTab(at: PeekAt): void };
const noop = () => {};

function ChatView({ at, active, env, onClose }: { at: PeekChat; active: boolean; env: PeekEnv; onClose(): void }) {
  const [projectId, setProjectId] = useState('');
  useEffect(() => {
    let live = true; setProjectId('');
    void api<{ projectId: string }>('desk/view', { chatId: at.chatId }).then(value => { if (live) setProjectId(value.projectId); }, cause => { if (live) { env.report(cause); onClose(); } });
    return () => { live = false; };
  }, [at.chatId]);
  const change = useCallback((next: Settings) => env.setSettings(() => next), [env]);
  const ctx = useChatCtx({ hub: env.hub, projectId, root: at.root, settings: env.settings, onSettingsChange: change, onOpenSettings: env.onOpenSettings, pick: env.pick, report: env.report });
  return projectId ? <ChatPane embed="runner" runnerName="이 AI" leaf={{ id: at.chatId, kind: 'chat', agent: at.agent }} focused={false} zoomed={false} visible={active} ctx={ctx} onFocus={noop} onZoom={noop} onSplit={noop} />
    : <p className="desk-none desk-load" role="status">대화를 불러오는 중…</p>;
}

function DiffPage({ at, env, onPick }: { at: PeekDiff; env: PeekEnv; onPick(index: number): void }) {
  const file = at.files[at.at], { sides: value, error } = useSides(at.root, at.projectId, file.spec);
  return <div className="desk-diff">
    {at.files.length > 1 && <div className="tc-files" role="group" aria-label="바뀐 파일">{at.files.map((item, index) => <div key={item.spec} data-on={index === at.at || undefined}>{item.row ? <FileRow file={item.row} tip="바뀐 내용 보기" onOpen={() => onPick(index)} /> : null}</div>)}{!!at.more && at.more > 0 && <p className="tc-more">외 {at.more}개 파일</p>}</div>}
    {error ? <p className="desk-none desk-load" role="alert">{error}</p>
      : !value ? <p className="desk-none desk-load" role="status">불러오는 중…</p>
      : <div className="desk-diff-view"><DiffView key={file.spec} original={value.original} modified={value.modified} path={file.path} settings={env.settings} onLayoutChange={diffLayout => env.setSettings(previous => ({ ...previous, diffLayout }))} /></div>}
  </div>;
}

export function Peek({ at, active, env, onPick, onBack, onClose, onTab }: Props) {
  const size = useEdgeResize({ storageKey: 'ade.desk.peek', min: 380, max: 1200, fallback: 620, sign: -1, reserve: 420, rowOf: el => el.closest<HTMLElement>('.desk-body'), measure: el => el.parentElement?.getBoundingClientRect().width ?? 620 });
  const name = at.kind === 'chat' ? at.title : at.files.length > 1 ? `바뀐 파일 ${at.files.length + Math.max(0, at.more ?? 0)}개` : at.files[0].path.split('/').at(-1)!;
  return <aside className="desk-peek" data-kind={at.kind} data-sized={size.width != null || undefined} style={panelWidthStyle('--desk-peek-w', size.width)} aria-label={at.kind === 'chat' ? `채팅 ${name}` : name}
    onKeyDown={event => { if (at.kind === 'diff' && event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); (onBack ?? onClose)(); } }}>
    <PanelResizer label="옆 창 너비 조절 (더블클릭: 기본값)" edge="start" resize={size} min={380} max={1200} />
    <header>{onBack && <IconButton icon="arrowLeft" label="채팅으로 돌아가기" onClick={onBack} />}{at.kind === 'chat' ? <span className="desk-brand" data-agent={at.agent}><Icon name={at.agent} size={13} /></span> : <Icon name="diff" size={14} />}
      <b title={at.kind === 'diff' && at.files.length === 1 ? at.files[0].path : name}>{name}</b><small>{at.kind === 'chat' ? at.project : at.title}</small><span className="spacer" />
      <IconButton icon="externalLink" label={at.kind === 'chat' ? '탭으로 열기' : '편집기에서 열기'} onClick={() => onTab(at)} /><IconButton icon="x" label="닫기" onClick={onClose} /></header>
    <div className="desk-peek-body">{at.kind === 'chat' ? <ChatView key={at.chatId} {...{ at, active, env, onClose }} /> : <DiffPage {...{ at, env, onPick }} />}</div>
  </aside>;
}

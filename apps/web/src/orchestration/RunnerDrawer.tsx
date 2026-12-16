// A runner's conversation, read without leaving the orchestration mode (docs/ORCHESTRATOR.md): the real chat pane bound to the runner's own
// project, with nothing to type into. To talk to the runner the user takes it out into a tab of that project ("ADE 모드에서 열기").
import { memo, useCallback, useEffect, useState } from 'react';
import { api, basename } from '../api';
import { can } from '../transport';
import { ChatPane } from '../ChatPane';
import type { Settings } from '../Editor';
import { Icon, IconButton } from '../Icon';
import type { QuickItem } from '../QuickInput';
import type { Hub } from '../Workspace';
import { RunnerFacts, runnerMark } from './Board';
import { useChatCtx } from './chat-ctx';
import { boardOf, type BoardRunner } from './store';
import { runnerNumbers } from './space-racks';
import { PanelResizer, panelWidthStyle, useEdgeResize } from '../PanelResizer';
import { tintOf } from './TopicParts';
import type { ChatAgent } from '../api';

type Props = {
  orchId: string; runner: BoardRunner; hub: Hub; active: boolean; settings: Settings; onSettingsChange(settings: Settings): void; onOpenSettings(agent?: ChatAgent): void;
  pick(title: string, items: QuickItem[]): Promise<string | null>; report(cause: unknown): void; onOpenInAde(runner: BoardRunner): void; onClose(): void;
  // Closed and fading out (motion.ts useLinger): it stays on screen a moment more and takes no input.
  leaving?: boolean;
};
export const RunnerDrawer = memo(function RunnerDrawer({ orchId, runner, hub, active, settings, onSettingsChange, onOpenSettings, pick, report, onOpenInAde, onClose, leaving }: Props) {
  const ctx = useChatCtx({ hub, projectId: runner.projectId, root: runner.root, settings, onSettingsChange, onOpenSettings, pick, report });
  const noop = useCallback(() => {}, []), mark = runnerMark(runner, boardOf(orchId)?.tasks.find(task => task.id === runner.taskId)), open = runner.state !== 'archived' && can('project/open');
  // 같은 폴더의 러너가 여럿이면 이름이 같다: 스페이스 보기 랙과 같은 번호(R3)로 구분한다.
  const number = runnerNumbers(boardOf(orchId)?.runners ?? [runner]).get(runner.id);
  // The runner's project is opened on the server before the pane asks for the chat (a parked runner's project may be closed), and let go after.
  const [ready, setReady] = useState(false);
  const drawer = useEdgeResize({
    storageKey: 'ade.orch.runnerDrawer', min: 360, max: 1100, fallback: 760, sign: -1, reserve: 72,
    rowOf: el => el.closest<HTMLElement>('.orch-body'),
    measure: el => el.parentElement?.getBoundingClientRect().width ?? 760,
  });
  useEffect(() => {
    let live = true;
    setReady(false);
    void api('orch/runner/view', { id: orchId, runner: runner.id }).then(() => { if (live) setReady(true); }, cause => { if (live) { report(cause); onClose(); } });
    return () => { live = false; void api('orch/runner/rest', { id: orchId, runner: runner.id }).catch(() => {}); };
  }, [orchId, runner.id]);
  return <><div className="orch-drawer-backdrop" aria-hidden="true" data-leaving={leaving || undefined} onClick={onClose} />
  <aside className="orch-drawer" role="complementary" aria-label={`러너 ${runner.title}`} data-agent={runner.agent} {...tintOf(runner.agent, runner.model)} data-leaving={leaving || undefined} inert={leaving || undefined} data-sized={drawer.width != null || undefined} style={panelWidthStyle('--orch-drawer-w', drawer.width)}>
    <PanelResizer label="대화 너비 조절 (더블클릭: 기본값)" edge="start" resize={drawer} min={360} max={1100} />
    <header className="orch-pane-head">
      <Icon name={runner.agent} size={14} />{number !== undefined && <code className="orch-runner-num">R{number}</code>}<strong>{runner.title}</strong><small>{basename(runner.root)}</small>
      <span className="orch-runner-state" data-tone={mark.tone} title={mark.tip}>{mark.icon ? <Icon name={mark.icon} size={12} /> : <i className="orch-dot" aria-hidden="true" />}{mark.label}</span>
      <IconButton icon="x" label="닫기" onClick={onClose} />
    </header>
    <div className="orch-drawer-facts"><RunnerFacts runner={runner} /></div>
    {/* A parked or retired runner has no session: its conversation is still read from disk when the pane opens it. */}
    <div className="orch-drawer-body">
      {!ready && <p className="orch-drawer-wait" role="status">대화를 불러오는 중…</p>}
      {ready && <ChatPane embed="reader" leaf={{ id: runner.chatId, kind: 'chat', agent: runner.agent }} focused={false} zoomed={false} visible={active} ctx={ctx} onFocus={noop} onZoom={noop} onSplit={noop} />}
    </div>
    {/* Where the composer would be: this conversation is only read here, and the way to talk to the runner itself. */}
    <footer className="orch-drawer-foot">
      <Icon name="eye" size={14} /><span>읽기 전용이에요. 지시는 오케스트레이터에게 하면 러너에게 전해져요.</span>
      {open && <button type="button" className="secondary" onClick={() => onOpenInAde(runner)}><Icon name="externalLink" size={13} />ADE 모드에서 직접 말하기</button>}
    </footer>
  </aside></>;
});

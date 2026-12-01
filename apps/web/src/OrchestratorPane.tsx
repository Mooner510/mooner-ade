// The orchestrator tab (docs/ORCHESTRATOR.md): the orchestrator's own chat on the left and, on the right, what it watches: every agent chat of the project
// with what looks wrong with it, what waits on the user, and what the user asked for in each chat. The facts come from the server (orchestrator/overview);
// every button here is the user's own action, so it goes straight to the chat as the user (no agent bus header).
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { ChatPane, type ChatCtx } from './ChatPane';
import { Icon, IconButton } from './Icon';
import type { Leaf } from './api';
import './orchestrator.css';

type Flag = 'approval' | 'question' | 'stalled' | 'limit' | 'error' | 'uncommitted' | 'unpushed';
type Agent = { id: string; agent: 'claude' | 'codex' | 'cursor'; title: string; status: string; role?: string; flags: Flag[]; lastEventAt: number;
  git: { branch: string; dirty: number; unpushed: number } | null; lastRequest: { at: number; text: string; state: string } | null; lastAnswer: { at: number; text: string } | null; finish?: string };
type Waiting = { chatId: string; kind: 'approval' | 'question'; requestId?: string; tool?: string; text: string; at: number };
type Request = { chatId: string; at: number; text: string; state: string };
export type OrchestratorSettings = { auto: boolean; done: 'report' | 'commit' | 'push' | 'pr'; prBase: string; note: string; hourlyCap: number; stallMinutes: number };
type Overview = { agents: Agent[]; waiting: Waiting[]; requests: Request[] };

const FLAG: Record<Flag, string> = { approval: '승인 대기', question: '질문함', stalled: '멈춘 듯함', limit: '사용량 한도', error: '오류', uncommitted: '커밋 안 함', unpushed: '푸시 안 함' };
const STATUS: Record<string, string> = { working: '작업 중', idle: '대기', attention: '확인 필요', closed: '닫힘' };
const REQUEST: Record<string, string> = { working: '진행 중', done: '완료', failed: '실패', unfinished: '마무리 안 됨' };
const DONE: Record<OrchestratorSettings['done'], string> = { report: '보고만', commit: '커밋', push: '커밋하고 자기 브랜치 푸시', pr: '커밋, 푸시, PR 열기' };
const NAME = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor' };
const ago = (at: number) => { const minutes = Math.round((Date.now() - at) / 60_000); return !at ? '' : minutes < 1 ? '방금' : minutes < 60 ? `${minutes}분 전` : `${Math.round(minutes / 60)}시간 전`; };
const STATUS_ASK = 'Report your current status to the user in two or three sentences: what you finished, what is left, and whether anything is blocked or uncommitted.';

export const OrchestratorPane = memo(function OrchestratorPane({ leaf, focused, zoomed, visible, ctx, onFocus, onZoom }: { leaf: Leaf; focused: boolean; zoomed: boolean; visible: boolean; ctx: ChatCtx; onFocus(id: string): void; onZoom(id: string): void }) {
  // The chat opens as the project's orchestrator (the server takes the role only from the window), and it stays in this tab.
  const chatCtx = useMemo<ChatCtx>(() => ({ ...ctx, call: (action, input) => ctx.call(action, action === 'chat/open' ? { ...input, role: 'orchestrator' } : input),
    toTerminal: () => ctx.fail(new Error('오케스트레이터 채팅은 터미널로 옮길 수 없습니다.')) }), [ctx]);
  const [view, setView] = useState<Overview | null>(null), [error, setError] = useState(''), [editing, setEditing] = useState(false);
  const settings = ctx.settings.orchestrator;
  const load = useCallback(() => ctx.call<Overview>('orchestrator/overview').then(next => { setView(next); setError(''); }, cause => setError(cause instanceof Error ? cause.message : String(cause))), [ctx]);
  useEffect(() => { if (!visible) return; void load(); const timer = setInterval(() => void load(), 5000); return () => clearInterval(timer); }, [visible, load]);
  const act = (work: Promise<unknown>) => void work.then(load, ctx.fail);
  const send = (id: string, text: string) => act(ctx.call('chat/send', { id, text }));
  const save = (patch: Partial<OrchestratorSettings>) => ctx.onSettingsChange({ ...ctx.settings, orchestrator: { ...settings, ...patch } });
  const agents = (view?.agents ?? []).filter(agent => agent.id !== leaf.id && agent.role !== 'orchestrator');
  const label = (id: string) => { const found = view?.agents.find(agent => agent.id === id); return found ? found.title || `${NAME[found.agent]} 채팅` : id.slice(0, 8); };

  return <div className="orch">
    <div className="orch-chat"><ChatPane leaf={leaf} focused={focused} zoomed={zoomed} visible={visible} ctx={chatCtx} onFocus={onFocus} onZoom={onZoom} onSplit={() => {}} /></div>
    <aside className="orch-panel" aria-label="오케스트레이터 패널">
      <header className="orch-head">
        <strong>에이전트 {agents.length}</strong>
        <div className="orch-mode" role="group" aria-label="모드">
          {([false, true] as const).map(auto => <button key={String(auto)} type="button" aria-pressed={settings.auto === auto} onClick={() => save({ auto })}>{auto ? '자동' : '수동'}</button>)}
        </div>
        <IconButton icon="settings" label="오케스트레이터 설정" onClick={() => setEditing(value => !value)} />
      </header>
      {editing && <OrchestratorSettingsForm value={settings} onSave={next => { save(next); setEditing(false); }} />}
      {error && <p className="orch-error">{error}</p>}

      {!!view?.waiting.length && <section className="orch-section">
        <h3>기다리는 것</h3>
        {view.waiting.map(item => <WaitingItem key={`${item.chatId}:${item.requestId ?? item.at}`} item={item} chat={label(item.chatId)}
          onOpen={() => { const found = view.agents.find(agent => agent.id === item.chatId); if (found) void ctx.resumeChat(found.id, found.agent).catch(ctx.fail); }}
          onApprove={allow => act(ctx.call('chat/approve', { id: item.chatId, requestId: item.requestId, allow }))} onReply={text => send(item.chatId, text)} />)}
      </section>}

      <section className="orch-section">
        <h3>에이전트</h3>
        {!agents.length && <p className="orch-empty">이 프로젝트에 열린 다른 채팅이 없습니다.</p>}
        {agents.map(agent => <article key={agent.id} className="orch-card" data-flagged={agent.flags.length > 0 || undefined}>
          <div className="orch-card-head">
            <span className="orch-agent" data-agent={agent.agent}>{NAME[agent.agent]}</span>
            <strong title={agent.title}>{agent.title || `${NAME[agent.agent]} 채팅`}</strong>
            <span className="orch-status" data-status={agent.status}>{STATUS[agent.status] ?? agent.status}</span>
          </div>
          {agent.flags.length > 0 && <div className="orch-flags">{agent.flags.map(flag => <span key={flag} className="orch-flag" data-flag={flag}>{FLAG[flag]}</span>)}</div>}
          {agent.lastRequest && <p className="orch-line" title={agent.lastRequest.text}><Icon name="chat" size={12} />{agent.lastRequest.text}</p>}
          {agent.lastAnswer && <p className="orch-line orch-answer" title={agent.lastAnswer.text}>{agent.lastAnswer.text}</p>}
          <div className="orch-card-foot">
            {agent.git && <span className="orch-git" title="브랜치, 미커밋 파일, 푸시 안 한 커밋">{agent.git.branch}{agent.git.dirty > 0 && ` ●${agent.git.dirty}`}{agent.git.unpushed > 0 && ` ↑${agent.git.unpushed}`}</span>}
            <span className="orch-time">{ago(agent.lastEventAt)}</span>
            <span className="orch-actions">
              <button type="button" onClick={() => void ctx.resumeChat(agent.id, agent.agent).catch(ctx.fail)}>열기</button>
              {agent.status === 'idle' && <button type="button" onClick={() => send(agent.id, STATUS_ASK)}>상태 묻기</button>}
              {agent.finish && agent.status === 'idle' && <button type="button" onClick={() => send(agent.id, agent.finish!)}>마무리 요청</button>}
              {agent.status === 'working' && <button type="button" onClick={() => act(ctx.call('chat/interrupt', { id: agent.id }))}>중단</button>}
            </span>
          </div>
        </article>)}
      </section>

      {!!view?.requests.length && <section className="orch-section">
        <h3>요청 목록</h3>
        <ul className="orch-requests">{view.requests.map(request => <li key={`${request.chatId}:${request.at}`} data-state={request.state}>
          <span className="orch-request-state">{REQUEST[request.state] ?? request.state}</span>
          <span className="orch-request-text" title={request.text}>{request.text}</span>
          <small>{label(request.chatId)}, {ago(request.at)}</small>
        </li>)}</ul>
      </section>}
    </aside>
  </div>;
});

function WaitingItem({ item, chat, onOpen, onApprove, onReply }: { item: Waiting; chat: string; onOpen(): void; onApprove(allow: boolean): void; onReply(text: string): void }) {
  const [reply, setReply] = useState('');
  // A question tool (AskUserQuestion and the like) has its own choices: it is answered in the chat itself.
  const question = item.kind === 'question', choice = item.kind === 'approval' && /question|input/i.test(item.tool ?? '');
  return <div className="orch-waiting">
    <p><b>{chat}</b> {question || choice ? '질문' : item.tool}</p>
    <p className="orch-line" title={item.text}>{item.text}</p>
    <div className="orch-actions">
      {question && <form onSubmit={event => { event.preventDefault(); if (reply.trim()) { onReply(reply.trim()); setReply(''); } }}>
        <input value={reply} onChange={event => setReply(event.target.value)} placeholder="답하기" aria-label={`${chat}에 답하기`} />
      </form>}
      {item.kind === 'approval' && !choice && <><button type="button" onClick={() => onApprove(true)}>허용</button><button type="button" onClick={() => onApprove(false)}>거부</button></>}
      <button type="button" onClick={onOpen}>열기</button>
    </div>
  </div>;
}

function OrchestratorSettingsForm({ value, onSave }: { value: OrchestratorSettings; onSave(next: OrchestratorSettings): void }) {
  const [draft, setDraft] = useState(value);
  const set = (patch: Partial<OrchestratorSettings>) => setDraft(previous => ({ ...previous, ...patch }));
  const number = (raw: string, min: number, max: number, fallback: number) => { const parsed = Number.parseInt(raw, 10); return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback; };
  return <form className="orch-settings" onSubmit={event => { event.preventDefault(); onSave(draft); }}>
    <label>끝났다면서 마무리하지 않은 채팅<select value={draft.done} onChange={event => set({ done: event.target.value as OrchestratorSettings['done'] })}>
      {(Object.keys(DONE) as OrchestratorSettings['done'][]).map(key => <option key={key} value={key}>{DONE[key]}</option>)}</select></label>
    {draft.done === 'pr' && <label>PR 대상 브랜치<input value={draft.prBase} placeholder="develop" pattern="[\w./-]{0,100}" onChange={event => set({ prBase: event.target.value })} /></label>}
    <label>요청에 덧붙일 말<textarea rows={3} maxLength={1000} value={draft.note} placeholder="예: 커밋 메시지는 한국어로" onChange={event => set({ note: event.target.value })} /></label>
    <div className="orch-settings-row">
      <label>멈춤 판단(분)<input type="number" min={2} max={120} value={draft.stallMinutes} onChange={event => set({ stallMinutes: number(event.target.value, 2, 120, draft.stallMinutes) })} /></label>
      <label>자동 실행 한도(시간당)<input type="number" min={1} max={120} value={draft.hourlyCap} onChange={event => set({ hourlyCap: number(event.target.value, 1, 120, draft.hourlyCap) })} /></label>
    </div>
    <button type="submit" className="primary">저장</button>
  </form>;
}

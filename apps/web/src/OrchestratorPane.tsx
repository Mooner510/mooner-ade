// The orchestrator tab (docs/ORCHESTRATOR.md): the orchestrator's own chat on the left and, on the right, what it watches: every agent chat of the project
// with what looks wrong with it, what waits on the user, and what the user asked for in each chat. The facts come from the server (orchestrator/overview);
// every button here is the user's own action, so it goes straight to the chat as the user (no agent bus header).
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { ChatPane, type ChatCtx } from './ChatPane';
import { Icon, IconButton, type IconName } from './Icon';
import type { Leaf } from './api';
import './orchestrator.css';

type Flag = 'approval' | 'question' | 'stalled' | 'limit' | 'error' | 'uncommitted' | 'unpushed';
type AgentKind = 'claude' | 'codex' | 'cursor';
type Agent = { id: string; agent: AgentKind; title: string; status: string; role?: string; flags: Flag[]; lastEventAt: number;
  git: { branch: string; dirty: number; unpushed: number } | null; lastRequest: { at: number; text: string; state: string } | null; lastAnswer: { at: number; text: string } | null; finish?: string };
type Waiting = { chatId: string; kind: 'approval' | 'question'; requestId?: string; tool?: string; text: string; at: number };
type Request = { chatId: string; at: number; text: string; state: string };
export type OrchestratorSettings = { auto: boolean; done: 'report' | 'commit' | 'push' | 'pr'; prBase: string; note: string; hourlyCap: number; stallMinutes: number };
type Overview = { agents: Agent[]; waiting: Waiting[]; requests: Request[] };
type Filter = 'all' | 'flagged' | 'working' | 'idle';

const FLAG: Record<Flag, { text: string; icon: IconName; tone: 'ask' | 'error' | 'warn' }> = {
  approval: { text: '승인 대기', icon: 'shield', tone: 'ask' }, question: { text: '질문함', icon: 'chat', tone: 'ask' },
  stalled: { text: '멈춘 듯함', icon: 'clock', tone: 'error' }, limit: { text: '사용량 한도', icon: 'block', tone: 'error' }, error: { text: '오류', icon: 'error', tone: 'error' },
  uncommitted: { text: '커밋 안 함', icon: 'commit', tone: 'warn' }, unpushed: { text: '푸시 안 함', icon: 'push', tone: 'warn' }
};
// Most urgent first: what only the user can answer, then what broke, then what was left unfinished.
const URGENCY: Record<Flag, number> = { approval: 0, question: 0, error: 1, stalled: 1, limit: 1, uncommitted: 2, unpushed: 2 };
const STATUS: Record<string, string> = { working: '작업 중', idle: '쉬는 중', attention: '확인 필요', closed: '닫힘' };
const REQUEST: Record<string, string> = { working: '진행 중', done: '완료', failed: '실패', unfinished: '마무리 안 됨' };
const DONE: Record<OrchestratorSettings['done'], { text: string; detail: string }> = {
  report: { text: '보고만', detail: '알리기만 합니다' }, commit: { text: '커밋', detail: '프로젝트 규칙대로 커밋' },
  push: { text: '커밋하고 푸시', detail: '자기 브랜치에 푸시' }, pr: { text: 'PR까지', detail: '커밋, 푸시, PR 열기' }
};
const NAME: Record<AgentKind, string> = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor' };
const EXAMPLES = ['열린 채팅들이 어디까지 했는지 정리해 줘', '커밋 안 한 채팅을 찾아 마무리시켜 줘', '새 채팅을 열어 테스트를 돌리고 결과 알려 줘'];
const ago = (at: number) => { const minutes = Math.round((Date.now() - at) / 60_000); return !at ? '' : minutes < 1 ? '방금' : minutes < 60 ? `${minutes}분 전` : minutes < 1440 ? `${Math.round(minutes / 60)}시간 전` : `${Math.round(minutes / 1440)}일 전`; };
const STATUS_ASK = 'Report your current status to the user in two or three sentences: what you finished, what is left, and whether anything is blocked or uncommitted.';
const PANEL_KEY = 'ade.orchestrator.panel', REQUESTS_SHOWN = 5;
// A chat named after its first request needs no name under that request.
const sameText = (title: string, text: string) => title.slice(0, 30) === text.replace(/\s+/g, ' ').trim().slice(0, 30);
const urgency = (agent: Agent) => Math.min(agent.flags.length ? Math.min(...agent.flags.map(flag => URGENCY[flag])) : 9, agent.status === 'working' ? 3 : 9);
const matches = (agent: Agent, filter: Filter) => filter === 'all' || (filter === 'flagged' ? agent.flags.length > 0 : filter === 'working' ? agent.status === 'working' : agent.status !== 'working' && !agent.flags.length);

export const OrchestratorPane = memo(function OrchestratorPane({ leaf, focused, zoomed, visible, ctx, onFocus, onZoom }: { leaf: Leaf; focused: boolean; zoomed: boolean; visible: boolean; ctx: ChatCtx; onFocus(id: string): void; onZoom(id: string): void }) {
  // The chat opens as the project's orchestrator (the server takes the role only from the window), and it stays in this tab.
  const chatCtx = useMemo<ChatCtx>(() => ({ ...ctx, call: (action, input) => ctx.call(action, action === 'chat/open' ? { ...input, role: 'orchestrator' } : input),
    toTerminal: () => ctx.fail(new Error('오케스트레이터 채팅은 터미널로 옮길 수 없습니다.')) }), [ctx]);
  const [view, setView] = useState<Overview | null>(null), [error, setError] = useState(''), [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(() => localStorage.getItem(PANEL_KEY) !== 'closed'), [filter, setFilter] = useState<Filter>('all'), [allRequests, setAllRequests] = useState(false);
  const settings = ctx.settings.orchestrator;
  const load = useCallback(() => ctx.call<Overview>('orchestrator/overview').then(next => { setView(next); setError(''); }, cause => setError(cause instanceof Error ? cause.message : String(cause))), [ctx]);
  useEffect(() => { if (!visible) return; void load(); const timer = setInterval(() => void load(), 5000); return () => clearInterval(timer); }, [visible, load]);
  const toggle = (next: boolean) => { setOpen(next); localStorage.setItem(PANEL_KEY, next ? 'open' : 'closed'); };
  const act = (work: Promise<unknown>) => void work.then(load, ctx.fail);
  const send = (id: string, text: string) => act(ctx.call('chat/send', { id, text }));
  const save = (patch: Partial<OrchestratorSettings>) => ctx.onSettingsChange({ ...ctx.settings, orchestrator: { ...settings, ...patch } });
  const openChat = (id: string) => { const found = view?.agents.find(agent => agent.id === id); if (found) void ctx.resumeChat(found.id, found.agent).catch(ctx.fail); };
  const ask = (text: string) => window.dispatchEvent(new CustomEvent('ade:ui-prefill', { detail: { chatId: leaf.id, text, replace: true } }));
  const agents = useMemo(() => (view?.agents ?? []).filter(agent => agent.id !== leaf.id && agent.role !== 'orchestrator')
    .sort((a, b) => urgency(a) - urgency(b) || b.lastEventAt - a.lastEventAt), [view, leaf.id]);
  const counts = { flagged: agents.filter(agent => matches(agent, 'flagged')).length, working: agents.filter(agent => matches(agent, 'working')).length, idle: agents.filter(agent => matches(agent, 'idle')).length };
  const shown = agents.filter(agent => matches(agent, filter)), waiting = view?.waiting ?? [], requests = view?.requests ?? [];
  const label = (id: string) => { const found = view?.agents.find(agent => agent.id === id); return found ? found.title || `${NAME[found.agent]} 채팅` : id.slice(0, 8); };
  const alerts = new Set([...waiting.map(item => item.chatId), ...agents.filter(agent => agent.flags.length).map(agent => agent.id)]).size;

  return <div className="orch" data-panel={open ? 'open' : 'closed'}>
    <div className="orch-chat"><ChatPane leaf={leaf} focused={focused} zoomed={zoomed} visible={visible} ctx={chatCtx} onFocus={onFocus} onZoom={onZoom} onSplit={() => {}} /></div>
    {!open && <aside className="orch-rail" aria-label="오케스트레이터 패널">
      <IconButton icon="chevronsLeft" label="패널 열기" onClick={() => toggle(true)} />
      {alerts > 0 && <span className="orch-count" data-tone="ask" title="확인 필요">{alerts}</span>}
      {counts.working > 0 && <span className="orch-dot" data-status="working" title={`작업 중 ${counts.working}`} />}
    </aside>}
    {open && <aside className="orch-panel" aria-label="오케스트레이터 패널">
      <header className="orch-head">
        <div className="orch-head-row">
          <div className="orch-mode" role="group" aria-label="모드" data-mode={settings.auto ? 'auto' : 'manual'}>
            <button type="button" aria-pressed={!settings.auto} title="사용자가 시킬 때만" onClick={() => save({ auto: false })}><Icon name="person" size={12} />수동</button>
            <button type="button" aria-pressed={settings.auto} title="찾은 일을 알아서 처리" onClick={() => save({ auto: true })}><Icon name="sparkles" size={12} />자동</button>
          </div>
          <span className="orch-spacer" />
          <IconButton icon="settings" label="설정" pressed={editing} onClick={() => setEditing(value => !value)} />
          <IconButton icon="chevronsRight" label="패널 닫기" onClick={() => toggle(false)} />
        </div>
        {agents.length > 0 && <div className="orch-filters" role="group" aria-label="에이전트 거르기">
          {([['all', '전체', agents.length], ['flagged', '확인 필요', counts.flagged], ['working', '작업 중', counts.working], ['idle', '쉬는 중', counts.idle]] as const).map(([key, text, count]) =>
            <button key={key} type="button" data-filter={key} data-count={count} aria-pressed={filter === key} onClick={() => setFilter(filter === key ? 'all' : key)}>
              {key !== 'all' && <span className="orch-dot" data-status={key === 'flagged' ? 'attention' : key} />}{text}<b>{count}</b>
            </button>)}
        </div>}
      </header>
      {/* Kept mounted so it can slide shut; a fresh key on each opening starts the draft from the saved settings. */}
      <div className="orch-collapse" data-open={editing || undefined} inert={!editing}><div>
        <OrchestratorSettingsForm key={String(editing)} value={settings} onCancel={() => setEditing(false)} onSave={next => { save(next); setEditing(false); }} />
      </div></div>
      {error && <p className="orch-error"><Icon name="alert" size={13} />{error}</p>}

      {!view && !error && <div className="orch-section" aria-busy="true">{[0, 1, 2].map(key => <div key={key} className="orch-card orch-skeleton" />)}</div>}

      {waiting.length > 0 && <section className="orch-section">
        <h3><Icon name="bell" size={12} />나를 기다리는 것<span className="orch-count" data-tone="ask">{waiting.length}</span></h3>
        {waiting.map(item => <WaitingItem key={`${item.chatId}:${item.requestId ?? item.at}`} item={item} chat={label(item.chatId)} onOpen={() => openChat(item.chatId)}
          onApprove={allow => act(ctx.call('chat/approve', { id: item.chatId, requestId: item.requestId, allow }))} onReply={text => send(item.chatId, text)} />)}
      </section>}

      {view && <section className="orch-section">
        <h3><Icon name="layers" size={12} />에이전트</h3>
        {!agents.length ? <div className="orch-empty">
          <span className="orch-empty-mark"><Icon name="bot" size={22} /></span>
          <strong>감독할 채팅이 없습니다</strong>
          <p>왼쪽에 할 일을 말하면 맞는 채팅에 맡기거나 새 채팅을 엽니다.</p>
          <div className="orch-examples">{EXAMPLES.map(text => <button key={text} type="button" onClick={() => ask(text)}><Icon name="arrowRight" size={12} />{text}</button>)}</div>
        </div> : !shown.length ? <p className="orch-none">해당하는 채팅이 없습니다.</p>
          : shown.map(agent => <AgentCard key={agent.id} agent={agent} onOpen={() => openChat(agent.id)} onSend={text => send(agent.id, text)} onStop={() => act(ctx.call('chat/interrupt', { id: agent.id }))} />)}
      </section>}

      {requests.length > 0 && <section className="orch-section">
        <h3><Icon name="book" size={12} />요청 목록<span className="orch-count">{requests.length}</span></h3>
        <ul className="orch-requests">{(allRequests ? requests : requests.slice(0, REQUESTS_SHOWN)).map(request => <li key={`${request.chatId}:${request.at}`}>
          <button type="button" data-state={request.state} onClick={() => openChat(request.chatId)}>
            <span className="orch-request-state"><span className="orch-dot" data-status={request.state} />{REQUEST[request.state] ?? request.state}</span>
            <span className="orch-request-text" title={request.text}>{request.text}</span>
            <small>{!sameText(label(request.chatId), request.text) && <span>{label(request.chatId)}</span>}<time>{ago(request.at)}</time></small>
          </button>
        </li>)}</ul>
        {requests.length > REQUESTS_SHOWN && <button type="button" className="orch-more" onClick={() => setAllRequests(value => !value)}>
          {allRequests ? '접기' : `${requests.length - REQUESTS_SHOWN}개 더 보기`}<Icon name={allRequests ? 'arrowUp' : 'chevronDown'} size={12} /></button>}
      </section>}
    </aside>}
  </div>;
});

function AgentCard({ agent, onOpen, onSend, onStop }: { agent: Agent; onOpen(): void; onSend(text: string): void; onStop(): void }) {
  const status = agent.flags.length && agent.status !== 'working' ? 'attention' : agent.status, idle = agent.status === 'idle';
  return <article className="orch-card" data-status={status} data-tone={agent.flags.length ? FLAG[agent.flags.reduce((a, b) => URGENCY[a] <= URGENCY[b] ? a : b)].tone : undefined}>
    <button type="button" className="orch-card-head" onClick={onOpen} title="채팅 열기">
      <span className="orch-dot" data-status={status} />
      <Icon name={agent.agent} size={14} />
      <strong>{agent.title || `${NAME[agent.agent]} 채팅`}</strong>
      <span className="orch-time">{agent.status === 'working' ? '작업 중' : ago(agent.lastEventAt) || STATUS[agent.status]}</span>
    </button>
    {agent.flags.length > 0 && <div className="orch-flags">{agent.flags.map(flag => <span key={flag} className="orch-flag" data-tone={FLAG[flag].tone}><Icon name={FLAG[flag].icon} size={11} />{FLAG[flag].text}</span>)}</div>}
    {agent.lastRequest && <p className="orch-line" title={agent.lastRequest.text}><Icon name="person" size={12} /><span>{agent.lastRequest.text}</span></p>}
    {agent.lastAnswer && <p className="orch-line orch-answer" title={agent.lastAnswer.text}><Icon name="bot" size={12} /><span>{agent.lastAnswer.text}</span></p>}
    <div className="orch-card-foot">
      {agent.git && <span className="orch-git"><Icon name="branch" size={11} /><span className="orch-branch">{agent.git.branch}</span>
        {agent.git.dirty > 0 && <span className="orch-git-chip" title="커밋 안 한 파일"><Icon name="edit" size={10} />{agent.git.dirty}</span>}
        {agent.git.unpushed > 0 && <span className="orch-git-chip" title="푸시 안 한 커밋"><Icon name="arrowUp" size={10} />{agent.git.unpushed}</span>}</span>}
      <span className="orch-actions">
        {agent.finish && idle && <button type="button" className="orch-primary" onClick={() => onSend(agent.finish!)}><Icon name="commit" size={12} />마무리 요청</button>}
        {agent.status === 'working' && <button type="button" className="orch-danger" onClick={onStop}><Icon name="stop" size={12} />중단</button>}
        {idle && <IconButton icon="chat" label="상태 묻기" size={13} onClick={() => onSend(STATUS_ASK)} />}
      </span>
    </div>
  </article>;
}

function WaitingItem({ item, chat, onOpen, onApprove, onReply }: { item: Waiting; chat: string; onOpen(): void; onApprove(allow: boolean): void; onReply(text: string): void }) {
  const [reply, setReply] = useState('');
  // A question tool (AskUserQuestion and the like) has its own choices: it is answered in the chat itself.
  const question = item.kind === 'question', choice = item.kind === 'approval' && /question|input/i.test(item.tool ?? '');
  const submit = () => { if (reply.trim()) { onReply(reply.trim()); setReply(''); } };
  return <div className="orch-waiting" data-kind={question || choice ? 'question' : 'approval'}>
    <button type="button" className="orch-waiting-head" onClick={onOpen} title="채팅 열기">
      <Icon name={question || choice ? 'chat' : 'shield'} size={12} /><b>{chat}</b><span className="orch-waiting-kind">{question || choice ? '질문' : item.tool}</span><span className="orch-time">{ago(item.at)}</span>
    </button>
    <p className="orch-line" title={item.text}><span>{item.text}</span></p>
    {question && <form className="orch-reply" onSubmit={event => { event.preventDefault(); submit(); }}>
      <input value={reply} onChange={event => setReply(event.target.value)} placeholder="답하기" aria-label="답하기"
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }} />
      <IconButton icon="send" label="보내기" size={13} disabled={!reply.trim()} onClick={submit} />
    </form>}
    {item.kind === 'approval' && <div className="orch-actions">
      {choice ? <button type="button" className="orch-primary" onClick={onOpen}>채팅에서 고르기</button>
        : <><button type="button" onClick={() => onApprove(false)}>거부</button><button type="button" className="orch-primary" onClick={() => onApprove(true)}><Icon name="check" size={12} />허용</button></>}
    </div>}
  </div>;
}

function OrchestratorSettingsForm({ value, onSave, onCancel }: { value: OrchestratorSettings; onSave(next: OrchestratorSettings): void; onCancel(): void }) {
  const [draft, setDraft] = useState(value);
  const set = (patch: Partial<OrchestratorSettings>) => setDraft(previous => ({ ...previous, ...patch }));
  const number = (raw: string, min: number, max: number, fallback: number) => { const parsed = Number.parseInt(raw, 10); return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback; };
  return <form className="orch-settings" onSubmit={event => { event.preventDefault(); onSave(draft); }}>
    <fieldset>
      <legend>끝났다면서 마무리하지 않은 채팅</legend>
      <div className="orch-choices">{(Object.keys(DONE) as OrchestratorSettings['done'][]).map(key => <label key={key} data-checked={draft.done === key || undefined}>
        <input type="radio" name="orch-done" checked={draft.done === key} onChange={() => set({ done: key })} /><b>{DONE[key].text}</b><small>{DONE[key].detail}</small>
      </label>)}</div>
    </fieldset>
    {draft.done === 'pr' && <label className="orch-field">PR 대상 브랜치<input value={draft.prBase} placeholder="develop" pattern="[\w./-]{0,100}" onChange={event => set({ prBase: event.target.value })} /></label>}
    <label className="orch-field">요청에 덧붙일 말<textarea rows={2} maxLength={1000} value={draft.note} placeholder="예: 커밋 메시지는 한국어로" onChange={event => set({ note: event.target.value })} /></label>
    <div className="orch-settings-row">
      <label className="orch-field">멈춤 판단<span className="orch-unit"><input type="number" min={2} max={120} value={draft.stallMinutes} onChange={event => set({ stallMinutes: number(event.target.value, 2, 120, draft.stallMinutes) })} />분</span></label>
      <label className="orch-field">자동 실행 한도<span className="orch-unit"><input type="number" min={1} max={120} value={draft.hourlyCap} onChange={event => set({ hourlyCap: number(event.target.value, 1, 120, draft.hourlyCap) })} />회/시간</span></label>
    </div>
    <div className="orch-settings-foot"><button type="button" onClick={onCancel}>취소</button><button type="submit" className="orch-primary">저장</button></div>
  </form>;
}

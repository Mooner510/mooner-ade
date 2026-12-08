import { Icon } from './Icon';
import { useCliUpdate, type CliAgent } from './claude-update';

const NAME: Record<CliAgent, string> = { claude: 'Claude Code', codex: 'Codex' };

// The CLI's version and its update, in Settings › AI 툴 › Claude Code / Codex. Nothing is shown in the chats nor on the settings
// button: a newer CLI is told here only (a dot outside would lead to nothing marked inside). Running chats and terminals keep the version they started with; only sessions started afterwards use the new one.
export function CliUpdateRow({ agent }: { agent: CliAgent }) {
  const { status, run, update, dismiss } = useCliUpdate(agent);
  const name = NAME[agent];
  if (!status?.installed && run.phase === 'idle') return null;
  const text = run.phase === 'running' ? `${name}를 업데이트하는 중…`
    : run.phase === 'done' ? (run.changed ? `${run.before} → ${run.after} 업데이트 완료` : `${run.after ?? status?.current ?? ''} 이미 최신입니다`)
    : run.phase === 'failed' ? `업데이트하지 못했습니다${run.message ? `: ${run.message}` : ''}`
    : status?.outdated && status.latest ? `v${status.current} → v${status.latest} 업데이트 가능` : `v${status?.current ?? '?'} 최신`;
  return <div className="cli-update-row" role="status">
    <span className={run.phase === 'failed' ? 'err' : 'muted'}>{text}</span>
    {run.phase === 'done' || run.phase === 'failed' ? <button type="button" onClick={dismiss}>확인</button>
      : status?.outdated && <button type="button" className="primary" disabled={run.phase === 'running'} onClick={() => void update()}>업데이트</button>}
  </div>;
}

/** The "update available" bar itself, without the update store behind it (the patch notes draw it for show). */
export function CliUpdateBar({ name, current, latest, onUpdate, onSnooze }: { name: string; current: string; latest: string; onUpdate(): void; onSnooze(): void }) {
  return <div className="chat-update" role="status"><Icon name="download" size={13} />
    <span className="chat-update-text chat-update-title">{`${name} 업데이트 가능 (v${current} -> v${latest})`}</span>
    <button type="button" className="primary" onClick={onUpdate}>업데이트</button>
    <button type="button" onClick={onSnooze}>나중에</button></div>;
}

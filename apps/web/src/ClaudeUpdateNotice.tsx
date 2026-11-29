import { Icon } from './Icon';
import { useCliUpdate, type CliAgent } from './claude-update';

const NAME: Record<CliAgent, string> = { claude: 'Claude Code', codex: 'Codex' };

// A slim bar under a Claude or Codex chat's title: a newer CLI exists (or the update just ran). Running chats and terminals keep the
// version they started with; only sessions started afterwards use the new one, so updating never interrupts anything.
export function CliUpdateNotice({ agent }: { agent: CliAgent }) {
  const { status, run, update, dismiss, snoozed, snooze } = useCliUpdate(agent);
  const name = NAME[agent];
  if (run.phase === 'running') return <div className="chat-update" role="status"><Icon name="refresh" size={13} /><span className="chat-update-text">{name}를 업데이트하는 중…</span></div>;
  if (run.phase === 'done') return <div className="chat-update done" role="status"><Icon name="check" size={13} />
    <span className="chat-update-text">{run.changed ? `${name} ${run.before} → ${run.after} 업데이트 완료` : `${name} ${run.after ?? ''} 이미 최신입니다`}</span>
    <button type="button" onClick={dismiss}>닫기</button></div>;
  if (run.phase === 'failed') return <div className="chat-update failed" role="alert"><Icon name="alert" size={13} />
    <span className="chat-update-text">업데이트하지 못했습니다{run.message && <small>{run.message}</small>}</span>
    <button type="button" onClick={() => void update()}>다시 시도</button><button type="button" onClick={dismiss}>닫기</button></div>;
  if (!status?.outdated || !status.current || !status.latest || snoozed()) return null;
  return <CliUpdateBar name={name} current={status.current} latest={status.latest} onUpdate={() => void update()} onSnooze={snooze} />;
}

/** The "update available" bar itself, without the update store behind it (the patch notes draw it for show). */
export function CliUpdateBar({ name, current, latest, onUpdate, onSnooze }: { name: string; current: string; latest: string; onUpdate(): void; onSnooze(): void }) {
  return <div className="chat-update" role="status"><Icon name="download" size={13} />
    <span className="chat-update-text chat-update-title">{`${name} 업데이트 가능 (v${current} -> v${latest})`}</span>
    <button type="button" className="primary" onClick={onUpdate}>업데이트</button>
    <button type="button" onClick={onSnooze}>나중에</button></div>;
}

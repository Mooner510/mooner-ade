// The card over the composer while a turn the provider's plan limit cut off waits (server chat-resume.js): when the limit starts over, whether the chat goes on
// by itself then, and once it has started over, a button to go on now.
import { useEffect, useState } from 'react';
import { dayClock, limitName, type LimitWait } from './chat-model';
import './chat-limit-wait.css';

export function LimitWaitCard({ wait, onToggle, onResume }: { wait: LimitWait; onToggle(on: boolean): Promise<unknown>; onResume(): Promise<unknown> }) {
  const [now, setNow] = useState(Date.now), [asked, setAsked] = useState<boolean | null>(null), [going, setGoing] = useState(false);
  const over = now >= wait.resetsAt, on = asked ?? wait.on;
  useEffect(() => { if (over) return; const timer = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(timer); }, [over]);
  useEffect(() => setAsked(null), [wait.on]); // the server's word is in: what was asked for is no longer ahead of it
  const time = dayClock(new Date(wait.resetsAt));
  // Another account takes the work over (여러 계정 돌려쓰기): nothing to wait for and nothing to choose.
  if (wait.moving) return <div className="chat-limit-wait" role="status"><span><b>{wait.limit === 'token' ? '계정의 토큰이 만료되었거나 취소됐어요' : `${limitName(wait.limit)}에 도달했어요`}</b>다른 계정으로 바꿔 이어서 진행해요. 백그라운드 작업이 남아 있으면 끝난 뒤에 바꿔요.</span></div>;
  return <div className="chat-limit-wait" role="status">
    <span><b>{wait.all ? (over ? '한도가 초기화된 계정이 있어요' : '돌려쓰는 계정이 모두 한도에 도달해 멈췄어요') : over ? `${limitName(wait.limit)}가 초기화됐어요` : `${limitName(wait.limit)}에 도달해 멈췄어요`}</b>
      {over ? (on ? '곧 이어서 진행해요.' : '멈춘 작업을 이어서 할 수 있어요.') : `${time}에 ${wait.all ? '가장 먼저 ' : ''}초기화돼요.${on ? ' ADE가 켜져 있으면 그때 이어서 진행해요.' : ''}`}</span>
    {over && !on ? <button type="button" disabled={going} onClick={() => { setGoing(true); void onResume().finally(() => setGoing(false)); }}>이어서 하기</button>
      : <label>초기화되면 이어서 하기<input type="checkbox" role="switch" checked={on} onChange={event => { const next = event.target.checked; setAsked(next); onToggle(next).catch(() => setAsked(null)); }} /></label>}
  </div>;
}

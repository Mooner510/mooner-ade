import { useCallback, useEffect, useState } from 'react';
import { Icon } from './Icon';

type Tool = { name: string; description?: string };
type Server = { name: string; status: string; error?: string; config?: { type?: string }; tools?: Tool[]; actions?: string[] };
export type McpCall = (input: Record<string, unknown>) => Promise<any>;

const STATUS: Record<string, [label: string, tone: string]> = {
  connected: ['연결됨', 'ok'], pending: ['연결 중…', 'warn'], failed: ['연결 실패', 'err'], 'needs-auth': ['로그인 필요', 'warn'], disabled: ['꺼짐', 'off'], inactive: ['대기 중', 'off'], unknown: ['상태 미확인', 'off']
};

export function McpCard({ call }: { call: McpCall }) {
  const [servers, setServers] = useState<Server[] | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState<{ server: string; action: string } | null>(null), [open, setOpen] = useState(''), [signing, setSigning] = useState(false), [loading, setLoading] = useState(true), [waited, setWaited] = useState(0), [note, setNote] = useState('');
  // `quiet` is the card's own polling: it must not make the spinner flash every 1.5 s. The first read (the CLI may still be starting) and a manual refresh show it.
  const refresh = useCallback((quiet = false) => {
    if (!quiet) setLoading(true);
    return call({ action: 'status' }).then((result): Server[] => { setServers(result.servers); return result.servers; }, (reason: Error) => { setError(reason.message); return [] as Server[]; }).finally(() => { if (!quiet) setLoading(false); });
  }, [call]);
  useEffect(() => { void refresh(); }, [refresh]);
  // How long the read has taken, so a slow start reads as "still working" and not as "stuck".
  useEffect(() => { if (!loading) { setWaited(0); return; } const timer = setInterval(() => setWaited(value => value + 1), 1000); return () => clearInterval(timer); }, [loading]);
  // A server that is still connecting, or whose browser sign-in is open, settles on its own: look again until it has (a sign-in is given up on after 2 minutes).
  const waiting = signing || servers?.some(server => server.status === 'pending') === true;
  useEffect(() => { if (!waiting) return; const timer = setInterval(() => void refresh(true), 1500); return () => clearInterval(timer); }, [waiting, refresh]);
  useEffect(() => { if (!signing) return; const timer = setTimeout(() => setSigning(false), 120000); return () => clearTimeout(timer); }, [signing]);
  useEffect(() => { if (signing && servers && !servers.some(server => server.status === 'needs-auth')) setSigning(false); }, [signing, servers]);

  // The outcome of an action stays visible for a few seconds, so a quick one is not mistaken for a click that did nothing.
  useEffect(() => { if (!note) return; const timer = setTimeout(() => setNote(''), 4000); return () => clearTimeout(timer); }, [note]);
  const run = async (server: string, input: Record<string, unknown>, done?: (result: any) => void, finished = '') => {
    setBusy({ server, action: input.action === 'toggle' ? (input.enabled ? 'on' : 'off') : String(input.action) }); setError(''); setNote('');
    let failed = false;
    try { done?.((await call({ server, ...input })).result); if (finished) setNote(`${server}: ${finished}`); } catch (reason) { failed = true; setError(`${server}: ${(reason as Error).message}`); }
    // The CLI can still report the old state for a moment after it answered a toggle: look again (up to ~3 s) until the server shows the state asked for, so the row does not flip back.
    if (input.action === 'toggle' && !failed) for (let tries = 0; tries < 6; tries++) {
      const now = (await refresh(true)).find(entry => entry.name === server)?.status;
      if (input.enabled ? now !== 'disabled' : now === 'disabled') break;
      await new Promise(resolve => setTimeout(resolve, 500));
    } else await refresh(true);
    setBusy(null);
  };
  const BUSY: Record<string, string> = { reconnect: '연결하는 중…', on: '켜는 중…', off: '끄는 중…', auth: '준비하는 중…', clearAuth: '해제하는 중…' };
  const signIn = (server: string) => run(server, { action: 'auth' }, result => { if (result?.authUrl) { window.open(result.authUrl, '_blank', 'noopener'); setSigning(true); } });
  const connected = servers?.filter(server => server.status === 'connected').length ?? 0;
  return <div className="chat-row mcp-card" role="region" aria-label="MCP 서버"><div className="mc">
    <header className="mc-head"><b>MCP 서버</b>{servers && <span>{connected}/{servers.length} 연결됨</span>}
      <button type="button" className={`icon-btn${loading ? ' spinning' : ''}`} aria-label="새로고침" aria-busy={loading} onClick={() => { if (loading) return; setError(''); void refresh(); }}><Icon name="refresh" size={13} /></button></header>
    {note && <p className="mc-note" role="status">{note}</p>}
    {error && <p className="mc-error" role="alert">{error}{!servers && !loading && <button type="button" onClick={() => { setError(''); void refresh(); }}>다시 시도</button>}</p>}
    {!servers ? loading && <p className="mc-empty mc-wait" role="status"><i className="mc-spin" />MCP 서버 상태를 확인하는 중…{waited >= 3 && <small>채팅을 처음 시작하는 중이라 몇 초 더 걸릴 수 있어요 ({waited}초)</small>}</p> : !servers.length ? <p className="mc-empty">설정된 MCP 서버가 없습니다.</p> : <ul>{servers.map(server => {
      const [label, tone] = STATUS[server.status] ?? [server.status, 'off'], tools = server.tools ?? [], working = busy?.server === server.name, expanded = open === server.name;
      const allows = (action: string) => !server.actions || server.actions.includes(action);
      const main = server.status === 'needs-auth' && allows('auth') ? <button type="button" disabled={working} onClick={() => void signIn(server.name)}>로그인</button>
        : ['failed', 'inactive', 'unknown'].includes(server.status) && allows('reconnect') ? <button type="button" disabled={working} onClick={() => void run(server.name, { action: 'reconnect' }, undefined, '다시 연결하도록 요청했어요')}>{working && busy!.action === 'reconnect' ? BUSY.reconnect : '다시 연결'}</button> : null;
      return <li key={server.name}>
        <div className="mc-row">
          <button type="button" className="mc-name" aria-expanded={tools.length ? expanded : undefined} onClick={() => tools.length && setOpen(expanded ? '' : server.name)}>
            <span className="mc-chev">{tools.length > 0 && <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />}</span><i className={working ? 'mc-spin' : tone} /><b>{server.name}</b>
            <span className="mc-sub">{working ? BUSY[busy!.action] ?? '처리 중…' : signing && server.status === 'needs-auth' ? '브라우저에서 로그인을 마치면 자동으로 반영돼요…' : server.status === 'connected' ? `도구 ${tools.length}개` : server.status === 'failed' && server.error ? `${label}: ${server.error}` : label}</span>
          </button>
          {main}
          {allows('toggle') && <button type="button" disabled={working} onClick={() => void run(server.name, { action: 'toggle', enabled: server.status === 'disabled' }, undefined, server.status === 'disabled' ? '켰어요' : '껐어요')}>{working && (busy!.action === 'on' || busy!.action === 'off') ? BUSY[busy!.action] : server.status === 'disabled' ? '켜기' : '끄기'}</button>}
        </div>
        {expanded && <div className="mc-more">
          <p>{tools.map(tool => <code key={tool.name} title={tool.description}>{tool.name}</code>)}</p>
          <span>{allows('reconnect') && <button type="button" disabled={working} onClick={() => void run(server.name, { action: 'reconnect' }, undefined, '다시 연결하도록 요청했어요')}>{working && busy!.action === 'reconnect' ? BUSY.reconnect : '다시 연결'}</button>}
            {allows('clearAuth') && server.config?.type !== 'stdio' && <button type="button" disabled={working} onClick={() => void run(server.name, { action: 'clearAuth' }, undefined, '로그인을 해제했어요')}>로그인 해제</button>}</span>
        </div>}
      </li>;
    })}</ul>}
  </div></div>;
}

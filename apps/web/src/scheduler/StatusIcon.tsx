// The glyph of a status (status-kind.ts): a ring in the status's colour, with what the shape says inside it. Drawn in `currentColor`; the wrapper sets it.
import { statusKind, type StatusKind } from './status-kind';

const PIE: Partial<Record<StatusKind, string>> = {
  quarter: 'M7 7 L7 3.4 A3.6 3.6 0 0 1 10.6 7 Z',
  half: 'M7 3.4 A3.6 3.6 0 0 1 7 10.6 Z',
  threeQuarter: 'M7 7 L7 3.4 A3.6 3.6 0 1 1 3.4 7 Z'
};

export function StatusGlyph({ kind, size = 14 }: { kind: StatusKind; size?: number }) {
  const ring = <circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray={kind === 'dashed' ? '2.1 2.1' : undefined} />;
  return <svg className="issue-glyph" data-kind={kind} width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" focusable="false">
    {kind === 'check' ? <><circle cx="7" cy="7" r="6.35" fill="currentColor" /><path d="M4.1 7.2 6.2 9.2 9.9 4.9" fill="none" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></> : <>{ring}
      {PIE[kind] && <path d={PIE[kind]} fill="currentColor" />}
      {kind === 'new' && <circle cx="7" cy="7" r="1.9" fill="currentColor" />}
      {kind === 'changed' && <path d="M7 3.9 10 9.3H4Z" fill="currentColor" stroke="currentColor" strokeWidth=".8" strokeLinejoin="round" />}
      {kind === 'clock' && <path d="M7 4.2V7.2L9 8.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />}
      {kind === 'alert' && <><path d="M7 4.1V7.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /><circle cx="7" cy="9.6" r=".95" fill="currentColor" /></>}
      {kind === 'cancel' && <path d="M5 5 9 9M9 5 5 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />}</>}
  </svg>;
}

export const StatusIcon = ({ status, size }: { status: { id: string; name: string; done?: boolean; mine?: boolean }; size?: number }) => <StatusGlyph kind={statusKind(status)} size={size} />;

import { useId, useState, type KeyboardEvent } from 'react';
import kinds from './changelog-kinds.json';
import './plugin-notes.css';

// A plugin's own patch notes ("변경 내역"): the versions as a list and the picked one drawn wide next to it. It sits in the plugin's page and
// in the market's dialog instead of a window of the app's own (the plugin is not the app: nothing here plays an intro or takes the screen).
// The notes are already checked plain text (apps/desktop/src/release-notes.js); they are drawn as text only, never as markup.
export type PluginNote = { version: string; date: string; items: { kind: string; title: string; text: string; icon?: string }[] };

// 1.2.3 against 1.2.10: numeric, a pre-release suffix is ignored (a plugin's own notes do not carry one).
const parts = (version: string) => version.split('-')[0].split('.').map(part => Number.parseInt(part, 10) || 0);
export function versionAfter(a: string, b: string) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const diff = (x[i] ?? 0) - (y[i] ?? 0); if (diff) return diff > 0; }
  return false;
}
const rank = (kind: string) => kinds.indexOf(kind);
const dateText = (date: string) => { const [year, month, day] = date.split('-'); return `${year}.${month}.${day}`; };
const FIRST = 6;

// One version at a time: picking another swaps the right side, nothing is opened or closed. The newest is picked at first. In a narrow
// place (the container, not the window) the list lies on top as a row of chips.
export function PluginNotes({ notes, installed }: { notes: PluginNote[]; installed?: string | null }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const base = useId();
  if (!notes.length) return null;
  // Versions the installed copy has not got stay on the list even past the first few, so "what is new" is never behind a button.
  const unseenCount = installed ? notes.filter(note => versionAfter(note.version, installed)).length : 0;
  const shown = all ? notes : notes.slice(0, Math.max(FIRST, unseenCount));
  // A pick that left the list (the notes changed under it) falls back to the newest.
  const current = shown.find(note => note.version === picked) ?? shown[0];
  const items = [...current.items].sort((a, b) => rank(a.kind) - rank(b.kind));
  const isNew = (version: string) => Boolean(installed) && versionAfter(version, installed!);
  const move = (event: KeyboardEvent<HTMLElement>) => {
    const step = ({ ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 } as Record<string, number>)[event.key];
    if (!step) return;
    event.preventDefault();
    const next = shown[Math.min(shown.length - 1, Math.max(0, shown.indexOf(current) + step))];
    setPicked(next.version);
    document.getElementById(`${base}-tab-${next.version}`)?.focus();
  };
  const tagOf = (version: string) => isNew(version) ? <span className="plugin-tag" data-tone="info">새 버전</span>
    : installed === version ? <span className="plugin-tag" data-tone="ok">지금 버전</span> : null;
  return <div className="plugin-notes"><div className="plugin-notes-grid">
    <div className="plugin-notes-rail" role="tablist" aria-orientation="vertical" aria-label="버전" onKeyDown={move}>
      {shown.map(note => {
        const selected = note === current, counts = kinds.map(kind => ({ kind, count: note.items.filter(item => item.kind === kind).length })).filter(group => group.count);
        return <button key={note.version} type="button" role="tab" id={`${base}-tab-${note.version}`} aria-selected={selected} aria-controls={`${base}-pane`} tabIndex={selected ? 0 : -1}
          data-new={isNew(note.version) ? '' : undefined} onClick={() => setPicked(note.version)}>
          <span className="plugin-notes-name"><strong>v{note.version}</strong>
            <span className="plugin-notes-dots" aria-label={counts.map(group => `${group.kind} ${group.count}개`).join(', ')}>{counts.map(group => <i key={group.kind} data-kind={group.kind} />)}</span></span>
          <span className="plugin-notes-when"><time dateTime={note.date}>{dateText(note.date)}</time>{isNew(note.version) && <em>새 버전</em>}</span>
        </button>;
      })}
      {notes.length > shown.length && <button type="button" className="plugin-notes-more" onClick={() => setAll(true)}>이전 버전 {notes.length - shown.length}개 더 보기</button>}
    </div>
    <section className="plugin-notes-pane" role="tabpanel" id={`${base}-pane`} aria-labelledby={`${base}-tab-${current.version}`}>
      <header><strong>v{current.version}</strong>{tagOf(current.version)}<time dateTime={current.date}>{dateText(current.date)}</time></header>
      <ul className="plugin-notes-items">{items.map((item, at) => <li key={`${item.title}:${at}`} data-kind={item.kind}>
        <span className="plugin-notes-kind">{item.kind}</span>
        <div><b>{item.title}</b><p>{item.text}</p></div>
      </li>)}</ul>
    </section>
  </div></div>;
}

// "새 소식" lines for the market: only the versions newer than the installed copy, or the newest one for a plugin not installed.
export const newestNotes = (notes: PluginNote[], installed?: string | null) => installed ? notes.filter(note => versionAfter(note.version, installed)) : notes.slice(0, 1);

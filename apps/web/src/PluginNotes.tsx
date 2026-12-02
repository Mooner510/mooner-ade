import { useId, useState } from 'react';
import { Icon } from './Icon';
import kinds from './changelog-kinds.json';
import './plugin-notes.css';

// A plugin's own patch notes ("변경 내역"): one line per version, the newest open. It sits inside the plugin's page and the market row
// instead of a window of its own (the plugin is not the app: nothing here plays an intro or takes the screen). The notes are already
// checked plain text (apps/desktop/src/release-notes.js); they are drawn as text only, never as markup.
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
const FIRST = 4;

// The versions to open at first: the ones the installed copy has not seen yet (an update is waiting), else only the newest.
function openAtFirst(notes: PluginNote[], installed?: string | null) {
  const unseen = installed ? notes.filter(note => versionAfter(note.version, installed)).map(note => note.version) : [];
  return new Set(unseen.length ? unseen : notes.slice(0, 1).map(note => note.version));
}

export function PluginNotes({ notes, installed, compact = false }: { notes: PluginNote[]; installed?: string | null; compact?: boolean }) {
  const [open, setOpen] = useState(() => openAtFirst(notes, installed));
  const [all, setAll] = useState(false);
  const base = useId();
  if (!notes.length) return null;
  // Versions the installed copy has not got stay on the list even past the first few, so "what is new" is never behind a button.
  const unseenCount = installed ? notes.filter(note => versionAfter(note.version, installed)).length : 0;
  const shown = all ? notes : notes.slice(0, Math.max(FIRST, unseenCount));
  const toggle = (version: string) => setOpen(set => { const next = new Set(set); if (!next.delete(version)) next.add(version); return next; });
  return <div className="plugin-notes" data-compact={compact ? '' : undefined}>
    <ol>{shown.map((note, index) => {
      const id = `${base}-${index}`, expanded = open.has(note.version), fresh = Boolean(installed) && versionAfter(note.version, installed!);
      const items = [...note.items].sort((a, b) => rank(a.kind) - rank(b.kind));
      const counts = kinds.map(kind => ({ kind, count: items.filter(item => item.kind === kind).length })).filter(group => group.count);
      return <li key={note.version} data-open={expanded ? '' : undefined} data-new={fresh ? '' : undefined}>
        <button type="button" className="plugin-notes-head" aria-expanded={expanded} aria-controls={id} onClick={() => toggle(note.version)}>
          <Icon name="chevronRight" size={14} />
          <strong>v{note.version}</strong>
          {fresh ? <span className="plugin-tag" data-tone="info">새 버전</span> : installed === note.version && <span className="plugin-tag" data-tone="ok">지금 버전</span>}
          <span className="plugin-notes-dots" aria-label={counts.map(group => `${group.kind} ${group.count}개`).join(', ')}>
            {counts.map(group => <i key={group.kind} data-kind={group.kind} title={`${group.kind} ${group.count}`} />)}
          </span>
          <time dateTime={note.date}>{dateText(note.date)}</time>
        </button>
        {expanded && <ul id={id} className="plugin-notes-items">{items.map((item, at) => <li key={`${item.title}:${at}`} data-kind={item.kind}>
          <span className="plugin-notes-kind">{item.kind}</span>
          <div><b>{item.title}</b><p>{item.text}</p></div>
        </li>)}</ul>}
      </li>;
    })}</ol>
    {notes.length > shown.length && <button type="button" className="plugin-notes-more" onClick={() => setAll(true)}>이전 버전 {notes.length - shown.length}개 더 보기</button>}
  </div>;
}

// "새 소식" lines for the market: only the versions newer than the installed copy, or the newest one for a plugin not installed.
export const newestNotes = (notes: PluginNote[], installed?: string | null) => installed ? notes.filter(note => versionAfter(note.version, installed)) : notes.slice(0, 1);

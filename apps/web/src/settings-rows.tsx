// The rows a settings page is made of, shared by the settings window (Settings.tsx) and the pages kept beside their feature (the orchestration
// mode's settings, orchestration/OrchSettings.tsx). Outside the settings window there is no search and no appearance preview: the contexts'
// defaults make a row plain.
import { createContext, useContext, type ReactNode } from 'react';
import { Icon } from './Icon';

export const settingsQuery = createContext('');
export function queryHit(query: string, text: string) {
  const q = query.trim().toLowerCase();
  return !q || text.toLowerCase().includes(q);
}

// Rarely changed settings, folded away so the common ones stay short. Search opens them so those rows can match.
export function Advanced({ children }: { children: ReactNode }) {
  const searching = useContext(settingsQuery).trim() !== '';
  return <details className="setting-advanced" key={searching ? 'open' : 'shut'} open={searching || undefined}><summary><Icon name="chevronDown" size={14} />고급 옵션</summary>{children}</details>;
}

// `preview` names the appearance sample. `false` keeps the preview column and says there is nothing to show.
// A theme card handles its own sample, so the row does not wipe the theme the pointer is already on.
export const lookHover = createContext<{ id: string; set(id: string, theme?: string): void }>({ id: '', set() {} });
export function Row({ title, hint, preview, children }: { title: string; hint?: string; preview?: string | false; children: ReactNode }) {
  const look = useContext(lookHover);
  if (!queryHit(useContext(settingsQuery), `${title} ${hint ?? ''}`)) return null;
  const show = preview === undefined ? undefined : (event: { target: EventTarget }) => {
    if (preview === 'theme' && (event.target as Element).closest?.('.theme-list button')) return;
    look.set(preview || 'none');
  };
  const hot = Boolean(preview && preview !== 'theme' && look.id === preview);
  return <div className={`setting-row${hot ? ' hot' : ''}`} onMouseEnter={show} onFocusCapture={show}><div><strong>{title}</strong>{hint && <small>{hint}</small>}</div><div className="setting-control">{children}</div></div>;
}

export function Group({ title, children }: { title?: string; children: ReactNode }) {
  return <div className="setting-block">{title && <h4 className="setting-group">{title}</h4>}{children}</div>;
}

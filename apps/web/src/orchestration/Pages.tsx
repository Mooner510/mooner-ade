// Pages the orchestrator or a runner published on claude.ai for a task (server orchestration/artifacts.js): drawn as the thread draws a published artifact
// (ChatPane ArtifactCard), on the task's result card and on top of its work screen, because the orchestration screen does not show those threads.
import type { CSSProperties } from 'react';
import { Icon } from '../Icon';
import type { OrchTask, TaskPage } from './store';

const TINT = { '--agent': 'var(--accent)' } as CSSProperties;
const open = (url: string) => window.dispatchEvent(new CustomEvent('ade:link', { detail: url }));

// The pages of these tasks, newest first, each once.
export function pagesOf(tasks: readonly (OrchTask | undefined)[]): TaskPage[] {
  const seen = new Set<string>();
  return tasks.flatMap(task => task?.artifacts ?? []).sort((a, b) => b.at - a.at).filter(page => !seen.has(page.url) && Boolean(seen.add(page.url)));
}

export function Pages({ pages, label = '게시한 페이지' }: { pages: readonly TaskPage[]; label?: string }) {
  if (!pages.length) return null;
  return <div className="tp-pages" role="group" aria-label={label} style={TINT}>{pages.map(page =>
    <a key={page.url} className="chat-artifact" href={page.url} rel="noreferrer noopener" onClick={event => { event.preventDefault(); open(page.url); }}>
      <span className="icon material-symbols-outlined" aria-hidden="true">article</span>
      <span className="chat-artifact-text">
        <small>{page.by === 'orchestrator' ? '오케스트레이터가 게시한 페이지' : '러너가 게시한 페이지'}</small>
        <strong>{page.title || page.url.replace('https://', '')}</strong>
        <em>{page.url.replace('https://', '')}</em>
      </span>
      <span className="chat-artifact-open">열기<Icon name="externalLink" size={13} /></span>
    </a>)}</div>;
}

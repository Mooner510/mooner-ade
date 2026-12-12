// Pages the orchestrator or a runner published on claude.ai for a task (server orchestration/artifacts.js): drawn as the thread draws a published artifact
// (ChatPane ArtifactCard), on the task's result card and on top of its work screen, because the orchestration screen does not show those threads.
import type { CSSProperties } from 'react';
import { ArtifactLink } from '../ExternalLink';
import type { OrchTask, TaskPage } from './store';

const TINT = { '--agent': 'var(--accent)' } as CSSProperties;

// The pages of these tasks, newest first, each once.
export function pagesOf(tasks: readonly (OrchTask | undefined)[]): TaskPage[] {
  const seen = new Set<string>();
  return tasks.flatMap(task => task?.artifacts ?? []).sort((a, b) => b.at - a.at).filter(page => !seen.has(page.url) && Boolean(seen.add(page.url)));
}

export function Pages({ pages, label = '게시한 페이지' }: { pages: readonly TaskPage[]; label?: string }) {
  if (!pages.length) return null;
  return <div className="tp-pages" role="group" aria-label={label} style={TINT}>{pages.map(page => {
    const where = page.url.replace('https://', '');
    return <ArtifactLink key={page.url} url={page.url} label={page.by === 'orchestrator' ? '오케스트레이터가 게시한 페이지' : '러너가 게시한 페이지'} title={page.title || where} detail={where} />;
  })}</div>;
}

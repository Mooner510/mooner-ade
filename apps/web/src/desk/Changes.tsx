// What a request changed, in its report (docs/DESK.md "보고서"): the files, and the change itself right under them. Beside the conversation (Peek.tsx) it is whole.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { DiffView, type DiffLayoutChoice, type Settings } from '../Editor';
import { errorText } from '../errors';
import { loadSpec } from '../git-graph';
import { Icon, IconButton } from '../Icon';
import { FileRow } from '../TurnChanges';
import type { DeskRequest } from './store';

// Both sides of one file (git-graph.ts loadSpec), read when `on`.
export function useSides(root: string, projectId: string | undefined, spec: string, on = true) {
  const [value, setValue] = useState<{ spec: string; original: string; modified: string } | null>(null), [error, setError] = useState('');
  useEffect(() => {
    if (!on) return;
    let live = true; setError('');
    void (async () => {
      const id = projectId ?? (await api<{ id: string }>('project/open', { path: root })).id;
      const sides = await loadSpec((action, input = {}) => api(action, { projectId: id, ...input }), spec);
      if (live) setValue({ spec, original: sides.original, modified: sides.modified });
    })().catch(cause => { if (live) setError(errorText(cause)); });
    return () => { live = false; };
  }, [spec, root, projectId, on]);
  return { sides: value?.spec === spec ? value : null, error };
}

// A diff is an editor: only the ones near the screen are alive, and one that left keeps its height so nothing jumps.
function Near({ guess, children }: { guess: number; children(near: boolean): ReactNode }) {
  const box = useRef<HTMLDivElement>(null), height = useRef(0), [near, setNear] = useState(false);
  useEffect(() => {
    const element = box.current!, observer = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting && entry.boundingClientRect.height) height.current = entry.boundingClientRect.height; setNear(entry.isIntersecting); }, { root: element.closest('.desk-scroll'), rootMargin: '700px 0px' });
    observer.observe(element); return () => observer.disconnect();
  }, []);
  return <div ref={box} className="desk-diff-in" style={near ? undefined : { minHeight: height.current || guess }}>{children(near)}</div>;
}
type Shared = { settings: Settings; onLayout(layout: DiffLayoutChoice): void };
function Inline({ root, spec, path, near, settings, onLayout }: Shared & { root: string; spec: string; path: string; near: boolean }) {
  const { sides, error } = useSides(root, undefined, spec, near);
  if (error) return <p className="desk-none" role="alert">{error}</p>;
  return near && sides ? <DiffView original={sides.original} modified={sides.modified} path={path} settings={settings} onLayoutChange={onLayout} compact minHeight={0} /> : null;
}

const SMALL = 80, FEW = 3;
// `shown`: the report has something better to look at first (a picture, a video, a page): the change waits folded.
export function Changes({ request, shown, onDiff, settings, onLayout }: Shared & { request: DeskRequest; shown: boolean; onDiff(request: DeskRequest, index: number): void }) {
  const note = request.note!, changes = note.changes!, root = request.to!.root, small = !shown && changes.count <= FEW && changes.add + changes.del <= SMALL;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(small ? changes.files.filter(file => !file.binary).map(file => file.path) : []));
  const toggle = (path: string) => setOpen(all => { const next = new Set(all); if (!next.delete(path)) next.add(path); return next; });
  // One file needs no line that counts it.
  const one = changes.count === 1, here = note.brought && <span className="desk-here"><Icon name="check" size={13} />내 폴더에 있음</span>, wide = <IconButton icon="splitH" label="옆에서 크게 보기" onClick={() => onDiff(request, 0)} />;
  return <section className="desk-changes" aria-label="바뀐 파일">
    {!one && <header><Icon name="diff" size={13} /><b>바뀐 파일 {changes.count}개</b><span className="tc-counts">{changes.add ? <ins>+{changes.add}</ins> : null}{changes.del ? <del>−{changes.del}</del> : null}</span>{here}<span className="spacer" />{wide}</header>}
    {changes.files.map((file, index) => <div key={file.path} className="desk-change" data-open={open.has(file.path) || undefined}><div className="desk-change-row"><FileRow file={file} tip={file.binary ? '옆에서 보기' : open.has(file.path) ? '접기' : '바뀐 내용 보기'} onOpen={() => file.binary ? onDiff(request, index) : toggle(file.path)} />{one && <>{here}{wide}</>}</div>
      {open.has(file.path) && <Near guess={Math.min(320, ((file.add ?? 0) + (file.del ?? 0) + 6) * 19)}>{near => <Inline {...{ root, near, settings, onLayout }} spec={`diff:${changes.from}..${changes.to}:${file.path}`} path={file.path} />}</Near>}</div>)}
    {changes.count > changes.files.length && <p className="tc-more">외 {changes.count - changes.files.length}개 파일</p>}
  </section>;
}

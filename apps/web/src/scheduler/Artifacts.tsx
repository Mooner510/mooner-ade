// Kept files (docs/SCHEDULER.md "산출물"): what a run made, and the files and folders linked to an issue. Each opens a preview: a picture, a document, a
// page, the files of a zip or of a folder. On the computer ADE runs on a file can also be shown in the Finder, opened with its program and dragged out.
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { api } from '../api';
import { isRemote } from '../transport';
import { errorText } from '../errors';
import { Icon, IconButton, type IconName } from '../Icon';
import { Markdown } from '../Markdown';
import { copyText } from '../toast';
import { schedReport } from './RunControl';
import type { Artifact, FileSource, IssueFile, Preview, Run } from './store';

const KIND_ICON_NAME: Record<Artifact['kind'], IconName> = { image: 'image', markdown: 'file', html: 'code', zip: 'archive', text: 'file', other: 'file', dir: 'folder' };
const size = (bytes: number) => bytes < 1024 ? `${bytes}B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`;
const sourceKey = (source: FileSource) => 'chat' in source ? `${source.chat}/${source.messages.join()}` : 'db' in source ? `${source.db}/${source.issue}` : `${source.id}/${source.runId}`;
// Shows a kept file (or a file in a kept folder) in the Finder, or opens it with its program (server sched/artifact/reveal).
export const revealFile = (source: FileSource, index: number, how: 'files' | 'open', entry?: string) => void api('sched/artifact/reveal', { ...source, index, how, ...(entry !== undefined && { entry }) }).catch(schedReport);

// A page. On the computer ADE runs on it is opened on a real server of its own (a page that draws itself with scripts shows nothing otherwise), and the server ends
// when this frame goes away (a heartbeat keeps it up meanwhile). Anywhere else, or if the server cannot start, it is drawn from the bundled document in a frame that
// runs nothing (no scripts, no network). 412px wide is a phone.
const SITE_BEAT_MS = 20_000;
function PageFrame({ html, source, index, entry }: { html: string; source: FileSource; index: number; entry?: string }) {
  const [phone, setPhone] = useState(true), [site, setSite] = useState<string | null>(null), [failed, setFailed] = useState(isRemote);
  const key = sourceKey(source);
  useEffect(() => {
    if (isRemote) return;
    let live = true, token = '', timer = 0;
    setSite(null); setFailed(false);
    api<{ token: string; url: string }>('sched/artifact/serve', { ...source, index, ...(entry !== undefined && { entry }) }).then(value => {
      token = value.token;
      if (!live) { void api('sched/artifact/stop', { token }).catch(() => {}); return; }
      setSite(value.url);
      timer = window.setInterval(() => { void api<{ alive: boolean }>('sched/artifact/keep', { token }).then(answer => { if (live && !answer.alive) setFailed(true); }, () => {}); }, SITE_BEAT_MS);
    }, () => { if (live) setFailed(true); });
    const leave = () => { if (token) void api('sched/artifact/stop', { token }).catch(() => {}); };
    window.addEventListener('pagehide', leave);
    return () => { live = false; window.clearInterval(timer); window.removeEventListener('pagehide', leave); leave(); };
  }, [key, index, entry]);
  const width = { width: phone ? 412 : '100%' };
  return <div className="sched-page">
    <div className="sched-page-bar"><button type="button" className="set-btn" aria-pressed={phone} onClick={() => setPhone(true)}>폰 412px</button><button type="button" className="set-btn" aria-pressed={!phone} onClick={() => setPhone(false)}>꽉 차게</button></div>
    <div className="sched-page-stage">
      {!failed && !site ? <p className="sched-empty">화면을 여는 중…</p>
        : failed || !site ? <iframe title="미리보기" sandbox="" srcDoc={html} referrerPolicy="no-referrer" style={width} />
        : <iframe title="미리보기" src={site} sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer" style={width} />}
    </div>
  </div>;
}
// The list of files inside a zip or a folder: a click previews one.
function EntryList({ view, onPick, folder }: { folder?: string; view: { entries: { name: string; size: number }[]; total: number; page: string | null }; onPick(name: string): void }) {
  return <div className="sched-zip">
    {view.page && <button type="button" className="set-btn primary" onClick={() => onPick(view.page!)}><Icon name="play" size={12} />{view.page.split('/').pop()} 화면으로 보기</button>}
    {view.entries.length ? <ul>{view.entries.map(item => <li key={item.name}><button type="button" {...dragProps(folder && childPath(folder, item.name))} onClick={() => onPick(item.name)}>{folder && startDrag() && !isRemote && <Icon name="grip" size={12} />}<span>{item.name}</span><small>{size(item.size)}</small></button></li>)}</ul> : <p className="sched-empty">파일이 없습니다.</p>}
    {view.total > view.entries.length && <small>{view.total}개 중 {view.entries.length}개만 보입니다.</small>}
  </div>;
}
export function ArtifactPreview({ source, index, artifact }: { source: FileSource; index: number; artifact: Artifact }) {
  const [entry, setEntry] = useState<string | undefined>(undefined), [view, setView] = useState<Preview | null>(null), [error, setError] = useState('');
  const key = sourceKey(source);
  useEffect(() => { setEntry(undefined); }, [index, key]);
  useEffect(() => {
    if (artifact.kind === 'other') { setView(null); return; }
    let live = true; setView(null); setError('');
    api<Preview>('sched/artifact', { ...source, index, ...(entry !== undefined && { entry }) }).then(value => { if (live) setView(value); }, cause => { if (live) setError(errorText(cause)); });
    return () => { live = false; };
  }, [key, index, entry, artifact.kind]);
  const inside = entry !== undefined && (artifact.kind === 'zip' || artifact.kind === 'dir');
  const file = view?.snapshot && view.snapshot !== 'same' ? undefined
    : artifact.kind === 'dir' ? entry && childPath(artifact.path, entry) : !inside ? artifact.path : undefined;
  let body;
  if (error) body = <p className="setting-note orch-set-error">{error}</p>;
  else if (artifact.kind === 'other') body = <p className="sched-empty">이 형식은 미리 볼 수 없습니다. <code>{artifact.path}</code></p>;
  else if (!view) body = <p className="sched-empty">불러오는 중…</p>;
  else if (view.type === 'image') body = <img {...dragProps(file)} className="sched-art-image" alt={view.name} src={`data:${view.mime};base64,${view.data}`} />;
  else if (view.type === 'markdown') body = <div className="sched-answer"><Markdown text={view.text} assistantReply /></div>;
  else if (view.type === 'text') body = <pre className="sched-output">{view.text}</pre>;
  else if (view.type === 'page') body = <PageFrame html={view.html} source={source} index={index} entry={entry} />;
  else if (view.type === 'zip' || view.type === 'dir') body = <EntryList folder={view.type === 'dir' ? artifact.path : undefined} view={view} onPick={setEntry} />;
  else body = <p className="sched-empty">{'reason' in view && view.reason ? view.reason : '미리 볼 수 없습니다.'}</p>;
  const copyable = view && (view.type === 'markdown' || view.type === 'text') ? view.text : '';
  const local = !isRemote && (artifact.kind !== 'zip' || entry === undefined);
  return <div className="sched-art-preview">
    <div className="sched-art-tools">
      {inside && <button type="button" className="set-btn" onClick={() => setEntry(undefined)}><Icon name="arrowLeft" size={12} />파일 목록</button>}
      <code title={artifact.path}>{inside ? entry : artifact.path}</code>
      {view?.snapshot && view.snapshot !== 'same' && <small className="sched-art-note">{view.snapshot === 'gone' ? '실행 당시 사본, 원본은 없어짐' : '실행 당시 사본, 원본은 바뀜'}</small>}
      <span className="spacer" />
      {file && local && startDrag() && <button type="button" className="sched-tool" {...dragProps(file)}><Icon name="grip" size={13} />파일 끌기</button>}
      {copyable && <IconButton icon="copy" label="내용 복사" onClick={() => copyText(copyable)} />}
      {local && <IconButton icon="externalLink" label="열기" onClick={() => revealFile(source, index, 'open', artifact.kind === 'dir' ? entry : undefined)} />}
      {local && <IconButton icon="folder" label="Finder에서 보기" onClick={() => revealFile(source, index, 'files', artifact.kind === 'dir' ? entry : undefined)} />}
    </div>
    {body}
  </div>;
}
// A file in the list can be dragged out of the window as a real file (into a browser's upload box, a mail window, the Finder). Only the desktop app can do
// it (preload `startDrag`; main.js checks the path); a phone or a plain browser keeps a button that only opens the preview. A folder is not dragged.
const startDrag = () => (window as unknown as { adeDesktop?: { startDrag?(file: string): void } }).adeDesktop?.startDrag;
const canDragOut = (file: Artifact) => file.kind !== 'dir' && !isRemote && Boolean(startDrag());
const childPath = (folder: string, name: string) => folder + (folder.includes('\\') ? '\\' + name.replaceAll('/', '\\') : '/' + name);
function dragProps(path?: string) {
  if (!path || isRemote || !startDrag()) return {};
  return { draggable: true, onDragStart(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    startDrag()?.(path);
  } };
}
// Kept files with a preview of the open one. A lone file opens by itself unless `openOne` is false. `openFirst`: the first file opens even when there are more. `onDetach`: each file can be let go (an issue's).
export function FileList({ source, files, title = '산출물', openFirst = false, openOne = true, onDetach, preview }: { preview?: { path: string; select(path: string): void }; source: FileSource; files: (Artifact | IssueFile)[]; title?: string; openFirst?: boolean; openOne?: boolean; onDetach?(file: Artifact): void }) {
  const [open, setOpen] = useState(-1), key = sourceKey(source);
  useEffect(() => { setOpen((openOne && files.length === 1) || (openFirst && files.length) ? 0 : -1); }, [key, files.length, openFirst, openOne]);
  if (!files.length) return null;
  return <div className="sched-artifacts">
    {title && <b className="sched-artifacts-title">{title} <small>{files.length}</small></b>}
    <ul>{files.map((file, index) => {
      const drag = canDragOut(file);
      return <li key={file.path}>
        <button type="button" aria-current={(preview ? preview.path === file.path : open === index) || undefined} title={drag ? `${file.path}\n끌어서 브라우저, 메일, Finder에 파일로 놓을 수 있습니다` : file.path} {...dragProps(drag ? file.path : undefined)} onClick={() => preview ? preview.select(file.path) : setOpen(open === index ? -1 : index)}>
          <Icon name={KIND_ICON_NAME[file.kind]} size={13} /><span>{file.name}</span><small>{file.kind === 'dir' ? '폴더' : size(file.size)}</small>{drag && <Icon name="grip" size={11} />}
        </button>
        {onDetach && <IconButton icon="x" label="연결 끊기" className="sched-art-detach" onClick={() => onDetach(file)} />}
      </li>;
    })}</ul>
    {!preview && open >= 0 && files[open] && <ArtifactPreview source={source} index={open} artifact={files[open]} />}
  </div>;
}
// The files a run made (a run's detail).
export function Artifacts({ workflowId, run, openFirst = false }: { workflowId: string; run: Run; openFirst?: boolean }) {
  return <FileList source={{ id: workflowId, runId: run.id }} files={run.artifacts ?? []} openFirst={openFirst} />;
}

export function IssuePreview({ files, source, preview }: { files: IssueFile[]; source: FileSource; preview: { path: string; select(path: string): void } }) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!preview.path) return;
    const trigger = document.activeElement;
    panel.current?.focus({ preventScroll: true });
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected && !panel.current?.contains(trigger)) trigger.focus({ preventScroll: true }); };
  }, [Boolean(preview.path)]);
  const index = files.findIndex(file => file.path === preview.path);
  const file = files[index];
  if (!file) return null;
  return <aside ref={panel} tabIndex={-1} className="issue-preview" aria-label="산출물 미리보기">
    <header><Icon name={KIND_ICON_NAME[file.kind]} size={15} /><b title={file.path}>{file.name}</b>
      {files.length > 1 && <><small>{index + 1} / {files.length}</small>
        <IconButton icon="arrowLeft" label="이전 산출물" disabled={!index} onClick={() => preview.select(files[index - 1].path)} />
        <IconButton icon="arrowRight" label="다음 산출물" disabled={index === files.length - 1} onClick={() => preview.select(files[index + 1].path)} /></>}
      <IconButton icon="x" label="미리보기 닫기" onClick={() => preview.select('')} />
    </header>
    <ArtifactPreview key={file.path} source={source} index={index} artifact={file} />
  </aside>;
}

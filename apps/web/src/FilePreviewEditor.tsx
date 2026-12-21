import { useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react';
import { FileEditor } from './Editor';
import { CsvPreview, HtmlPreview, JsonPreview, MermaidPreview } from './file-previews';
import { previewKind, type PreviewKind } from './file-kinds';
import { Markdown } from './Markdown';

export const isMarkdownFile = (path: string) => previewKind(path) === 'markdown';

// The last mode a kind of file was left in is the one the next such file opens in.
const modeKey = (kind: string) => `ade.filePreview.${kind}`;
const rememberedPreview = (kind?: string) => { try { return !!kind && localStorage.getItem(modeKey(kind)) === 'preview'; } catch { return false; } };

type EditorProps = ComponentProps<typeof FileEditor>;

// Keep the source editor mounted through mode changes so its draft, caret and undo history stay available.
export function FilePreviewEditor({ editor, label, renderPreview, kind }: { editor: EditorProps; label: string; renderPreview(): ReactNode; kind?: string }) {
  const [preview, setPreviewState] = useState(() => rememberedPreview(kind));
  const setPreview = (next: boolean) => { setPreviewState(next); if (kind) try { localStorage.setItem(modeKey(kind), next ? 'preview' : 'code'); } catch { /* private mode */ } };
  return <div className="file-preview-editor">
    <div className="file-preview-modes" role="group" aria-label={label}>
      <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>코드 편집</button>
      <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>프리뷰</button>
    </div>
    <div className="file-preview-source" hidden={preview}><FileEditor {...editor} /></div>
    {preview && renderPreview()}
  </div>;
}

const LABELS: Record<PreviewKind, string> = { markdown: '마크다운 보기 방식', json: 'JSON 보기 방식', csv: '표 보기 방식', html: 'HTML 보기 방식', mermaid: '다이어그램 보기 방식' };

// A file of a kind that has a preview: the source editor and the preview share the buffer, so an unsaved edit shows at once.
export function PreviewFileView({ kind, ...props }: EditorProps & { kind: PreviewKind }) {
  const draft = useSyncExternalStore(props.buffer.subscribe, () => props.buffer.get().draft);
  const path = props.buffer.path;
  return <FilePreviewEditor kind={kind} editor={props} label={LABELS[kind]} renderPreview={() => {
    if (draft === undefined) return <div className="empty">불러오는 중…</div>;
    switch (kind) {
      case 'json': return <JsonPreview text={draft} />;
      case 'csv': return <CsvPreview text={draft} path={path} />;
      case 'html': return <HtmlPreview text={draft} />;
      case 'mermaid': return <MermaidPreview text={draft} />;
      default: return <div className="md-file-preview"><Markdown text={draft} doc /></div>;
    }
  }} />;
}

export const MarkdownFileView = (props: EditorProps) => <PreviewFileView kind="markdown" {...props} />;

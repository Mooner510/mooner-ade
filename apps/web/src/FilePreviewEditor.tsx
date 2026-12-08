import { useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react';
import { FileEditor } from './Editor';
import { Markdown } from './Markdown';

export const isMarkdownFile = (path: string) => /\.(md|markdown|mdx)$/i.test(path);

type EditorProps = ComponentProps<typeof FileEditor>;

// Keep the source editor mounted through mode changes so its draft, caret and undo history stay available.
export function FilePreviewEditor({ editor, label, renderPreview }: { editor: EditorProps; label: string; renderPreview(): ReactNode }) {
  const [preview, setPreview] = useState(false);
  return <div className="file-preview-editor">
    <div className="file-preview-modes" role="group" aria-label={label}>
      <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>코드 편집</button>
      <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>프리뷰</button>
    </div>
    <div className="file-preview-source" hidden={preview}><FileEditor {...editor} /></div>
    {preview && renderPreview()}
  </div>;
}

export function MarkdownFileView(props: EditorProps) {
  const draft = useSyncExternalStore(props.buffer.subscribe, () => props.buffer.get().draft);
  return <FilePreviewEditor editor={props} label="마크다운 보기 방식" renderPreview={() =>
    <div className="md-file-preview">{draft === undefined ? <div className="empty">불러오는 중…</div> : <Markdown text={draft} />}</div>
  } />;
}

import { useState, useSyncExternalStore, type ComponentProps } from 'react';
import { FileEditor } from './Editor';
import { Markdown } from './Markdown';

export const isMarkdownFile = (path: string) => /\.(md|markdown|mdx)$/i.test(path);

// A Markdown file: the mode chip floats over the top right (translucent until hovered, like VS Code's editor actions); the Monaco editor stays mounted (undo history, caret, file watching) and is only hidden while the preview shows.
export function MarkdownFileView(props: ComponentProps<typeof FileEditor>) {
  const [preview, setPreview] = useState(false);
  const draft = useSyncExternalStore(props.buffer.subscribe, () => props.buffer.get().draft);
  return <div className="md-file-view">
    <div className="md-file-modes" role="group" aria-label="마크다운 보기 방식">
      <button aria-pressed={!preview} onClick={() => setPreview(false)}>코드 편집</button>
      <button aria-pressed={preview} onClick={() => setPreview(true)}>프리뷰</button>
    </div>
    <div className="md-file-edit" hidden={preview}><FileEditor {...props} /></div>
    {preview && <div className="md-file-preview">{draft === undefined ? <div className="empty">불러오는 중…</div> : <Markdown text={draft} />}</div>}
  </div>;
}

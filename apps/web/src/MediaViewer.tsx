import { useEffect, useState } from 'react';
import { mediaKind, projectMediaUrl } from './media-file';
import { RemoteChatMedia } from './RemoteChatMedia';
import { can, isRemote } from './transport';

// Shows a picture or video file of the project. The file is read straight from disk by the local server, so a change on disk (watch) only needs a new URL.
export function MediaViewer({ path, projectId, visible, watch }: { path: string; projectId?: string; visible: boolean; watch(listener: (paths: string[]) => void): () => void }) {
  const kind = mediaKind(path), [version, setVersion] = useState(0), [failed, setFailed] = useState(false), [size, setSize] = useState(''), [actual, setActual] = useState(false);
  useEffect(() => {
    if (!visible) return;
    return watch(paths => { if (!paths.length || paths.some(changed => changed === path || path.startsWith(`${changed}/`))) { setFailed(false); setVersion(value => value + 1); } });
  }, [visible, path, watch]);
  // A remote device has no network path to the file: it comes through `project/media` (the PC's remote plugin knows it from an update on; an older one does not).
  if (isRemote) return projectId && kind && kind !== 'audio' && can('project/media')
    ? <div className="media-viewer"><div className="media-stage"><RemoteChatMedia key={`${path}
${version}`} media={{ type: kind, src: path, alt: path, remote: false }} projectId={projectId} chatId="" file={{ version }} /></div></div>
    : <div className="empty">미디어 미리보기는 로컬 ADE에서 볼 수 있어요.</div>;
  if (!projectId || failed) return <div className="empty">{failed ? '파일을 불러올 수 없습니다. 손상되었거나 삭제된 파일일 수 있어요.' : '불러오는 중…'}</div>;
  const source = projectMediaUrl(projectId, path, version);
  return <div className="media-viewer">
    <div className="media-stage" data-actual={actual || undefined}>
      {kind === 'audio'
        ? <audio key={source} src={source} controls preload="metadata" aria-label={path} onError={() => setFailed(true)} />
        : kind === 'video'
        ? <video key={source} src={source} controls preload="metadata" aria-label={path} onError={() => setFailed(true)} onLoadedMetadata={event => setSize(`${event.currentTarget.videoWidth} × ${event.currentTarget.videoHeight}`)} />
        : <img key={source} src={source} alt={path} draggable={false} title={actual ? '맞춰 보기' : '원본 크기로 보기'} onClick={() => setActual(value => !value)} onError={() => setFailed(true)}
          onLoad={event => setSize(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)} />}
    </div>
    {size && <div className="media-info" aria-live="polite">{size}</div>}
  </div>;
}

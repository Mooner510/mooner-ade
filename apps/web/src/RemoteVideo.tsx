import { useRef, type VideoHTMLAttributes } from 'react';
import { IconButton } from './Icon';
import { remoteClient, remoteVideoStream } from './transport';
import './remote-video.css';

export function RemoteVideo({ 'aria-label': label, ...props }: VideoHTMLAttributes<HTMLVideoElement>) {
  const dialog = useRef<HTMLDialogElement>(null), video = useRef<HTMLVideoElement>(null);
  const expand = async () => {
    const frame = dialog.current, player = video.current;
    if (!frame || !player) return;
    if (player.requestFullscreen && (remoteClient === 'desktop' || remoteVideoStream)) {
      try { await player.requestFullscreen(); return; } catch { /* use the WebView-sized player */ }
    }
    if (frame.isConnected && !frame.open) frame.showModal();
  };
  // The same video element plays inline and in the top layer, keeping playback and position.
  const close = () => dialog.current?.close();
  return <dialog className="remote-video" ref={dialog} aria-label={label} onCancel={event => { event.preventDefault(); close(); }}>
    <video {...props} ref={video} aria-label={label} controls controlsList={remoteClient === 'phone' && remoteVideoStream ? undefined : 'nofullscreen'} playsInline preload="metadata" />
    <IconButton className="remote-video-expand" icon="maximize" label="영상 전체화면" tip="none" onClick={expand} />
    <IconButton className="remote-video-close" icon="minimize" label="영상 전체화면 닫기" tip="none" onClick={close} />
  </dialog>;
}

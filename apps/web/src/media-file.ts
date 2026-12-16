// Picture, video and audio extensions supported by the media viewer. The extensions match what the server's /project-media route serves (project-files.js mediaTypes).
const kinds: Record<string, 'image' | 'video' | 'audio'> = {
  png: 'image', apng: 'image', jpg: 'image', jpeg: 'image', jfif: 'image', gif: 'image', webp: 'image', avif: 'image', svg: 'image', bmp: 'image', ico: 'image',
  mp4: 'video', webm: 'video',
  mp3: 'audio', wav: 'audio', ogg: 'audio', oga: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio', opus: 'audio'
};

export function mediaKind(path: string): 'image' | 'video' | 'audio' | null {
  const name = path.slice(path.lastIndexOf('/') + 1), dot = name.lastIndexOf('.');
  return dot > 0 ? kinds[name.slice(dot + 1).toLowerCase()] ?? null : null;
}

export const isSvgFile = (path: string) => /\.svg$/i.test(path) && mediaKind(path) === 'image';

export const projectMediaUrl = (projectId: string, path: string, version = 0) =>
  `/project-media?${new URLSearchParams({ projectId, path, ...(version && { v: String(version) }) })}`;

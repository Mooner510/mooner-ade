// The files the editor can also show as a preview (FilePreviewEditor): markdown and SVG are older; the rest are the formats a person reads more than writes.
export type PreviewKind = 'markdown' | 'json' | 'csv' | 'html' | 'mermaid';

export function previewKind(path: string): PreviewKind | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (/\.(md|markdown|mdx)$/.test(name)) return 'markdown';
  if (/\.(json|geojson|webmanifest|har)$/.test(name) || name === '.babelrc' || name === '.eslintrc') return 'json';
  if (/\.(csv|tsv)$/.test(name)) return 'csv';
  if (/\.(html?|xhtml)$/.test(name)) return 'html';
  if (/\.(mmd|mermaid)$/.test(name)) return 'mermaid';
  return null;
}

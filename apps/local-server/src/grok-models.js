import { promises as fs } from 'node:fs';
import path from 'node:path';

// Grok Build's own picker reads ~/.grok/agent-host/models_cache.json (56 models). Asking `grok agent stdio`
// for the same list starts a second process and waits on session/new, about 7s, and that process contends
// with the chat that is already running. The screen uses this file instead.
const idLike = id => typeof id === 'string' && /^[\w.-]{1,200}$/.test(id);
const parsed = new Map();

export function grokCatalogFromCache(data) {
  const models = data?.models && typeof data.models === 'object' ? Object.values(data.models) : [];
  const catalog = [], seen = new Set();
  for (const model of models) {
    const id = model?.serverModelName ?? model?.name;
    if (!idLike(id) || seen.has(id)) continue;
    seen.add(id);
    const name = typeof model.clientDisplayName === 'string' && model.clientDisplayName.trim() ? model.clientDisplayName.trim() : id;
    const window = Number.isSafeInteger(model.contextTokenLimit) && model.contextTokenLimit > 0 ? model.contextTokenLimit : 0;
    catalog.push({ id, name, family: '', window, main: true });
  }
  return catalog;
}

// Parsed once per mtime. A rewrite (Grok refetches the catalog) is noticed on the next read; variants stay out of the list.
export async function readGrokInstalledCatalog(home) {
  const file = path.join(home, 'agent-host', 'models_cache.json');
  const info = await fs.stat(file).catch(() => null);
  if (!info) return { catalog: [], mtimeMs: 0 };
  const hit = parsed.get(file);
  if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) return { catalog: hit.catalog, mtimeMs: info.mtimeMs };
  let data = null;
  try { data = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return { catalog: [], mtimeMs: info.mtimeMs }; }
  const catalog = grokCatalogFromCache(data);
  parsed.set(file, { mtimeMs: info.mtimeMs, size: info.size, catalog });
  if (parsed.size > 8) parsed.delete(parsed.keys().next().value);
  return { catalog, mtimeMs: info.mtimeMs };
}

// A running chat's list is what that process will accept. Otherwise the copy ADE saved, or Grok's own file when that copy is missing or older.
export function pickGrokModelList({ live, saved, installed, installedAt = 0 }) {
  if (live?.catalog?.length) return { ...live, source: 'live' };
  const fileWins = installed?.length && (!saved?.catalog?.length || installedAt > (saved.at ?? 0));
  if (fileWins) return { models: saved?.models ?? {}, catalog: installed, configOptions: saved?.configOptions ?? [], source: 'file' };
  if (saved?.catalog?.length) return { ...saved, source: 'saved' };
  return null;
}

// Release notes as data: the shape the changelog window and the plugin pages draw. Notes come from places this app does not
// control (the MoonerADE Hub, a plugin's own `changelog.json`), so every field is cut to plain text of a known kind and length here,
// and the rest is dropped. Never render these as HTML. Kept free of Electron so it can be tested.
import fs from 'node:fs';
import path from 'node:path';
import { isNewer, versionText } from './plugin-updates.js';

// Same kinds, same order as apps/web/src/changelog-kinds.json.
export const NOTE_KINDS = ['신규 기능', '개선', '변경', '버그 수정', '최적화'];
export const MAX_NOTE_ITEMS = 40;
const clean = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';

// One version's note: { version, date, items: [{ kind, title, text, icon?, topic? }] }, or null when it is not one.
export function validNote(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const version = versionText(value.version);
  if (!version || typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date) || !Array.isArray(value.items)) return null;
  const items = value.items.slice(0, MAX_NOTE_ITEMS).map(item => {
    const title = clean(item?.title, 80), text = clean(item?.text, 600);
    if (!NOTE_KINDS.includes(item?.kind) || !title || !text) return null;
    // `topic` is the title of a topic the public changelog entry of the same version has (the window groups the note under it); it is plain text like the rest and means nothing when no such topic exists.
    const topic = clean(item?.topic, 80);
    return { kind: item.kind, title, text, ...(typeof item.icon === 'string' && /^[a-z0-9-]{1,30}$/.test(item.icon) && { icon: item.icon }), ...(topic && { topic }) };
  }).filter(Boolean);
  return items.length ? { version, date: value.date, items } : null;
}

// A list of notes, newest version first, at most `max`; a version listed twice is kept once (the first). Not an array: [].
export function validNotes(value, max) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  return value.slice(0, max * 2).map(validNote).filter(note => note && !seen.has(note.version) && seen.add(note.version))
    .sort((a, b) => isNewer(a.version, b.version) ? -1 : isNewer(b.version, a.version) ? 1 : 0).slice(0, max);
}

// A plugin's own history (docs/PLUGINS.md "패치노트"): `changelog.json` in the plugin folder. A file that is missing, too large, a link or
// not valid costs only the history (the page shows none), never the plugin.
export const MAX_PLUGIN_NOTES = 30;
const MAX_CHANGELOG_BYTES = 256 * 1024;
export function readChangelog(folder) {
  try {
    const file = path.join(folder, 'changelog.json'), stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > MAX_CHANGELOG_BYTES) return [];
    return validNotes(JSON.parse(fs.readFileSync(file, 'utf8')), MAX_PLUGIN_NOTES);
  } catch { return []; }
}

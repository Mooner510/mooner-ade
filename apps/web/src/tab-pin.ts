// Pinned editor tabs: a Leaf keeps `pinned` (a subset of `tabs`), and pinned tabs always come first in `tabs`.
export type PinState = { tabs: string[]; pinned: string[] };

// Pin or unpin one tab. Pinning moves it to the end of the pinned run; unpinning leaves it where it is, first of the rest.
export function togglePin({ tabs, pinned }: PinState, spec: string): PinState {
  const kept = pinned.filter(item => tabs.includes(item) && item !== spec);
  const next = pinned.includes(spec) ? kept : tabs.includes(spec) ? [...kept, spec] : kept;
  return { pinned: next, tabs: [...next, ...tabs.filter(item => !next.includes(item))] };
}

// A close that a pin refused: the editor group draws the notice next to its tab (Panes.tsx EditorGroup).
export const PINNED_TAB_EVENT = 'ade:pinned-tab';
export const refusePinnedClose = (group: string, spec: string) => window.dispatchEvent(new CustomEvent<{ group: string; spec: string }>(PINNED_TAB_EVENT, { detail: { group, spec } }));

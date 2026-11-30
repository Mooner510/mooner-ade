import { useEffect, useImperativeHandle } from 'react';

export const showKeys = keys => keys;
export function Workspace({ ref, root, onStatus }) {
  useImperativeHandle(ref, () => Object.fromEntries(['selectTab', 'selectPane', 'closePane', 'moveTab', 'mergeTabs', 'movePane', 'closeTab', 'renameTab'].map(name => [name, (...args) => window.calls.push([name, ...args])])));
  useEffect(() => {
    const tabs = [
      { id: 'group', label: 'Group', panes: [{ id: 'one', label: 'Terminal one', kind: 'terminal', focused: true }, { id: 'two', label: 'Terminal two', kind: 'terminal', agent: 'codex' }] },
      { id: 'other', label: 'Other terminal', panes: [] }
    ];
    const [, order, extra] = location.pathname.split('/');
    if (order === 'reverse') tabs.reverse();
    if (extra === 'extra') tabs.push({ id: 'extra', label: 'Extra terminal', panes: [] });
    onStatus(root, { id: 'project', name: 'Project', loaded: true, attention: 0, activeTab: 'group', tabs });
  }, [root, onStatus]);
  return null;
}

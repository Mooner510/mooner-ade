// A plugin's panel in the workspace (plugin API v7 `ui.panels`, docs/PLUGINS.md "플러그인 패널"): a pane like a console tab, whose content the plugin
// draws in the sandboxed frame of PluginFrame.tsx. Its frame loads the first time the pane is shown and stays while the tab is hidden.
import { useEffect, useState } from 'react';
import type { Leaf } from './api';
import { IconButton } from './Icon';
import { PluginFrame } from './PluginFrame';
import { PluginIcon, usePluginsState } from './PluginSettings';
import { usePluginPanels } from './plugin-screens';
import { can } from './transport';

// What a panel shows outside its pane (`ade.open`) is the app shell's to do (main.tsx).
const open = (kind: string, id: string) => { window.dispatchEvent(new CustomEvent('ade:plugin-open', { detail: { kind, id } })); };

export function PluginPanelPane({ leaf, projectId, focused, zoomed, visible, onFocus, onZoom, onClose }: { leaf: Leaf; projectId: string; focused: boolean; zoomed: boolean; visible: boolean; onFocus(id: string): void; onZoom(id: string): void; onClose(id: string): void }) {
  const panels = usePluginPanels(), panel = panels?.find(item => item.id === leaf.plugin && item.panel === leaf.panel);
  const plugin = usePluginsState()?.plugins.find(item => item.id === leaf.plugin);
  const [seen, setSeen] = useState(visible);
  useEffect(() => { if (visible) setSeen(true); }, [visible]);
  const note = !can('plugins/panels') ? 'PC의 원격 접속 플러그인을 업데이트하면 여기에서도 보입니다.' : panels && !panel ? '플러그인이 꺼져 있거나 없습니다. 켜면 이 자리에 다시 보입니다.' : '';
  return <section className={`terminal-pane plugin-panel-pane ${focused ? 'focused' : ''}`} data-feedback-region="플러그인 패널 pane" onMouseDownCapture={() => onFocus(leaf.id)} onFocus={() => onFocus(leaf.id)}>
    <div className="pane-tools" role="toolbar" aria-label="플러그인 패널">
      <span className="pane-title"><span className="pane-mark">{plugin ? <PluginIcon plugin={plugin} size={12} /> : null}</span><span className="pane-label">{panel?.name ?? plugin?.name ?? '플러그인 패널'}</span></span>
      <span className="pane-actions"><IconButton icon={zoomed ? 'minimize' : 'maximize'} tip="header" label={zoomed ? '원래 크기로' : '최대화'} action="zoom" onClick={() => onZoom(leaf.id)} /><IconButton icon="x" label="pane 닫기" onClick={() => onClose(leaf.id)} /></span>
    </div>
    {note ? <div className="plugin-frame-note"><p>{note}</p></div>
      : panel && seen && projectId ? <PluginFrame screen={panel} projectId={projectId} active={visible} onOpen={open} onActive={() => onFocus(leaf.id)} /> : null}
  </section>;
}

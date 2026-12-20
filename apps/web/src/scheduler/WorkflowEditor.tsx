// A workflow's graph (docs/SCHEDULER.md "워크플로", server model.js and graph.js): the editor (node palette, canvas, the picked node's form) and
// the read-only view that a workflow's page and a run show, with each node's state of that run drawn on it.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  addEdge, Background, BaseEdge, Controls, Handle, MarkerType, MiniMap, Panel, Position, ReactFlow, ReactFlowProvider, useEdgesState, useEdges, useNodesInitialized, useNodesState, useNodesStore, useReactFlow, useViewportStore,
  type Connection, type Edge as FlowEdge, type EdgeProps, type Node as FlowNode, type NodeProps, type NodesStore
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { api, chooseFolder } from '../api';
import type { AgentAccounts } from '../ChatStatus';
import { efforts } from '../chat-model';
import { agentNames } from '../Editor';
import { errorText } from '../errors';
import { Icon, IconButton, type IconName } from '../Icon';
import { PanelResizer, panelWidthStyle, useEdgeResize } from '../PanelResizer';
import { EffortSelect, fitEffort, ModelSelect } from '../ModelSelect';
import { Dropdown, Modal } from '../views';
import { pathOf, routeWiresDown, tidy, type Box, type Route, type Wire } from './wire-router';
import { arrangeDown, crowded, flowsDown, type LNode } from './workflow-layout';
import {
  CHANNEL_LABEL, PRIORITY, schedCall, STATUS_LABEL, useScheduler,
  type AssignOp, type CondItem, type Condition, type DraftChannel, type NodeRun, type RunStatus, type SchedAgent, type Scope, type WfEdge, type WfNode, type WfType, type Workflow
} from './store';

// ---- what each node is (the palette's groups) ----
type Meta = { label: string; icon: IconName; hint: string; group: '이벤트' | '동작' | '제어' | 'AI' | '이슈' };
const META: Record<WfType, Meta> = {
  start: { label: '시작', icon: 'play', hint: '어떤 방법으로 시작해도 여기서 출발합니다', group: '이벤트' },
  failure: { label: '실패하면', icon: 'alert', hint: '어느 노드에서든 오류가 나면 여기서 다시 시작합니다', group: '이벤트' },
  ai: { label: 'AI 지시', icon: 'bot', hint: 'AI 에이전트에게 지시하고 답을 기다립니다', group: '동작' },
  shell: { label: '셸 실행', icon: 'terminal', hint: '명령이나 스크립트를 실행합니다', group: '동작' },
  ade: { label: 'ADE 조작', icon: 'tool', hint: 'MCP 도구 하나를 부릅니다', group: '동작' },
  branch: { label: '분기', icon: 'branch', hint: '조건에 맞는 갈래로 갑니다', group: '제어' },
  loop: { label: '반복', icon: 'refresh', hint: '목록 각각, n번, 조건이 참인 동안 반복합니다', group: '제어' },
  wait: { label: '기다림', icon: 'clock', hint: '시간, 시각, 조건을 기다립니다', group: '제어' },
  ask: { label: '묻기', icon: 'info', hint: '실행을 멈추고 사람의 답을 기다립니다', group: '제어' },
  notify: { label: '알림', icon: 'bell', hint: 'OS와 폰에 알립니다', group: '제어' },
  set: { label: '값 저장', icon: 'tag', hint: '변수에 값을 넣거나 더합니다', group: '제어' },
  join: { label: '합류', icon: 'merge', hint: '여러 갈래를 기다렸다가 이어 갑니다', group: '제어' },
  finish: { label: '완료', icon: 'check', hint: '성공이나 실패로 끝냅니다', group: '제어' },
  session: { label: 'AI 세션 열기', icon: 'chat', hint: '태그를 단 AI 대화를 엽니다', group: 'AI' },
  'issue.find': { label: '이슈 찾기', icon: 'search', hint: 'DB에서 이슈를 찾습니다', group: '이슈' },
  'issue.save': { label: '이슈 저장', icon: 'save', hint: '이슈를 만들거나 고칩니다', group: '이슈' },
  'issue.remove': { label: '이슈 지우기', icon: 'trash', hint: '이슈를 지웁니다', group: '이슈' },
  'issue.note': { label: '이슈 기록', icon: 'edit', hint: '이슈 기록에 한 줄 남깁니다', group: '이슈' },
  'issue.ask': { label: '이슈 질문', icon: 'info', hint: '이슈에 질문을 답니다', group: '이슈' },
  'issue.draft': { label: '초안 넣기', icon: 'send', hint: '이슈에 회신 초안을 넣습니다', group: '이슈' }
};
const GROUPS: Meta['group'][] = ['이벤트', '동작', '제어', 'AI', '이슈'];
const ENTRIES: WfType[] = ['start', 'failure'];
const WORKING: WfType[] = ['ai', 'shell', 'ade', 'session', 'issue.find', 'issue.save', 'issue.remove', 'issue.note', 'issue.ask', 'issue.draft'];
const NAMED: WfType[] = [...WORKING, 'ask'];
export function handlesOf(node: WfNode): string[] {
  if (node.type === 'finish') return [];
  if (node.type === 'branch') return [...(node.branches ?? []).map(item => item.id), 'else'];
  if (node.type === 'loop') return ['body', 'done'];
  if (node.type === 'wait') return node.mode === 'condition' ? ['out', 'timeout'] : ['out'];
  if (node.type === 'ask') return [...(node.options ?? []).map(item => item.id), ...(node.input ? ['text'] : []), ...(node.timeoutSec ? ['timeout'] : [])];
  return ['out'];
}
const handleLabel = (node: WfNode, handle: string) => handle === 'out' ? '' : handle === 'else' ? '그 외' : handle === 'body' ? '한 번' : handle === 'done' ? '끝' : handle === 'timeout' ? '시간 초과' : handle === 'text' ? '직접 입력'
  : node.branches?.find(item => item.id === handle)?.label ?? node.options?.find(item => item.id === handle)?.label ?? handle;
const SUBJECTS = [
  { value: 'node.status', label: '노드 결과' }, { value: 'node.exit', label: '종료 코드' }, { value: 'node.output', label: '출력' }, { value: 'node.answer', label: 'AI 마지막 답' },
  { value: 'node.json', label: '출력 JSON 값' }, { value: 'var', label: '변수' }, { value: 'text', label: '값(템플릿)' }, { value: 'proc.on', label: '켜 둔 프로세스' },
  { value: 'port.open', label: '포트 열림' }, { value: 'file.exists', label: '파일 있음' }, { value: 'time', label: '현재 시각' }, { value: 'weekday', label: '요일' }
];
const OPS = [{ value: 'eq', label: '같음' }, { value: 'ne', label: '다름' }, { value: 'contains', label: '포함' }, { value: 'regex', label: '정규식' }, { value: 'gt', label: '보다 큼' }, { value: 'gte', label: '이상' }, { value: 'lt', label: '보다 작음' }, { value: 'lte', label: '이하' }, { value: 'in', label: '다음 중 하나' }];
const YES_NO = ['proc.on', 'port.open', 'file.exists'];
const NODE_STATUSES = ['done', 'failed'];
const OP_MARK: Record<AssignOp, string> = { set: '=', add: '+=', append: '목록에 넣기', remove: '목록에서 빼기' };
const SHELLS = [{ value: '', label: '자동' }, { value: 'bash', label: 'bash' }, { value: 'zsh', label: 'zsh' }, { value: 'sh', label: 'sh' }, { value: 'pwsh', label: 'PowerShell 7' }, { value: 'powershell', label: 'Windows PowerShell' }, { value: 'cmd', label: 'cmd' }];

type Lookups = { dbs: Map<string, string> };
function summary(node: WfNode, look: Lookups) {
  const db = node.db ? look.dbs.get(node.db) ?? 'DB 없음' : '';
  switch (node.type) {
    case 'ai': return node.target === 'new' ? `새 세션, ${agentNames[node.agent ?? 'claude']}` : `세션 ${node.tag ?? ''}`;
    case 'session': return `${node.tag ?? ''}, ${agentNames[node.agent ?? 'claude']}${node.keep ? ', 이어 쓰기' : ''}`;
    case 'shell': return (node.script ?? '').split('\n')[0].slice(0, 40) + (node.keep ? ' (켜 두기)' : '');
    case 'ade': return `${node.server ?? ''} ${node.tool ?? ''}`;
    case 'loop': return node.mode === 'count' ? `${node.count ?? ''}번` : node.mode === 'while' ? '조건이 참인 동안' : '목록 각각';
    case 'wait': return node.mode === 'until' ? `${node.at ?? '--:--'}까지` : node.mode === 'condition' ? '조건이 맞을 때까지' : `${node.delaySec ?? 60}초`;
    case 'ask': case 'notify': return node.text ?? '';
    case 'join': return node.mode === 'any' ? '하나가 오면' : '모두 오면';
    case 'set': return (node.assign ?? []).map(item => `${item.var} ${OP_MARK[item.op] ?? '='} ${item.value}`).join(', ');
    case 'finish': return node.status === 'failure' ? '실패로 끝냄' : '성공으로 끝냄';
    case 'issue.draft': return `${db}, ${CHANNEL_LABEL[node.channel ?? 'other']}`;
    case 'issue.find': case 'issue.save': case 'issue.remove': case 'issue.note': case 'issue.ask': return db;
    default: return '';
  }
}
export const nodeTitle = (node: WfNode) => node.label || node.name || META[node.type].label;

// ---- the canvas ----
type Data = { node: WfNode; run?: NodeRun };
type FlowNodeT = FlowNode<Data, 'wf'>;
const Lookup = createContext<Lookups & { readOnly: boolean }>({ dbs: new Map(), readOnly: true });
const RUN_TONE: Record<string, string> = { running: 'work', done: 'done', failed: 'fail', stopped: 'rest', timeout: 'fail', skipped: 'rest' };
function NodeView({ data, selected }: NodeProps<FlowNodeT>) {
  const look = useContext(Lookup), { node, run } = data, meta = META[node.type];
  const handles = handlesOf(node), text = summary(node, look), waiting = Boolean(run?.waiting);
  return <div className="wf-node" data-type={node.type} data-tone={waiting ? 'warn' : run?.status ? RUN_TONE[run.status] : undefined} data-selected={selected || undefined}>
    {!ENTRIES.includes(node.type) && <Handle type="target" position={Position.Top} isConnectable={!look.readOnly} />}
    <div className="wf-node-head"><Icon name={meta.icon} size={13} /><b>{nodeTitle(node)}</b></div>
    {text && <small className="wf-node-text">{text}</small>}
    {run?.status && <small className="wf-node-run">{waiting ? '답을 기다리는 중' : STATUS_LABEL[run.status as RunStatus] ?? run.status}{(run.count ?? 0) > 1 ? `, ${run.count}회` : ''}{(run.attempts ?? 0) > 1 ? `, 시도 ${run.attempts}` : ''}</small>}
    {handles.length === 1 && handles[0] === 'out' ? <Handle type="source" id="out" position={Position.Bottom} isConnectable={!look.readOnly} />
      : handles.length > 0 && <div className="wf-outs">{handles.map(handle => <div key={handle} className="wf-out" data-handle={handle}><span>{handleLabel(node, handle)}</span><Handle type="source" id={handle} position={Position.Bottom} isConnectable={!look.readOnly} /></div>)}</div>}
  </div>;
}
const NODE_TYPES = { wf: NodeView };
const edgeOf = (edge: WfEdge): FlowEdge => ({ id: edge.id, type: 'wf', source: edge.from, sourceHandle: edge.handle, target: edge.to, data: { max: edge.max }, className: `wf-edge wf-edge-${edge.handle === 'timeout' ? 'fail' : 'ok'}`, markerEnd: { type: MarkerType.ArrowClosed } });

// ---- the wires ----
// Where every wire runs is worked out once for the whole canvas (wire-router.ts) from the nodes' boxes and the handles' places, inside the flow so a
// dragged node's wires follow it. A wire whose nodes are not measured yet is drawn as a plain one-step line.
const Routes = createContext<Map<string, Route>>(new Map());
// What the router needs of a node: its box and where its handles are (a source handle's outer edge at the bottom, a target's at the top).
type Placed = { box: Box; out: Record<string, [number, number]>; into: [number, number] | null };
function placedOf(state: NodesStore): Record<string, Placed> {
  const placed: Record<string, Placed> = {};
  for (const [id, node] of state.nodeLookup) {
    const w = node.measured.width, h = node.measured.height; if (!w || !h) continue;
    const at = node.internals.positionAbsolute, bounds = node.internals.handleBounds, out: Record<string, [number, number]> = {};
    for (const handle of bounds?.source ?? []) out[handle.id ?? ''] = [Math.round(at.x + handle.x + handle.width / 2), Math.round(at.y + handle.y + handle.height)];
    const into = bounds?.target?.[0];
    placed[id] = { box: { x: Math.round(at.x), y: Math.round(at.y), w, h }, out, into: into ? [Math.round(at.x + into.x + into.width / 2), Math.round(at.y + into.y)] : null };
  }
  return placed;
}
function WireRouter({ onRoutes }: { onRoutes(routes: Map<string, Route>): void }) {
  const placed = useNodesStore(state => JSON.stringify(placedOf(state))), edges = useEdges();
  const links = JSON.stringify(edges.map(edge => [edge.id, edge.source, edge.sourceHandle ?? '', edge.target]));
  useLayoutEffect(() => {
    const where = JSON.parse(placed) as Record<string, Placed>, wires: Wire[] = [];
    for (const [id, source, handle, target] of JSON.parse(links) as string[][]) {
      const from = where[source], to = where[target], out = from?.out[handle];
      if (out && to?.into) wires.push({ id, from: source, to: target, sx: out[0], sy: out[1], tx: to.into[0], ty: to.into[1] });
    }
    onRoutes(routeWiresDown(Object.fromEntries(Object.entries(where).map(([id, item]) => [id, item.box])), wires));
  }, [placed, links, onRoutes]);
  return null;
}
function WireEdge({ id, sourceX, sourceY, targetX, targetY, markerEnd, data }: EdgeProps) {
  const route = useContext(Routes).get(id), max = (data as { max?: number } | undefined)?.max;
  const mid = (sourceY + targetY) / 2, points = route?.points ?? tidy([{ x: sourceX, y: sourceY }, { x: sourceX, y: mid }, { x: targetX, y: mid }, { x: targetX, y: targetY }]);
  return <BaseEdge id={id} path={pathOf(points)} markerEnd={markerEnd} label={max ? `최대 ${max}회` : undefined} labelX={route?.label.x ?? (sourceX + targetX) / 2} labelY={route?.label.y ?? mid} />;
}
const EDGE_TYPES = { wf: WireEdge };
// A node's box before it is measured, for the places a graph is arranged without a canvas (the read-only view).
const guessBox = (node: WfNode): LNode => ({ id: node.id, x: node.x, y: node.y, w: 220, h: 64 + (handlesOf(node).length > 1 ? handlesOf(node).length * 18 : 0), outs: handlesOf(node) });
// The read-only view arranges the nodes itself once the canvas has measured them (the same arrangement as 정리 in the editor): in columns, folded into
// as many bands as make the graph largest on this pane (workflow-layout.ts), so a long chain is not a strip wider than the screen.
function Tidy({ workflow, fill, onPlaces }: { workflow: Pick<Workflow, 'nodes' | 'edges'>; fill: boolean; onPlaces(places: Map<string, { x: number; y: number }> | null): void }) {
  // (a read-only flow has no onNodesChange to hand the sizes back to, so `useNodesInitialized` never turns true there: the store's own sizes are read)
  const sizes = useNodesStore(state => JSON.stringify(Object.fromEntries([...state.nodeLookup].map(([id, node]) => [id, [node.measured.width ?? 0, node.measured.height ?? 0]])))), flow = useReactFlow(), [fit, setFit] = useState('');
  // the pane's size in steps of 40, so a window dragged a little does not fold the graph again at every pixel
  const pane = useViewportStore(state => `${Math.round(state.width / 40) * 40}x${Math.round(state.height / 40) * 40}`);
  // the view follows once the moved nodes are in the flow (an effect of this component runs after the flow's own)
  useEffect(() => { if (fit) void flow.fitView({ padding: fitPad(fill), maxZoom: 1 }); }, [fit, flow, fill]);
  useEffect(() => {
    const size = JSON.parse(sizes) as Record<string, [number, number]>;
    if (!workflow.nodes.every(node => size[node.id]?.[0] && size[node.id][1])) return;
    const boxes: LNode[] = workflow.nodes.map(node => ({ id: node.id, x: node.x, y: node.y, w: size[node.id][0], h: size[node.id][1], outs: handlesOf(node) }));
    const [width, height] = pane.split('x').map(Number);
    const places = arrangeDown(boxes, workflow.edges.map(item => ({ from: item.from, to: item.to, handle: item.handle })), width && height ? { width, height } : undefined);
    onPlaces(places); setFit(JSON.stringify([...places]));
  }, [sizes, workflow, pane, onPlaces]);
  return null;
}
const nodeOf = (node: WfNode, run?: NodeRun): FlowNodeT => ({ id: node.id, type: 'wf', position: { x: node.x, y: node.y }, data: { node, ...(run && { run }) }, deletable: node.type !== 'start' });
const graphOf = (nodes: FlowNodeT[], edges: FlowEdge[]) => ({
  nodes: nodes.map(item => ({ ...item.data.node, x: Math.round(item.position.x), y: Math.round(item.position.y) })),
  edges: edges.map(item => ({ id: item.id, from: item.source, handle: item.sourceHandle ?? 'out', to: item.target, ...((item.data as { max?: number } | undefined)?.max && { max: (item.data as { max: number }).max }) }))
});
const useLookups = (readOnly: boolean) => {
  const dbs = useScheduler(false).state?.dbs ?? [];
  return useMemo(() => ({ dbs: new Map(dbs.map(item => [item.id, item.name])), readOnly }), [dbs, readOnly]);
};

// A canvas fits its graph once, when it first has a size (a dialog that is still opening is 0 wide).
function useSized() {
  const box = useRef<HTMLDivElement>(null), [sized, setSized] = useState(false);
  useEffect(() => {
    const element = box.current; if (!element) return;
    const ready = () => element.clientWidth > 0 && element.clientHeight > 0;
    if (ready()) { setSized(true); return; }
    const watch = new ResizeObserver(() => { if (ready()) { setSized(true); watch.disconnect(); } });
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  return [box, sized] as const;
}

// The read-only graph fits when it opens and again when its pane changes size (a window dragged narrower, the sidebar opened), else the nodes stay cut off.
// (How the nodes lie follows the pane too: Tidy folds a long chain to the pane's shape, so the fit is as large as it can be.)
// A tab's graph has zoom buttons in its bottom-left corner: the fit leaves them room, else they cover the last node.
const fitPad = (fill: boolean) => fill ? { top: '6%', right: '6%', left: '6%', bottom: '84px' } as const : '8%';
function RefitOnResize({ fill }: { fill: boolean }) {
  const flow = useReactFlow(), size = useViewportStore(state => `${Math.round(state.width)}x${Math.round(state.height)}`);
  useEffect(() => {
    if (!size.split('x').every(Number)) return;
    const timer = setTimeout(() => void flow.fitView({ padding: fitPad(fill), maxZoom: 1 }), 450);
    return () => clearTimeout(timer);
  }, [size, flow, fill]);
  return null;
}

// The graph as it is, with a run's node states on it. `fill` takes the height its tab leaves, with zoom controls. `onPick`: a node clicked.
export function WorkflowGraph({ workflow, run, height = 300, fill = false, onPick }: { workflow: Pick<Workflow, 'nodes' | 'edges'>; run?: Record<string, NodeRun>; height?: number; fill?: boolean; onPick?(nodeId: string): void }) {
  const lookup = useLookups(true);
  const [places, setPlaces] = useState<Map<string, { x: number; y: number }> | null>(null);
  const wanted = useMemo(() => workflow.nodes.map(node => nodeOf(places ? { ...node, ...places.get(node.id) } : node, run?.[node.id])), [workflow, run, places]), edges = useMemo(() => workflow.edges.map(edgeOf), [workflow]);
  // The flow keeps the nodes' measured sizes in its own copy (a node handed in again without them has no wires until it is measured again).
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNodeT>(wanted);
  useEffect(() => { setNodes(current => wanted.map(node => { const old = current.find(item => item.id === node.id); return old?.measured ? { ...node, measured: old.measured } : node; })); }, [wanted, setNodes]);
  const [box, sized] = useSized(), [routes, setRoutes] = useState(new Map<string, Route>());
  return <Lookup.Provider value={lookup}><Routes.Provider value={routes}><div className={`wf-graph${fill ? ' fill' : ''}`} style={fill ? undefined : { height }} ref={box}>
    {sized && <ReactFlow nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} onNodesChange={onNodesChange} fitView fitViewOptions={{ padding: fitPad(fill), maxZoom: 1 }} nodesDraggable={false} nodesConnectable={false} elementsSelectable={Boolean(onPick)}
      onNodeClick={onPick ? (_, node) => onPick(node.id) : undefined} proOptions={{ hideAttribution: true }} minZoom={0.2}>
      <Background gap={16} size={1} /><WireRouter onRoutes={setRoutes} /><Tidy workflow={workflow} fill={fill} onPlaces={setPlaces} /><RefitOnResize fill={fill} />
      {fill && <Controls showInteractive={false} />}
    </ReactFlow>}
  </div></Routes.Provider></Lookup.Provider>;
}

// What the server accepts but is likely a slip: nodes neither event reaches, conditions with nothing to check.
const emptyCondition = (condition?: Condition): boolean => !condition || !condition.items.length || condition.items.every(item => 'items' in item && emptyCondition(item));
export function workflowWarnings(flow: Pick<Workflow, 'nodes' | 'edges'>): string[] {
  const reached = new Set<string>(), queue = flow.nodes.filter(node => ENTRIES.includes(node.type)).map(node => node.id);
  while (queue.length) { const id = queue.pop()!; if (reached.has(id)) continue; reached.add(id); for (const edge of flow.edges) if (edge.from === id) queue.push(edge.to); }
  const name = (node: WfNode) => `"${nodeTitle(node)}"`, out: string[] = [];
  const lone = flow.nodes.filter(node => !reached.has(node.id));
  if (lone.length) out.push(`${lone.map(name).join(', ')} 노드는 시작에서 이어지지 않아 실행되지 않습니다.`);
  const empty = flow.nodes.filter(node => ((node.type === 'wait' || node.type === 'loop') && node.mode === (node.type === 'wait' ? 'condition' : 'while') && emptyCondition(node.condition)) || (node.type === 'branch' && node.branches?.some(branch => emptyCondition(branch.condition))));
  if (empty.length) out.push(`${empty.map(name).join(', ')} 노드의 조건이 비어 있습니다.`);
  return out;
}

// ---- small form parts ----
function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) { return <label className="wf-field"><span>{label}</span>{children}{hint && <small className="wf-hint">{hint}</small>}</label>; }
function NumberField({ label, value, onChange, min = 0, max }: { label: string; value: number | undefined; onChange(value: number): void; min?: number; max: number }) {
  return <Field label={label}><input type="number" aria-label={label} min={min} max={max} value={value ?? ''} onChange={event => onChange(Math.min(max, Math.max(min, Number(event.target.value) || 0)))} /></Field>;
}
const Text = ({ label, value, onChange, placeholder, max = 300 }: { label: string; value?: string; onChange(value: string): void; placeholder?: string; max?: number }) =>
  <Field label={label}><input type="text" aria-label={label} maxLength={max} value={value ?? ''} placeholder={placeholder} onChange={event => onChange(event.target.value)} /></Field>;
const Area = ({ label, value, onChange, placeholder, rows = 4, code = false, hint }: { label: string; value?: string; onChange(value: string): void; placeholder?: string; rows?: number; code?: boolean; hint?: ReactNode }) =>
  <Field label={label} hint={hint}><textarea aria-label={label} rows={rows} className={code ? 'sched-code' : undefined} spellCheck={!code} value={value ?? ''} placeholder={placeholder} onChange={event => onChange(event.target.value)} /></Field>;
const Check = ({ label, checked, onChange }: { label: string; checked: boolean; onChange(value: boolean): void }) => <label className="wf-check"><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />{label}</label>;
function FolderField({ label, value, onChange, placeholder }: { label: string; value?: string; onChange(value: string): void; placeholder: string }) {
  return <Field label={label}><span className="sched-folder">
    <input type="text" aria-label={label} value={value ?? ''} placeholder={placeholder} spellCheck={false} onChange={event => onChange(event.target.value)} />
    <IconButton icon="folderOpen" label={`${label} 고르기`} onClick={() => void chooseFolder(label, value ?? '').then(path => { if (path) onChange(path); })} />
  </span></Field>;
}
const envText = (env: Record<string, string> = {}) => Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n');
const envOf = (text: string) => Object.fromEntries(text.split('\n').map(line => [line.slice(0, line.indexOf('=')).trim(), line.slice(line.indexOf('=') + 1)]).filter(([key]) => key));

// ---- conditions ----
type Names = { nodes: string[]; procs: string[] };
function ConditionEditor({ value, onChange, names, depth = 0 }: { value: Condition; onChange(value: Condition): void; names: Names; depth?: number }) {
  const put = (index: number, item: CondItem | Condition) => onChange({ ...value, items: value.items.map((entry, at) => at === index ? item : entry) });
  const drop = (index: number) => onChange({ ...value, items: value.items.filter((_, at) => at !== index) });
  return <div className="wf-cond" data-depth={depth}>
    <div className="wf-cond-mode"><div className="sched-presets" role="group" aria-label="조건 묶음 방식">{(['and', 'or'] as const).map(mode => <button key={mode} type="button" aria-pressed={value.mode === mode} onClick={() => onChange({ ...value, mode })}>{mode === 'and' ? '모두 맞으면' : '하나라도 맞으면'}</button>)}</div></div>
    {value.items.map((item, index) => 'items' in item
      ? <div key={index} className="wf-cond-group"><ConditionEditor value={item} onChange={next => put(index, next)} names={names} depth={depth + 1} /><IconButton icon="trash" label="묶음 빼기" onClick={() => drop(index)} /></div>
      : <CondRow key={index} item={item} onChange={next => put(index, next)} onRemove={() => drop(index)} names={names} />)}
    <div className="wf-cond-add">
      <button type="button" className="set-btn" onClick={() => onChange({ ...value, items: [...value.items, names.nodes.length ? { subject: 'node.status', op: 'eq', node: names.nodes[names.nodes.length - 1], value: 'done' } : { subject: 'text', op: 'eq', text: '', value: '' }] })}><Icon name="plus" size={13} />조건</button>
      {depth < 2 && <button type="button" className="set-btn" onClick={() => onChange({ ...value, items: [...value.items, { mode: value.mode === 'and' ? 'or' : 'and', items: [] }] })}><Icon name="plus" size={13} />묶음</button>}
    </div>
  </div>;
}
function CondRow({ item, onChange, onRemove, names }: { item: CondItem; onChange(item: CondItem): void; onRemove(): void; names: Names }) {
  const set = (change: Partial<CondItem>) => onChange({ ...item, ...change }), yesNo = YES_NO.includes(item.subject);
  const subject = (next: string) => {
    const base: CondItem = { subject: next, op: YES_NO.includes(next) ? 'true' : 'eq' };
    if (next.startsWith('node.')) base.node = item.node ?? names.nodes[names.nodes.length - 1] ?? '';
    if (next === 'proc.on') base.node = names.procs[0] ?? '';
    if (next === 'node.status') base.value = 'done';
    if (next === 'port.open') { base.port = 22; base.host = '127.0.0.1'; }
    if (next === 'time') base.value = '09:00';
    if (next === 'text') base.text = '';
    onChange(base);
  };
  const pick = (list: string[]) => <Dropdown label="노드" value={item.node ?? ''} options={list.length ? list.map(name => ({ value: name, label: name })) : [{ value: '', label: '이름 붙은 노드 없음' }]} onChange={node => set({ node })} />;
  return <div className="wf-cond-row">
    <Dropdown label="조건 대상" value={item.subject} options={SUBJECTS} onChange={subject} />
    {item.subject.startsWith('node.') && pick(names.nodes)}
    {item.subject === 'proc.on' && pick(names.procs)}
    {item.subject === 'node.json' && <input type="text" aria-label="JSON 경로" placeholder="data.items[0].id" value={item.path ?? ''} onChange={event => set({ path: event.target.value })} />}
    {item.subject === 'var' && <input type="text" aria-label="변수 이름" placeholder="변수 또는 state.이름" value={item.var ?? ''} onChange={event => set({ var: event.target.value })} />}
    {item.subject === 'text' && <input type="text" aria-label="읽을 값" placeholder="${issue.status}" value={item.text ?? ''} onChange={event => set({ text: event.target.value })} />}
    {item.subject === 'port.open' && <><input type="text" aria-label="호스트" className="wf-short" value={item.host ?? '127.0.0.1'} onChange={event => set({ host: event.target.value })} /><input type="number" aria-label="포트" className="wf-short" min={1} max={65535} value={item.port ?? ''} onChange={event => set({ port: Number(event.target.value) })} /></>}
    {item.subject === 'file.exists' && <input type="text" aria-label="파일 경로" placeholder="/절대/경로" value={item.file ?? ''} onChange={event => set({ file: event.target.value })} />}
    {yesNo ? <Dropdown label="비교" value={item.op} options={[{ value: 'true', label: '예' }, { value: 'false', label: '아니오' }]} onChange={op => set({ op })} />
      : <Dropdown label="비교" value={item.op} options={item.subject === 'time' ? OPS.filter(op => ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'].includes(op.value)) : OPS} onChange={op => set({ op })} />}
    {!yesNo && (item.subject === 'node.status' && (item.op === 'eq' || item.op === 'ne')
      ? <Dropdown label="결과" value={item.value ?? 'done'} options={NODE_STATUSES.map(status => ({ value: status, label: STATUS_LABEL[status as RunStatus] }))} onChange={value => set({ value })} />
      : item.subject === 'time' ? <input type="time" aria-label="시각" value={item.value ?? ''} onChange={event => set({ value: event.target.value })} />
      : <input type="text" aria-label="값" placeholder={item.subject === 'weekday' ? '1,2,3,4,5 (0은 일요일)' : '값'} value={item.value ?? ''} onChange={event => set({ value: event.target.value })} />)}
    <IconButton icon="x" label="조건 빼기" onClick={onRemove} />
  </div>;
}

// ---- the AI a node opens ----
function useTools(root: string) {
  const [servers, setServers] = useState<{ server: string; tools: { name: string; description: string }[] }[]>([]);
  useEffect(() => { let live = true; void api<{ servers: typeof servers }>('sched/tools', { root }).then(answer => { if (live) setServers(answer.servers); }, () => {}); return () => { live = false; }; }, [root]);
  return servers;
}
function AiSpec({ node, set, global }: { node: WfNode; set(change: Partial<WfNode>): void; global: boolean }) {
  const [accounts, setAccounts] = useState<AgentAccounts | null>(null);
  useEffect(() => { void api<AgentAccounts>('agent-accounts/status').then(setAccounts, () => setAccounts(null)); }, []);
  // A saved node may still name Cursor (support ended): it stays in the list as an unknown option so the user can see it and switch away.
  const retired = (node.agent as string | undefined) === 'cursor', agent: SchedAgent = retired ? 'claude' : (node.agent ?? 'claude'), list = accounts?.agents[agent]?.accounts ?? [];
  const modes = [{ value: 'plan', label: '계획' }, { value: 'auto', label: '자동' }, { value: 'bypass', label: 'Bypass' }];
  const agents = [...(retired ? [{ value: 'cursor', label: 'Cursor (지원 종료)', icon: 'cursor' }] : []), ...(['claude', 'codex'] as SchedAgent[]).map(item => ({ value: item, label: agentNames[item], icon: item }))];
  return <>
    <Field label="AI 에이전트"><Dropdown label="AI 에이전트" value={retired ? 'cursor' : agent} options={agents} onChange={next => { if (next !== 'cursor') set({ agent: next as SchedAgent, model: '', effort: node.effort, mode: node.mode === 'ask' ? 'auto' : node.mode, account: '' }); }} /></Field>
    {!retired && <>
    <Field label="모델"><ModelSelect agent={agent} call={api} defaultLabel="기본 모델" value={node.model ?? ''} onChange={(model, models) => set({ model, effort: fitEffort(agent, models, model, node.effort ?? '', efforts, '') })} /></Field>
    <Field label="Effort"><EffortSelect agent={agent} call={api} model={node.model ?? ''} only={efforts} defaultLabel="기본" value={node.effort ?? ''} onChange={effort => set({ effort })} /></Field>
    <Field label="권한 모드"><Dropdown label="권한 모드" value={node.mode ?? 'auto'} options={modes} onChange={mode => set({ mode })} /></Field>
    <Field label="계정"><Dropdown label="계정" value={node.account ?? ''} options={[{ value: '', label: '기본 계정' }, ...list.map(account => ({ value: account.id, label: account.label || account.id }))]} onChange={account => set({ account })} /></Field>
    </>}
    <FolderField label="작업 폴더" value={node.folder} placeholder={global ? '필수: 폴더를 고르세요' : '비우면 프로젝트 폴더'} onChange={folder => set({ folder })} />
    <Check label="워크트리에서 실행" checked={node.worktree === true} onChange={worktree => set({ worktree })} />
  </>;
}

// ---- the picked node's form ----
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
type FormProps = { node: WfNode; onChange(node: WfNode): void; names: Names; tags: string[]; global: boolean; root: string };
function NodeForm({ node, onChange, names, tags, global, root }: FormProps) {
  const set = (change: Partial<WfNode>) => onChange({ ...node, ...change });
  const dbs = useScheduler(false).state?.dbs ?? [], servers = useTools(root);
  const dbPick = <Field label="이슈 DB"><Dropdown label="이슈 DB" value={node.db ?? ''} options={[{ value: '', label: dbs.length ? '고르세요' : '이슈 DB가 없습니다' }, ...dbs.map(db => ({ value: db.id, label: db.name }))]} onChange={db => set({ db })} /></Field>;
  const issuePick = <Text label="이슈" value={node.issue} placeholder="${issue.id}" onChange={issue => set({ issue })} />;
  return <div className="wf-form">
    <Text label="표시 이름" value={node.label} max={60} placeholder={META[node.type].label} onChange={label => set({ label })} />
    {NAMED.includes(node.type) && <Field label="노드 이름 (값 전달용)" hint={node.name ? <>다음 노드에서 <code>{`\${nodes.${node.name}.${node.type === 'ai' || node.type === 'ask' ? 'answer' : 'output'}}`}</code>로 읽습니다.</> : '비우면 다른 노드가 이 노드의 결과를 읽을 수 없습니다.'}>
      <input type="text" aria-label="노드 이름" maxLength={40} value={node.name ?? ''} aria-invalid={(node.name && !NAME.test(node.name)) || undefined} placeholder="예: draft" onChange={event => set({ name: event.target.value })} />
    </Field>}
    {node.type === 'ai' && <>
      <Field label="보낼 곳"><Dropdown label="보낼 곳" value={node.target ?? 'session'} options={[{ value: 'session', label: '열린 세션(태그)' }, { value: 'new', label: '이 노드만 쓰는 새 세션' }]} onChange={target => set(target === 'new' ? { target: 'new', agent: node.agent ?? 'claude', mode: node.mode ?? 'auto' } : { target: 'session', tag: tags[0] ?? '' })} /></Field>
      {(node.target ?? 'session') === 'session' ? <Field label="세션 태그" hint={tags.length ? undefined : '먼저 "AI 세션 열기" 노드를 두고 태그를 다세요.'}><Dropdown label="세션 태그" value={node.tag ?? ''} options={tags.length ? tags.map(tag => ({ value: tag, label: tag })) : [{ value: '', label: '세션 없음' }]} onChange={tag => set({ tag })} /></Field>
        : <AiSpec node={node} set={set} global={global} />}
      <Area label="지시" value={node.prompt} rows={8} placeholder="예: ${issue.title} 메일에 대한 회신 초안을 써 줘" onChange={prompt => set({ prompt })} hint="답 끝에 ade-result 블록으로 done/failed를 알리면 failed는 오류로 봅니다. 만든 파일은 ADE_ARTIFACT: 경로 로 적으면 산출물로 붙습니다." />
      <div className="wf-pair"><NumberField label="제한 시간(분, 0은 없음)" value={node.timeoutMin} max={1440} onChange={timeoutMin => set({ timeoutMin })} /><NumberField label="응답 대기(분)" value={node.waitMin} min={1} max={1440} onChange={waitMin => set({ waitMin })} /></div>
      <Check label="하위 에이전트 금지" checked={node.noSubagents === true} onChange={noSubagents => set({ noSubagents })} />
    </>}
    {node.type === 'session' && <>
      <Text label="태그" value={node.tag} max={40} placeholder="예: writer" onChange={tag => set({ tag })} />
      <AiSpec node={node} set={set} global={global} />
      <Check label="다음 실행에도 이어 쓰기" checked={node.keep === true} onChange={keep => set({ keep })} />
    </>}
    {node.type === 'shell' && <>
      <Field label="셸"><Dropdown label="셸" value={node.shell ?? ''} options={SHELLS} onChange={shell => set({ shell })} /></Field>
      <Area label="명령" code rows={8} value={node.script} placeholder={'npm test\n# 여러 줄 그대로 실행합니다'} onChange={script => set({ script })} hint={<>앞 노드 출력은 <code>ADE_NODE_이름_OUTPUT</code> 환경 변수로도 읽습니다.</>} />
      <FolderField label="작업 폴더" value={node.cwd} placeholder={global ? '비우면 홈 폴더' : '비우면 프로젝트 폴더'} onChange={cwd => set({ cwd })} />
      <Area label="환경 변수 (한 줄에 이름=값)" code rows={3} value={envText(node.env)} onChange={text => set({ env: envOf(text) })} />
      {!node.keep && <NumberField label="제한 시간(초, 0은 없음)" value={node.timeoutSec} max={604800} onChange={timeoutSec => set({ timeoutSec })} />}
      {!node.keep && <Check label="터미널에서 실행" checked={node.terminal === true} onChange={terminal => set({ terminal })} />}
      {!node.terminal && <Check label="끝날 때까지 기다리지 않고 켜 두기" checked={node.keep === true} onChange={keep => set({ keep })} />}
    </>}
    {node.type === 'ade' && <>
      <Field label="MCP 서버"><input type="text" aria-label="MCP 서버" list="wf-servers" value={node.server ?? ''} placeholder="ade_control" onChange={event => set({ server: event.target.value })} /></Field>
      <Field label="도구"><input type="text" aria-label="도구" list="wf-tools" value={node.tool ?? ''} placeholder="ade_notify" onChange={event => set({ tool: event.target.value })} /></Field>
      <datalist id="wf-servers">{servers.map(item => <option key={item.server} value={item.server} />)}</datalist>
      <datalist id="wf-tools">{(servers.find(item => item.server === node.server)?.tools ?? []).map(tool => <option key={tool.name} value={tool.name}>{tool.description.slice(0, 80)}</option>)}</datalist>
      <ArgsField key={node.id} value={node.args ?? {}} onChange={args => set({ args })} />
      {global && <FolderField label="대상 프로젝트" value={node.project} placeholder="비우면 창의 프로젝트" onChange={project => set({ project })} />}
    </>}
    {node.type === 'branch' && <>
      {(node.branches ?? []).map(branch => <div key={branch.id} className="wf-branch">
        <div className="wf-branch-head"><input type="text" aria-label="갈래 이름" maxLength={40} value={branch.label} onChange={event => set({ branches: node.branches!.map(item => item.id === branch.id ? { ...item, label: event.target.value } : item) })} />
          {node.branches!.length > 1 && <IconButton icon="trash" label="갈래 빼기" onClick={() => set({ branches: node.branches!.filter(item => item.id !== branch.id) })} />}</div>
        <ConditionEditor value={branch.condition} onChange={condition => set({ branches: node.branches!.map(item => item.id === branch.id ? { ...item, condition } : item) })} names={names} />
      </div>)}
      <button type="button" className="set-btn" disabled={(node.branches?.length ?? 0) >= 10} onClick={() => { const used = new Set(node.branches?.map(item => item.id)); let n = 1; while (used.has(`b${n}`)) n++; set({ branches: [...(node.branches ?? []), { id: `b${n}`, label: `갈래 ${n}`, condition: { mode: 'and', items: [] } }] }); }}><Icon name="plus" size={13} />갈래</button>
      <small className="wf-hint">위에서부터 처음 맞는 갈래로 가고, 맞는 것이 없으면 "그 외"로 갑니다.</small>
    </>}
    {node.type === 'loop' && <>
      <Field label="방식"><Dropdown label="방식" value={node.mode ?? 'each'} options={[{ value: 'each', label: '목록 각각' }, { value: 'count', label: 'n번' }, { value: 'while', label: '조건이 참인 동안' }]} onChange={mode => set({ mode, ...(mode === 'while' && !node.condition && { condition: { mode: 'and', items: [] } }) })} /></Field>
      {(node.mode ?? 'each') === 'each' && <Text label="목록 (JSON 배열)" value={node.list} max={2000} placeholder="${nodes.find.output}" onChange={list => set({ list })} />}
      {node.mode === 'count' && <Text label="횟수" value={node.count} max={200} placeholder="3" onChange={count => set({ count })} />}
      {node.mode === 'while' && <ConditionEditor value={node.condition ?? { mode: 'and', items: [] }} onChange={condition => set({ condition })} names={names} />}
      <NumberField label="최대 반복 횟수" value={node.max ?? 100} min={1} max={1000} onChange={max => set({ max })} />
      <small className="wf-hint">"한 번"에 몸통을 잇고, 몸통 끝을 이 노드로 다시 이으면 다음 차례가 됩니다. <code>{'${loop.item}'}</code>, <code>{'${loop.index}'}</code>로 읽습니다.</small>
    </>}
    {node.type === 'wait' && <>
      <Field label="기다릴 것"><Dropdown label="기다릴 것" value={node.mode ?? 'delay'} options={[{ value: 'delay', label: '정한 시간' }, { value: 'until', label: '특정 시각까지' }, { value: 'condition', label: '조건이 맞을 때까지' }]} onChange={mode => set({ mode, ...(mode === 'condition' && !node.condition && { condition: { mode: 'and', items: [] }, intervalSec: 10, timeoutSec: 600 }), ...(mode === 'until' && !node.at && { at: '09:00' }) })} /></Field>
      {(node.mode ?? 'delay') === 'delay' && <NumberField label="대기 시간(초)" value={node.delaySec ?? 60} min={1} max={604800} onChange={delaySec => set({ delaySec })} />}
      {node.mode === 'until' && <Field label="시각"><input type="time" aria-label="시각" value={node.at ?? ''} onChange={event => set({ at: event.target.value })} /></Field>}
      {node.mode === 'condition' && <>
        <ConditionEditor value={node.condition ?? { mode: 'and', items: [] }} onChange={condition => set({ condition })} names={names} />
        <div className="wf-pair"><NumberField label="확인 간격(초)" value={node.intervalSec ?? 10} min={1} max={3600} onChange={intervalSec => set({ intervalSec })} /><NumberField label="제한 시간(초, 0은 없음)" value={node.timeoutSec ?? 600} max={604800} onChange={timeoutSec => set({ timeoutSec })} /></div>
      </>}
    </>}
    {node.type === 'ask' && <>
      <Area label="질문" value={node.text} rows={3} placeholder="예: 이 초안을 보낼까요?" onChange={text => set({ text })} />
      <OptionList value={node.options ?? []} onChange={options => set({ options })} />
      <Check label="직접 입력도 받기" checked={node.input === true} onChange={input => set({ input })} />
      <NumberField label="기다리는 시간(초, 0은 답할 때까지)" value={node.timeoutSec ?? 0} max={2592000} onChange={timeoutSec => set({ timeoutSec })} />
      <Check label="폰에도 알림" checked={node.phone !== false} onChange={phone => set({ phone })} />
      <p className="setting-note">스케줄러 홈의 "답 기다림"과 폰에서 답합니다. AI 에이전트는 대신 답할 수 없습니다.</p>
    </>}
    {node.type === 'notify' && <>
      <Text label="제목" value={node.title} max={120} onChange={title => set({ title })} />
      <Area label="내용" value={node.text} rows={3} onChange={text => set({ text })} />
      <Check label="폰에도 알림" checked={node.phone === true} onChange={phone => set({ phone })} />
    </>}
    {node.type === 'set' && <>
      {(node.assign ?? []).map((item, index) => <div key={index} className="wf-assign">
        <input type="text" aria-label="변수 이름" placeholder="변수 또는 state.이름" value={item.var} onChange={event => set({ assign: node.assign!.map((entry, at) => at === index ? { ...entry, var: event.target.value } : entry) })} />
        <Dropdown label="방식" value={item.op} options={[{ value: 'set', label: '= 넣기' }, { value: 'add', label: '+= 숫자 더하기' }, { value: 'append', label: '목록에 넣기' }, { value: 'remove', label: '목록에서 빼기' }]} onChange={op => set({ assign: node.assign!.map((entry, at) => at === index ? { ...entry, op: op as AssignOp } : entry) })} />
        <input type="text" aria-label="값" placeholder="값" value={item.value} onChange={event => set({ assign: node.assign!.map((entry, at) => at === index ? { ...entry, value: event.target.value } : entry) })} />
        <IconButton icon="x" label="빼기" onClick={() => set({ assign: node.assign!.filter((_, at) => at !== index) })} />
      </div>)}
      <button type="button" className="set-btn" onClick={() => set({ assign: [...(node.assign ?? []), { var: '', op: 'set', value: '' }] })}><Icon name="plus" size={13} />변수</button>
    </>}
    {node.type === 'join' && <Field label="이어 갈 때"><Dropdown label="이어 갈 때" value={node.mode ?? 'all'} options={[{ value: 'all', label: '들어오는 갈래가 모두 오면' }, { value: 'any', label: '하나가 오면' }]} onChange={mode => set({ mode })} /></Field>}
    {node.type === 'finish' && <>
      <Field label="끝낼 결과"><Dropdown label="끝낼 결과" value={node.status ?? 'success'} options={[{ value: 'success', label: '성공' }, { value: 'failure', label: '실패' }]} onChange={status => set({ status: status as 'success' | 'failure' })} /></Field>
      <Text label="메시지" value={node.message} onChange={message => set({ message })} />
    </>}
    {node.type === 'failure' && <p className="setting-note">오류가 난 노드는 <code>{'${failure.node}'}</code>, 오류는 <code>{'${failure.error}'}</code>, 그 출력의 끝은 <code>{'${failure.output}'}</code>로 읽습니다.</p>}
    {node.type === 'start' && <p className="setting-note">시작한 방법은 <code>{'${trigger}'}</code>, 이슈에서 시작했으면 그 이슈는 <code>{'${issue.title}'}</code> 등으로 읽습니다.</p>}
    {node.type === 'issue.find' && <>
      {dbPick}
      <Text label="상태 id (쉼표로 나눔)" value={(node.query?.status ?? []).join(', ')} onChange={text => set({ query: { ...(node.query ?? { status: [], text: '', key: '' }), status: text.split(',').map(item => item.trim()).filter(Boolean) } })} />
      <Text label="찾을 글" value={node.query?.text} onChange={text => set({ query: { ...(node.query ?? { status: [], text: '', key: '' }), text } })} />
      <Text label="바깥 키" value={node.query?.key} onChange={key => set({ query: { ...(node.query ?? { status: [], text: '', key: '' }), key } })} />
      <Check label="내 차례만" checked={node.query?.mine === true} onChange={mine => set({ query: { ...(node.query ?? { status: [], text: '', key: '' }), mine: mine || undefined } })} />
      <Check label="끝나지 않은 것만" checked={node.query?.open === true} onChange={open => set({ query: { ...(node.query ?? { status: [], text: '', key: '' }), open: open || undefined } })} />
      <NumberField label="개수" value={node.limit ?? 50} min={1} max={200} onChange={limit => set({ limit })} />
    </>}
    {node.type === 'issue.save' && <>
      {dbPick}
      <Field label="어느 이슈"><Dropdown label="어느 이슈" value={node.match ?? 'key'} options={[{ value: 'key', label: '바깥 키가 같은 이슈 (없으면 만듦)' }, { value: 'issue', label: '이 실행의 이슈' }, { value: 'new', label: '늘 새로 만듦' }]} onChange={match => set({ match: match as WfNode['match'] })} /></Field>
      {(node.match ?? 'key') === 'key' && <Text label="바깥 키" value={node.key} placeholder="${loop.item|json:key}" onChange={key => set({ key })} />}
      {(['title', 'status', 'priority', 'due', 'next'] as const).map(key => <Text key={key} label={{ title: '제목', status: '상태 id', priority: `중요도 (${PRIORITY.map(item => item.id).join(', ')})`, due: '기한', next: '다음 행동' }[key]} value={String(node.set?.[key] ?? '')} onChange={value => set({ set: { ...(node.set ?? {}), [key]: value } })} />)}
      <Area label="본문" value={String(node.set?.body ?? '')} onChange={value => set({ set: { ...(node.set ?? {}), body: value } })} />
      <Area label="출처 (JSON 배열)" code rows={2} value={String(node.set?.sources ?? '')} placeholder='[{"type":"mail","label":"원문","url":"..."}]' onChange={value => set({ set: { ...(node.set ?? {}), sources: value } })} />
    </>}
    {node.type === 'issue.remove' && <>{dbPick}{issuePick}</>}
    {node.type === 'issue.note' && <>{dbPick}{issuePick}<Area label="기록" value={node.text} rows={2} onChange={text => set({ text })} /></>}
    {node.type === 'issue.ask' && <>{dbPick}{issuePick}
      <Area label="질문" value={node.text} rows={3} onChange={text => set({ text })} />
      <Text label="선택지 (쉼표로 나눔)" value={(node.options ?? []).map(item => item.label ?? item).join(', ')} onChange={text => set({ options: text.split(',').map(item => item.trim()).filter(Boolean) as unknown as WfNode['options'] })} />
      <Check label="직접 입력도 받기" checked={node.input !== false} onChange={input => set({ input })} />
    </>}
    {node.type === 'issue.draft' && <>{dbPick}{issuePick}
      <Field label="초안 종류"><Dropdown label="초안 종류" value={node.channel ?? 'mail'} options={(Object.keys(CHANNEL_LABEL) as DraftChannel[]).map(channel => ({ value: channel, label: CHANNEL_LABEL[channel] }))} onChange={channel => set({ channel: channel as DraftChannel })} /></Field>
      <Text label="제목" value={node.title} onChange={title => set({ title })} />
      {(node.channel ?? 'mail') === 'mail' && <><Text label="받는 사람" value={node.to} onChange={to => set({ to })} /><Text label="메일 제목" value={node.subject} onChange={subject => set({ subject })} /></>}
      <Area label="초안" value={node.body} rows={6} placeholder="${nodes.draft.answer}" onChange={body => set({ body })} />
      {node.channel !== 'mail' && node.channel !== 'other' && <Area label="대상 (JSON)" code rows={2} value={node.target} placeholder={node.channel === 'teams' ? '{"chat_id":"..."}' : node.channel === 'jira-comment' ? '{"issue_key":"OPS-1"}' : '{"project_key":"OPS","issue_type":"Task","summary":"..."}'} onChange={target => set({ target })} />}
    </>}
    {WORKING.includes(node.type) && <div className="wf-pair"><NumberField label="실패 시 재시도" value={node.retry?.count} max={20} onChange={count => set({ retry: { delaySec: node.retry?.delaySec ?? 5, count } })} /><NumberField label="재시도 간격(초)" value={node.retry?.delaySec} max={86400} onChange={delaySec => set({ retry: { count: node.retry?.count ?? 0, delaySec } })} /></div>}
    <Area label="메모" value={node.memo} rows={2} onChange={memo => set({ memo })} />
  </div>;
}
function ArgsField({ value, onChange }: { value: Record<string, unknown>; onChange(value: Record<string, unknown>): void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2)), [bad, setBad] = useState(false);
  return <Field label="인자 (JSON)" hint={bad ? 'JSON 객체가 아닙니다.' : undefined}><textarea aria-label="인자" className="sched-code" rows={4} spellCheck={false} value={text} aria-invalid={bad || undefined}
    onChange={event => { setText(event.target.value); try { const parsed = JSON.parse(event.target.value || '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) { setBad(false); onChange(parsed); } else setBad(true); } catch { setBad(true); } }} /></Field>;
}
function OptionList({ value, onChange }: { value: { id: string; label: string }[]; onChange(value: { id: string; label: string }[]): void }) {
  return <div className="wf-form-list"><span className="wf-sub">선택지</span>
    {value.map(option => <div key={option.id} className="wf-assign"><input type="text" aria-label="선택지" maxLength={40} value={option.label} onChange={event => onChange(value.map(item => item.id === option.id ? { ...item, label: event.target.value } : item))} /><IconButton icon="x" label="빼기" onClick={() => onChange(value.filter(item => item.id !== option.id))} /></div>)}
    <button type="button" className="set-btn" disabled={value.length >= 6} onClick={() => { const used = new Set(value.map(item => item.id)); let n = 1; while (used.has(`o${n}`)) n++; onChange([...value, { id: `o${n}`, label: '' }]); }}><Icon name="plus" size={13} />선택지</button>
  </div>;
}

// ---- the editor ----
const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const shortId = () => Array.from({ length: 6 }, () => ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)]).join('');
export function blankWorkflow(scope: Scope): Workflow {
  return {
    id: '', name: '', scope, description: '', settings: { concurrent: false, cooldownSec: 0, timeoutSec: 0, notifyFailure: true }, triggers: { issue: [] }, vars: [],
    nodes: [{ id: 'start', type: 'start', x: 0, y: 80, label: '' }, { id: 'done', type: 'finish', x: 420, y: 80, label: '', status: 'success', message: '' }],
    edges: [{ id: 'e-start', from: 'start', handle: 'out', to: 'done' }], createdBy: 'user', createdAt: 0, updatedAt: 0, order: 0
  };
}
function blankNode(type: WfType, at: { x: number; y: number }, taken: string[], tags: string[]): WfNode {
  const node: WfNode = { id: `${type.replace('.', '-')}-${shortId()}`, type, x: Math.round(at.x), y: Math.round(at.y), label: '' };
  const base = type.replace('issue.', ''); let n = 1; while (taken.includes(`${base}${n}`)) n++;
  if (NAMED.includes(type)) node.name = `${base}${n}`;
  if (WORKING.includes(type)) node.retry = { count: 0, delaySec: 5 };
  if (type === 'ai') Object.assign(node, tags.length ? { target: 'session' as const, tag: tags[0] } : { target: 'new' as const, agent: 'claude' as const, mode: 'auto' }, { prompt: '', timeoutMin: 30, waitMin: 30 });
  if (type === 'session') Object.assign(node, { tag: `ai${tags.length + 1}`, agent: 'claude', mode: 'auto', keep: false });
  if (type === 'shell') Object.assign(node, { shell: '', script: '', env: {}, timeoutSec: 600 });
  if (type === 'ade') Object.assign(node, { server: 'ade_control', tool: '', args: {} });
  if (type === 'loop') Object.assign(node, { mode: 'each', list: '', max: 100 });
  if (type === 'wait') Object.assign(node, { mode: 'delay', delaySec: 60 });
  if (type === 'branch') node.branches = [{ id: 'b1', label: '갈래 1', condition: { mode: 'and', items: [] } }];
  if (type === 'ask') Object.assign(node, { text: '', options: [{ id: 'o1', label: '예' }, { id: 'o2', label: '아니오' }], input: false, timeoutSec: 0, phone: true });
  if (type === 'join') node.mode = 'all';
  if (type === 'notify') Object.assign(node, { title: '', text: '', phone: false });
  if (type === 'set') node.assign = [{ var: '', op: 'set', value: '' }];
  if (type === 'finish') Object.assign(node, { status: 'success', message: '' });
  if (type === 'issue.find') Object.assign(node, { query: { status: [], text: '', key: '' }, sort: { field: 'updatedAt', dir: 'desc' }, limit: 50 });
  if (type === 'issue.save') Object.assign(node, { match: 'key', key: '', set: { title: '' } });
  if (type === 'issue.remove' || type === 'issue.note') node.issue = '${issue.id}';
  if (type === 'issue.ask') Object.assign(node, { issue: '${issue.id}', text: '', options: [], input: true });
  if (type === 'issue.draft') Object.assign(node, { issue: '${issue.id}', channel: 'mail', title: '', body: '' });
  return node;
}

type EditorProps = { workflow: Workflow; onSaved(workflow: Workflow): void; onClose(): void };
export function WorkflowEditor(props: EditorProps) {
  return <Modal className="wf-modal" labelledBy="wf-title" onClose={props.onClose}><ReactFlowProvider><Editor {...props} /></ReactFlowProvider></Modal>;
}
function Editor({ workflow, onSaved, onClose }: EditorProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNodeT>(workflow.nodes.map(node => nodeOf(node)));
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(workflow.edges.map(edgeOf));
  const [name, setName] = useState(workflow.name), [description, setDescription] = useState(workflow.description), [vars, setVars] = useState(workflow.vars);
  const [note, setNote] = useState(''), [error, setError] = useState(''), [saving, setSaving] = useState(false), flow = useReactFlow(), [box, sized] = useSized(), [routes, setRoutes] = useState(new Map<string, Route>()), [fitTick, setFitTick] = useState(0);
  const palette = useEdgeResize({
    storageKey: 'ade.sched.wfPalette', min: 112, max: 280, fallback: 130, sign: 1, reserve: () => (inspector.width ?? 330) + 200,
    rowOf: el => el.closest<HTMLElement>('.wf-body'),
    measure: el => el.parentElement?.querySelector<HTMLElement>('.wf-palette')?.getBoundingClientRect().width ?? 130,
  });
  const inspector = useEdgeResize({
    storageKey: 'ade.sched.wfInspector', min: 240, max: 640, fallback: 330, sign: -1, reserve: () => (palette.width ?? 130) + 200,
    rowOf: el => el.closest<HTMLElement>('.wf-body'),
    measure: el => el.parentElement?.querySelector<HTMLElement>('.wf-inspector')?.getBoundingClientRect().width ?? 330,
  });
  const lookup = useLookups(false), global = workflow.scope.type === 'global', root = workflow.scope.type === 'project' ? workflow.scope.root : '';
  const selectedNode = nodes.find(item => item.selected), selectedEdge = !selectedNode ? edges.find(item => item.selected) : undefined;
  const all = nodes.map(item => item.data.node);
  const names: Names = { nodes: all.filter(node => node.name).map(node => node.name!), procs: all.filter(node => node.type === 'shell' && node.keep && node.name).map(node => node.name!) };
  const tags = all.filter(node => node.type === 'session' && node.tag).map(node => node.tag!);
  // A node that loses an exit (a branch removed, a wait no longer on a condition) loses the edges that left by it.
  const putNode = (next: WfNode) => {
    setNodes(list => list.map(item => item.id === next.id ? { ...item, data: { ...item.data, node: next } } : item));
    const exits = handlesOf(next);
    setEdges(list => list.filter(edge => edge.source !== next.id || exits.includes(edge.sourceHandle ?? 'out')));
  };
  useEffect(() => { if (!note) return; const timer = setTimeout(() => setNote(''), note.length > 60 ? 10000 : 4000); return () => clearTimeout(timer); }, [note]);

  // A new edge: none into an event, and one that goes back (its target already reaches its source) gets a limit at once unless it ends at a loop.
  const connect = useCallback((connection: Connection) => {
    const target = nodes.find(item => item.id === connection.target)?.data.node;
    if (!target || ENTRIES.includes(target.type) || connection.source === connection.target) return;
    const reaches = (from: string, to: string, seen = new Set<string>()): boolean => from === to || (!seen.has(from) && (seen.add(from), edges.some(edge => edge.source === from && !(edge.data as { max?: number })?.max && reaches(edge.target, to, seen))));
    const back = target.type !== 'loop' && reaches(connection.target, connection.source);
    if (back) setNote('되돌아가는 연결이라 최대 3회로 정했습니다. 연결을 눌러 바꿀 수 있습니다.');
    setEdges(list => addEdge(edgeOf({ id: `e-${shortId()}`, from: connection.source, handle: connection.sourceHandle ?? 'out', to: connection.target, ...(back && { max: 3 }) }), list));
  }, [nodes, edges, setEdges]);
  const add = (type: WfType) => {
    if (type === 'failure' && all.some(node => node.type === 'failure')) { setNote('실패 노드는 하나만 둘 수 있습니다.'); return; }
    const area = box.current?.getBoundingClientRect();
    const at = area ? flow.screenToFlowPosition({ x: area.left + area.width / 2 - 80, y: area.top + area.height / 2 - 30 }) : { x: 0, y: 0 };
    // a spot where the new node (up to 240 wide) leaves a gap of its own to every node already there, whatever size that one is
    const mine = guessBox({ id: '', type, x: 0, y: 0, label: '' });
    const free = (x: number, y: number) => !crowded([...nodes.map(item => ({ id: item.id, x: item.position.x, y: item.position.y, w: item.measured?.width ?? 240, h: item.measured?.height ?? 80 })), { id: 'new', x, y, w: 240, h: mine.h }], 40).includes('new');
    const spots = Array.from({ length: 60 }, (_, index) => ({ x: at.x + (index % 8 % 2 ? -1 : 1) * Math.ceil(index % 8 / 2) * 290, y: at.y + Math.floor(index / 8) * 150 }));
    const spot = spots.find(item => free(item.x, item.y)) ?? { x: at.x + nodes.length % 5 * 24, y: at.y + nodes.length % 5 * 24 };
    const node = blankNode(type, spot, names.nodes, tags);
    setNodes(list => [...list.map(item => ({ ...item, selected: false })), { ...nodeOf(node), selected: true }]);
  };
  // 정리: the nodes in rows by how far they are from the start, top to bottom, wires with room between them (workflow-layout.ts); measured boxes when there are any.
  const tidyUp = useCallback((open: boolean) => {
    const list = flow.getNodes() as FlowNodeT[];
    const boxes: LNode[] = list.map(item => ({ id: item.id, x: item.position.x, y: item.position.y, w: item.measured?.width ?? 220, h: item.measured?.height ?? 64, outs: handlesOf(item.data.node) }));
    const links = flow.getEdges().map(item => ({ from: item.source, to: item.target, handle: item.sourceHandle ?? 'out' }));
    if (open && !crowded(boxes).length && flowsDown(boxes, links)) return;
    const canvas = box.current, places = arrangeDown(boxes, flow.getEdges().map(item => ({ from: item.source, to: item.target, handle: item.sourceHandle ?? 'out' })), canvas?.clientWidth && canvas.clientHeight ? { width: canvas.clientWidth, height: canvas.clientHeight } : undefined);
    setNodes(current => current.map(item => places.has(item.id) ? { ...item, position: places.get(item.id)! } : item));
    if (open) setNote('노드를 위에서 아래로 흐르게 정리했습니다. 저장하기 전에는 그대로 두어도 됩니다.');
    setFitTick(tick => tick + 1);
  }, [flow, setNodes, box]);
  // the view follows once the moved nodes are in the flow's own state (an effect of this component runs after the flow's)
  useEffect(() => { if (fitTick) void flow.fitView({ padding: '10%', maxZoom: 1, duration: 250 }); }, [fitTick, flow]);
  // Nodes saved on top of one another (by hand or by an AI) are put in order once, when the editor first knows their sizes.
  const measured = useNodesInitialized(), opened = useRef(false);
  useEffect(() => { if (measured && !opened.current) { opened.current = true; tidyUp(true); } }, [measured, tidyUp]);
  const setEdgeMax = (id: string, max: number | undefined) => setEdges(list => list.map(item => item.id === id ? { ...item, data: { ...item.data, max }, label: max ? `최대 ${max}회` : undefined } : item));
  // What saves but likely is not meant is said once; a second 저장 saves anyway.
  const [warned, setWarned] = useState('');
  const save = () => {
    if (!name.trim()) { setError('이름을 입력하세요.'); return; }
    const graph = graphOf(nodes, edges), problems = workflowWarnings(graph), key = problems.join('\n');
    if (problems.length && warned !== key) { setWarned(key); setNote(`${problems.join(' ')} 그래도 저장하려면 한 번 더 누르세요.`); return; }
    setSaving(true); setError('');
    const { id, ...rest } = workflow;
    void schedCall<{ workflow: Workflow }>('sched/workflow/upsert', { workflow: { ...rest, ...(id && { id }), name: name.trim(), description, vars: vars.filter(item => item.name.trim()), ...graph } })
      .then(answer => onSaved(answer.workflow), cause => setError(errorText(cause))).finally(() => setSaving(false));
  };

  return <Lookup.Provider value={lookup}><Routes.Provider value={routes}>
    <header className="wf-head"><h2 id="wf-title">{workflow.id ? '워크플로 편집' : '새 워크플로'}</h2><small>{name}</small><span className="spacer" />{note && <span className="wf-note" role="status">{note}</span>}
      <button type="button" onClick={onClose}>취소</button><button type="button" className="primary" disabled={saving} onClick={save}>저장</button></header>
    {error && <p className="sched-field-error wf-error" role="alert"><Icon name="alert" size={13} />{error}</p>}
    <div className="wf-body" style={{ ...panelWidthStyle('--wf-palette-w', palette.width), ...panelWidthStyle('--wf-inspector-w', inspector.width) }}>
      <PanelResizer label="노드 목록 너비 조절 (더블클릭: 기본값)" edge="end" resize={palette} min={112} max={280} />
      <aside className="wf-palette" aria-label="노드 더하기">{GROUPS.map(group => <div key={group} className="wf-palette-group"><small>{group}</small>
        {(Object.keys(META) as WfType[]).filter(type => META[type].group === group && type !== 'start').map(type => <button key={type} type="button" title={META[type].hint} onClick={() => add(type)}><Icon name={META[type].icon} size={14} />{META[type].label}</button>)}
      </div>)}</aside>
      <div className="wf-canvas" ref={box}>
        {sized && <ReactFlow nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={connect} fitView fitViewOptions={{ padding: '10%', maxZoom: 1 }}
          deleteKeyCode={['Delete', 'Backspace']} proOptions={{ hideAttribution: true }} minZoom={0.2} snapToGrid snapGrid={[8, 8]} defaultEdgeOptions={{ markerEnd: { type: MarkerType.ArrowClosed } }}>
          <Background gap={16} size={1} /><WireRouter onRoutes={setRoutes} /><Controls showInteractive={false} /><MiniMap pannable zoomable />
          <Panel position="top-left"><button type="button" className="set-btn wf-tidy" title="노드를 위에서 아래로 줄 세우고 연결선이 겹치지 않게 합니다" onClick={() => tidyUp(false)}><Icon name="graph" size={13} />정리</button></Panel>
        </ReactFlow>}
      </div>
      <PanelResizer label="속성 패널 너비 조절 (더블클릭: 기본값)" edge="start" resize={inspector} min={240} max={640} />
      <aside className="wf-inspector" aria-label="고른 것">
        {selectedNode ? <>
          <h3><Icon name={META[selectedNode.data.node.type].icon} size={14} />{META[selectedNode.data.node.type].label}{selectedNode.data.node.type !== 'start' && <><span className="spacer" /><IconButton icon="trash" label="노드 지우기" onClick={() => { setNodes(list => list.filter(item => item.id !== selectedNode.id)); setEdges(list => list.filter(item => item.source !== selectedNode.id && item.target !== selectedNode.id)); }} /></>}</h3>
          <NodeForm key={selectedNode.id} node={selectedNode.data.node} onChange={putNode} names={{ ...names, nodes: names.nodes.filter(item => item !== selectedNode.data.node.name) }} tags={tags} global={global} root={root} />
        </> : selectedEdge ? <>
          <h3><Icon name="arrowRight" size={14} />연결<span className="spacer" /><IconButton icon="trash" label="연결 지우기" onClick={() => setEdges(list => list.filter(item => item.id !== selectedEdge.id))} /></h3>
          <div className="wf-form">
            <Field label="최대 반복 횟수" hint="반복 노드를 거치지 않고 되돌아가는 연결에는 꼭 정해야 합니다."><input type="number" aria-label="최대 반복 횟수" min={0} max={1000} value={(selectedEdge.data as { max?: number })?.max ?? ''} placeholder="없음" onChange={event => setEdgeMax(selectedEdge.id, Number(event.target.value) || undefined)} /></Field>
          </div>
        </> : <>
          <h3><Icon name="settings" size={14} />워크플로</h3>
          <div className="wf-form">
            <Text label="이름" value={name} max={60} placeholder="예: 업무 조사" onChange={setName} />
            <Text label="설명" value={description} onChange={setDescription} />
            <span className="wf-sub">변수</span>
            {vars.map((item, index) => <div key={index} className="wf-assign">
              <input type="text" aria-label="변수 이름" placeholder="이름" value={item.name} onChange={event => setVars(list => list.map((entry, at) => at === index ? { ...entry, name: event.target.value } : entry))} />
              <input type="text" aria-label="처음 값" placeholder="처음 값" value={item.value} onChange={event => setVars(list => list.map((entry, at) => at === index ? { ...entry, value: event.target.value } : entry))} />
              <IconButton icon="x" label="빼기" onClick={() => setVars(list => list.filter((_, at) => at !== index))} />
            </div>)}
            <button type="button" className="set-btn" onClick={() => setVars(list => [...list, { name: '', value: '' }])}><Icon name="plus" size={13} />변수</button>
            <small className="wf-hint">왼쪽에서 노드를 더하고, 노드 아래쪽 점을 끌어 다음 노드의 위쪽 점에 잇습니다. 노드나 연결을 누르면 여기서 고칩니다. Delete 키로 지웁니다.</small>
          </div>
        </>}
      </aside>
    </div>
  </Routes.Provider></Lookup.Provider>;
}

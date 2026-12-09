// A workflow's graph (docs/SCHEDULER.md "워크플로", server workflow.js): the editor (node palette, canvas, the picked node's form) and the
// read-only view that a Command's page and a run's log show, with each node's state of that run drawn on it.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  addEdge, Background, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useEdgesState, useNodesState, useReactFlow,
  type Connection, type Edge as FlowEdge, type Node as FlowNode, type NodeProps
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Icon, IconButton, type IconName } from '../Icon';
import { Dropdown, Modal } from '../views';
import { KIND_ICON, STATUS_LABEL, type AssignOp, type Command, type CondItem, type Condition, type NodeRun, type RunStatus, type WfEdge, type WfNode, type WfType, type Workflow } from './store';

// ---- what each node is ----
const TYPES: { type: WfType; label: string; icon: IconName; hint: string }[] = [
  { type: 'command', label: 'Command', icon: 'play', hint: '다른 Command를 실행하고 끝나기를 기다립니다' },
  { type: 'wait', label: '대기', icon: 'clock', hint: '시간, 시각, 조건을 기다립니다' },
  { type: 'branch', label: '분기', icon: 'branch', hint: '조건에 맞는 갈래로 갑니다' },
  { type: 'parallel', label: '병렬', icon: 'splitV', hint: '나가는 연결을 모두 동시에 실행합니다' },
  { type: 'join', label: '합류', icon: 'merge', hint: '여러 갈래를 기다렸다가 이어 갑니다' },
  { type: 'notify', label: '알림', icon: 'bell', hint: 'OS 알림(과 폰 알림)을 보냅니다' },
  { type: 'set', label: '값 설정', icon: 'tag', hint: '변수에 값을 넣거나 더합니다' },
  { type: 'confirm', label: '확인', icon: 'shield', hint: '사람이 승인하거나 건너뛸 때까지 기다립니다' },
  { type: 'check', label: '도구 점검', icon: 'tool', hint: 'AI를 돌리기 전에 MCP 서버의 도구가 있는지 확인합니다' },
  { type: 'end', label: '완료', icon: 'check', hint: '성공이나 실패로 끝냅니다' },
  { type: 'failure', label: '실패 처리', icon: 'alert', hint: '어느 단계든 실패하면 여기서 이어 갑니다' },
  { type: 'finally', label: '마무리', icon: 'archive', hint: '성공, 실패, 중지 뒤에 마지막으로 실행합니다' }
];
const META: Record<WfType, { label: string; icon: IconName }> = { start: { label: '시작', icon: 'play' }, ...Object.fromEntries(TYPES.map(item => [item.type, item])) } as Record<WfType, { label: string; icon: IconName }>;
const ENTRIES: WfType[] = ['start', 'failure', 'finally'];
export function handlesOf(node: WfNode): string[] {
  if (node.type === 'end') return [];
  if (node.type === 'command' || node.type === 'check' || (node.type === 'wait' && node.mode === 'condition')) return ['ok', 'fail'];
  if (node.type === 'confirm') return ['approve', 'skip'];
  if (node.type === 'wait') return ['ok'];
  if (node.type === 'branch') return [...(node.branches ?? []).map(item => item.id), 'else'];
  return ['out'];
}
const handleLabel = (node: WfNode, handle: string) => handle === 'approve' ? '승인' : handle === 'skip' ? '건너뜀' : node.type === 'check' && handle === 'ok' ? '있음' : node.type === 'check' && handle === 'fail' ? '없음' : handle === 'ok' ? (node.type === 'wait' ? '다음' : '성공') : handle === 'fail' ? (node.type === 'wait' ? '제한 시간' : '실패') : handle === 'else' ? '그 외' : handle === 'out' ? '' : node.branches?.find(item => item.id === handle)?.label ?? handle;
const SUBJECTS: { value: string; label: string }[] = [
  { value: 'step.status', label: '단계 결과' }, { value: 'step.exit', label: '종료 코드' }, { value: 'step.output', label: '출력' }, { value: 'step.answer', label: 'AI 마지막 답' },
  { value: 'step.json', label: '출력 JSON 값' }, { value: 'var', label: '변수' }, { value: 'service.on', label: '지속 실행 켜짐' }, { value: 'port.open', label: '포트 열림' },
  { value: 'file.exists', label: '파일 있음' }, { value: 'time', label: '현재 시각' }, { value: 'weekday', label: '요일' }
];
const OPS = [{ value: 'eq', label: '같음' }, { value: 'ne', label: '다름' }, { value: 'contains', label: '포함' }, { value: 'regex', label: '정규식' }, { value: 'gt', label: '보다 큼' }, { value: 'gte', label: '이상' }, { value: 'lt', label: '보다 작음' }, { value: 'lte', label: '이하' }, { value: 'in', label: '다음 중 하나' }];
const YES_NO = ['service.on', 'port.open', 'file.exists'];
const STEP_STATUSES: RunStatus[] = ['done', 'failed', 'timeout', 'stopped', 'skipped'];

const OP_MARK: Record<AssignOp, string> = { set: '=', add: '+=', append: '목록에 넣기', remove: '목록에서 빼기' };
function summary(node: WfNode, commands: Map<string, Command>) {
  switch (node.type) {
    case 'command': { const target = commands.get(node.commandId ?? ''); return target ? `${target.name}${target.kind === 'service' ? (node.action === 'off' ? ' 끄기' : ' 켜기') : ''}${node.retry?.count ? `, 재시도 ${node.retry.count}회` : ''}` : 'Command를 고르세요'; }
    case 'wait': return node.mode === 'until' ? `${node.at ?? '--:--'}까지` : node.mode === 'condition' ? `조건이 맞을 때까지, ${node.intervalSec ?? 10}초마다` : `${node.delaySec ?? 60}초`;
    case 'join': return node.mode === 'any' ? '하나가 오면' : '모두 오면';
    case 'notify': return node.text ?? '';
    case 'set': return (node.assign ?? []).map(item => `${item.var} ${OP_MARK[item.op] ?? '='} ${item.value}`).join(', ');
    case 'end': return node.status === 'failure' ? '실패로 끝냄' : '성공으로 끝냄';
    case 'confirm': return node.text ?? '';
    case 'check': return `${node.server ?? ''}: ${(node.tools ?? []).join(', ') || '서버만 확인'}`;
    default: return '';
  }
}

// ---- the canvas ----
type Data = { node: WfNode; run?: NodeRun };
type FlowNodeT = FlowNode<Data, 'wf'>;
const Lookup = createContext<{ commands: Map<string, Command>; readOnly: boolean }>({ commands: new Map(), readOnly: true });
const RUN_TONE: Record<string, string> = { waiting: 'warn', running: 'work', done: 'done', failed: 'fail', stopped: 'rest', timeout: 'fail' };

function NodeView({ data, selected }: NodeProps<FlowNodeT>) {
  const { commands, readOnly } = useContext(Lookup), { node, run } = data, meta = META[node.type];
  const target = node.type === 'command' ? commands.get(node.commandId ?? '') : undefined;
  const handles = handlesOf(node), text = summary(node, commands), waiting = Boolean(run?.waiting);
  return <div className="wf-node" data-type={node.type} data-tone={waiting ? 'warn' : run?.status ? RUN_TONE[run.status] : undefined} data-selected={selected || undefined}>
    {!ENTRIES.includes(node.type) && <Handle type="target" position={Position.Left} isConnectable={!readOnly} />}
    <div className="wf-node-head"><Icon name={target ? (target.icon || KIND_ICON[target.kind]) as IconName : meta.icon} size={13} /><b>{node.label || (node.type === 'command' ? node.name : meta.label)}</b></div>
    {text && <small className="wf-node-text">{text}</small>}
    {run?.status && <small className="wf-node-run">{waiting ? '답을 기다리는 중' : STATUS_LABEL[run.status as RunStatus] ?? run.status}{(run.count ?? 0) > 1 ? `, ${run.count}회` : ''}{(run.attempts ?? 0) > 1 ? `, 시도 ${run.attempts}` : ''}</small>}
    {handles.length === 1 && handles[0] === 'out' ? <Handle type="source" id="out" position={Position.Right} isConnectable={!readOnly} />
      : handles.length > 0 && <div className="wf-outs">{handles.map(handle => <div key={handle} className="wf-out" data-handle={handle}><span>{handleLabel(node, handle)}</span><Handle type="source" id={handle} position={Position.Right} isConnectable={!readOnly} /></div>)}</div>}
  </div>;
}
const NODE_TYPES = { wf: NodeView };

const edgeOf = (edge: WfEdge): FlowEdge => ({ id: edge.id, source: edge.from, sourceHandle: edge.handle, target: edge.to, data: { max: edge.max }, label: edge.max ? `최대 ${edge.max}회` : undefined, className: `wf-edge wf-edge-${edge.handle === 'fail' ? 'fail' : 'ok'}`, markerEnd: { type: MarkerType.ArrowClosed } });
const nodeOf = (node: WfNode, run?: NodeRun): FlowNodeT => ({ id: node.id, type: 'wf', position: { x: node.x, y: node.y }, data: { node, ...(run && { run }) }, deletable: node.type !== 'start' });
function toWorkflow(nodes: FlowNodeT[], edges: FlowEdge[], rest: Pick<Workflow, 'vars' | 'timeoutSec'>): Workflow {
  return {
    ...rest,
    nodes: nodes.map(item => ({ ...item.data.node, x: Math.round(item.position.x), y: Math.round(item.position.y) })),
    edges: edges.map(item => ({ id: item.id, from: item.source, handle: item.sourceHandle ?? 'out', to: item.target, ...((item.data as { max?: number } | undefined)?.max && { max: (item.data as { max: number }).max }) }))
  };
}

// A canvas fits its graph once, when it first measures its box. In a dialog that is still opening that box is 0 wide (or not yet its own
// size) and the graph stays tiny in a corner or runs off the edges, so a canvas waits until its box has a size. A box that already has a size
// when the effect runs is measured immediately: a resize observer can miss that first size, and the graph then stays blank.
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

// The graph as it is, with a run's node states on it. `fill` takes the height its tab leaves, with zoom controls, so a wide flow is not a short strip.
export function WorkflowGraph({ workflow, run, commands, height = 300, fill = false }: { workflow: Workflow; run?: Record<string, NodeRun>; commands: Command[]; height?: number; fill?: boolean }) {
  const lookup = useMemo(() => ({ commands: new Map(commands.map(item => [item.id, item])), readOnly: true }), [commands]);
  const nodes = useMemo(() => workflow.nodes.map(node => nodeOf(node, run?.[node.id])), [workflow, run]), edges = useMemo(() => workflow.edges.map(edgeOf), [workflow]);
  const [box, sized] = useSized();
  return <Lookup.Provider value={lookup}><div className={`wf-graph${fill ? ' fill' : ''}`} style={fill ? undefined : { height }} ref={box}>
    {sized && <ReactFlow nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} fitView fitViewOptions={{ padding: '8%', maxZoom: 1 }} nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} proOptions={{ hideAttribution: true }} minZoom={0.2}>
      <Background gap={16} size={1} />
      {fill && <Controls showInteractive={false} />}
    </ReactFlow>}
  </div></Lookup.Provider>;
}

// What the server accepts but is likely a slip: nodes no entry reaches (they never run), and conditions with nothing to check.
const emptyCondition = (condition?: Condition): boolean => !condition || !condition.items.length || condition.items.every(item => 'items' in item && emptyCondition(item));
export function workflowWarnings(flow: Workflow): string[] {
  const reached = new Set<string>(), queue = flow.nodes.filter(node => ENTRIES.includes(node.type)).map(node => node.id);
  while (queue.length) { const id = queue.pop()!; if (reached.has(id)) continue; reached.add(id); for (const edge of flow.edges) if (edge.from === id) queue.push(edge.to); }
  const name = (node: WfNode) => `"${node.label || (node.type === 'command' ? node.name : META[node.type].label)}"`;
  const out: string[] = [];
  const lone = flow.nodes.filter(node => !reached.has(node.id));
  if (lone.length) out.push(`${lone.map(name).join(', ')} 노드는 시작에서 이어지지 않아 실행되지 않습니다.`);
  const empty = flow.nodes.filter(node => (node.type === 'wait' && node.mode === 'condition' && emptyCondition(node.condition)) || (node.type === 'branch' && node.branches?.some(branch => emptyCondition(branch.condition))));
  if (empty.length) out.push(`${empty.map(name).join(', ')} 노드의 조건이 비어 있습니다.`);
  return out;
}

// ---- conditions, as a form ----
function ConditionEditor({ value, onChange, steps, commands, callable, depth = 0 }: { value: Condition; onChange(value: Condition): void; steps: string[]; commands: Command[]; callable?: ReadonlySet<string>; depth?: number }) {
  const put = (index: number, item: CondItem | Condition) => onChange({ ...value, items: value.items.map((entry, at) => at === index ? item : entry) });
  const drop = (index: number) => onChange({ ...value, items: value.items.filter((_, at) => at !== index) });
  return <div className="wf-cond" data-depth={depth}>
    <div className="wf-cond-mode">
      <div className="sched-presets" role="group" aria-label="조건 묶음 방식">{(['and', 'or'] as const).map(mode => <button key={mode} type="button" aria-pressed={value.mode === mode} onClick={() => onChange({ ...value, mode })}>{mode === 'and' ? '모두 맞으면' : '하나라도 맞으면'}</button>)}</div>
    </div>
    {value.items.map((item, index) => 'items' in item
      ? <div key={index} className="wf-cond-group"><ConditionEditor value={item} onChange={next => put(index, next)} steps={steps} commands={commands} callable={callable} depth={depth + 1} /><IconButton icon="trash" label="묶음 빼기" onClick={() => drop(index)} /></div>
      : <CondRow key={index} item={item} onChange={next => put(index, next)} onRemove={() => drop(index)} steps={steps} commands={commands} callable={callable} />)}
    <div className="wf-cond-add">
      <button type="button" className="set-btn" onClick={() => onChange({ ...value, items: [...value.items, { subject: steps.length ? 'step.status' : 'var', op: 'eq', ...(steps.length ? { step: steps[steps.length - 1], value: 'done' } : { var: '', value: '' }) }] })}><Icon name="plus" size={13} />조건</button>
      {depth < 2 && <button type="button" className="set-btn" onClick={() => onChange({ ...value, items: [...value.items, { mode: value.mode === 'and' ? 'or' : 'and', items: [] }] })}><Icon name="plus" size={13} />묶음</button>}
    </div>
  </div>;
}
function CondRow({ item, onChange, onRemove, steps, commands, callable }: { item: CondItem; onChange(item: CondItem): void; onRemove(): void; steps: string[]; commands: Command[]; callable?: ReadonlySet<string> }) {
  const set = (change: Partial<CondItem>) => onChange({ ...item, ...change });
  const yesNo = YES_NO.includes(item.subject);
  const subject = (next: string) => {
    const base: CondItem = { subject: next, op: YES_NO.includes(next) ? 'true' : 'eq' };
    if (next.startsWith('step.')) base.step = item.step ?? steps[steps.length - 1] ?? '';
    if (next === 'step.status') base.value = 'done';
    if (next === 'port.open') { base.port = 22; base.host = '127.0.0.1'; }
    if (next === 'time') base.value = '09:00';
    onChange(base);
  };
  return <div className="wf-cond-row">
    <Dropdown label="조건 대상" value={item.subject} options={SUBJECTS} onChange={subject} />
    {item.subject.startsWith('step.') && <Dropdown label="단계" value={item.step ?? ''} options={steps.length ? steps.map(name => ({ value: name, label: name })) : [{ value: '', label: '단계 없음' }]} onChange={step => set({ step })} />}
    {item.subject === 'step.json' && <input type="text" aria-label="JSON 경로" placeholder="data.items[0].id" value={item.path ?? ''} onChange={event => set({ path: event.target.value })} />}
    {item.subject === 'var' && <input type="text" aria-label="변수 이름" placeholder="변수 또는 state.이름" value={item.var ?? ''} onChange={event => set({ var: event.target.value })} />}
    {item.subject === 'service.on' && <Dropdown label="지속 실행" value={item.commandId ?? ''} options={[{ value: '', label: '고르세요' }, ...commands.filter(command => command.kind === 'service' && (!callable || callable.has(command.id) || command.id === item.commandId)).map(command => ({ value: command.id, label: command.name }))]} onChange={commandId => set({ commandId })} />}
    {item.subject === 'port.open' && <><input type="text" aria-label="호스트" className="wf-short" value={item.host ?? '127.0.0.1'} onChange={event => set({ host: event.target.value })} /><input type="number" aria-label="포트" className="wf-short" min={1} max={65535} value={item.port ?? ''} onChange={event => set({ port: Number(event.target.value) })} /></>}
    {item.subject === 'file.exists' && <input type="text" aria-label="파일 경로" placeholder="/절대/경로" value={item.file ?? ''} onChange={event => set({ file: event.target.value })} />}
    {yesNo ? <Dropdown label="비교" value={item.op} options={[{ value: 'true', label: '예' }, { value: 'false', label: '아니오' }]} onChange={op => set({ op })} />
      : <Dropdown label="비교" value={item.op} options={item.subject === 'time' ? OPS.filter(op => ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'].includes(op.value)) : OPS} onChange={op => set({ op })} />}
    {!yesNo && (item.subject === 'step.status' && (item.op === 'eq' || item.op === 'ne')
      ? <Dropdown label="결과" value={item.value ?? 'done'} options={STEP_STATUSES.map(status => ({ value: status, label: STATUS_LABEL[status] }))} onChange={value => set({ value })} />
      : item.subject === 'time' ? <input type="time" aria-label="시각" value={item.value ?? ''} onChange={event => set({ value: event.target.value })} />
      : <input type="text" aria-label="값" placeholder={item.subject === 'weekday' ? '1,2,3,4,5 (0은 일요일)' : '값'} value={item.value ?? ''} onChange={event => set({ value: event.target.value })} />)}
    <IconButton icon="x" label="조건 빼기" onClick={onRemove} />
  </div>;
}

// ---- the picked node's form ----
const STEP_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
function Field({ label, children }: { label: string; children: ReactNode }) { return <label className="wf-field"><span>{label}</span>{children}</label>; }
function NumberField({ label, value, onChange, min = 0, max }: { label: string; value: number | undefined; onChange(value: number): void; min?: number; max: number }) {
  return <Field label={label}><input type="number" aria-label={label} min={min} max={max} value={value ?? ''} onChange={event => onChange(Math.min(max, Math.max(min, Number(event.target.value) || 0)))} /></Field>;
}
function NodeForm({ node, onChange, steps, commands, callable, self }: { node: WfNode; onChange(node: WfNode): void; steps: string[]; commands: Command[]; callable?: ReadonlySet<string>; self?: string }) {
  const set = (change: Partial<WfNode>) => onChange({ ...node, ...change });
  const target = commands.find(item => item.id === node.commandId);
  return <div className="wf-form">
    <Field label="표시 이름"><input type="text" aria-label="표시 이름" maxLength={60} value={node.label} placeholder={node.type === 'command' ? node.name : META[node.type].label} onChange={event => set({ label: event.target.value })} /></Field>
    {node.type === 'command' && <>
      <Field label="실행할 Command"><Dropdown label="실행할 Command" value={node.commandId ?? ''} options={[{ value: '', label: '고르세요' }, ...commands.filter(item => item.id !== self && (!callable || callable.has(item.id) || item.id === node.commandId)).map(item => ({ value: item.id, label: item.name, icon: KIND_ICON[item.kind] }))]} onChange={commandId => set({ commandId })} /></Field>
      <Field label="단계 이름 (값 전달용)"><input type="text" aria-label="단계 이름" maxLength={40} value={node.name ?? ''} aria-invalid={!STEP_NAME.test(node.name ?? '') || undefined} onChange={event => set({ name: event.target.value })} /></Field>
      <small className="wf-hint">다음 단계에서 <code>{`\${steps.${node.name || '이름'}.output}`}</code>, 셸에서는 <code>{`ADE_STEP_${(node.name || '이름').toUpperCase()}_OUTPUT`}</code>로 읽습니다.</small>
      {target?.kind === 'service' && <Field label="동작"><Dropdown label="동작" value={node.action ?? 'on'} options={[{ value: 'on', label: '켜기' }, { value: 'off', label: '끄기' }]} onChange={action => set({ action: action as 'on' | 'off' })} /></Field>}
      <div className="wf-pair"><NumberField label="실패 시 재시도" value={node.retry?.count} max={20} onChange={count => set({ retry: { delaySec: node.retry?.delaySec ?? 5, count } })} /><NumberField label="재시도 간격(초)" value={node.retry?.delaySec} max={86400} onChange={delaySec => set({ retry: { count: node.retry?.count ?? 0, delaySec } })} /></div>
    </>}
    {node.type === 'wait' && <>
      <Field label="기다릴 것"><Dropdown label="기다릴 것" value={node.mode ?? 'delay'} options={[{ value: 'delay', label: '정한 시간' }, { value: 'until', label: '특정 시각까지' }, { value: 'condition', label: '조건이 맞을 때까지' }]} onChange={mode => set({ mode, ...(mode === 'condition' && !node.condition && { condition: { mode: 'and', items: [] }, intervalSec: 10, timeoutSec: 600 }), ...(mode === 'until' && !node.at && { at: '09:00' }) })} /></Field>
      {(node.mode ?? 'delay') === 'delay' && <NumberField label="대기 시간(초)" value={node.delaySec ?? 60} min={1} max={604800} onChange={delaySec => set({ delaySec })} />}
      {node.mode === 'until' && <Field label="시각"><input type="time" aria-label="시각" value={node.at ?? ''} onChange={event => set({ at: event.target.value })} /></Field>}
      {node.mode === 'condition' && <>
        <ConditionEditor value={node.condition ?? { mode: 'and', items: [] }} onChange={condition => set({ condition })} steps={steps} commands={commands} callable={callable} />
        <div className="wf-pair"><NumberField label="확인 간격(초)" value={node.intervalSec ?? 10} min={1} max={3600} onChange={intervalSec => set({ intervalSec })} /><NumberField label="제한 시간(초, 0은 없음)" value={node.timeoutSec ?? 600} max={604800} onChange={timeoutSec => set({ timeoutSec })} /></div>
      </>}
    </>}
    {node.type === 'branch' && <>
      {(node.branches ?? []).map((branch, index) => <div key={branch.id} className="wf-branch">
        <div className="wf-branch-head"><input type="text" aria-label="갈래 이름" maxLength={40} value={branch.label} onChange={event => set({ branches: node.branches!.map(item => item.id === branch.id ? { ...item, label: event.target.value } : item) })} />
          {node.branches!.length > 1 && <IconButton icon="trash" label="갈래 빼기" onClick={() => set({ branches: node.branches!.filter(item => item.id !== branch.id) })} />}</div>
        <ConditionEditor value={branch.condition} onChange={condition => set({ branches: node.branches!.map(item => item.id === branch.id ? { ...item, condition } : item) })} steps={steps} commands={commands} callable={callable} />
        {index === node.branches!.length - 1 && null}
      </div>)}
      <button type="button" className="set-btn" disabled={(node.branches?.length ?? 0) >= 10} onClick={() => { const used = new Set(node.branches?.map(item => item.id)); let n = 1; while (used.has(`b${n}`)) n++; set({ branches: [...(node.branches ?? []), { id: `b${n}`, label: `갈래 ${n}`, condition: { mode: 'and', items: [] } }] }); }}><Icon name="plus" size={13} />갈래</button>
      <small className="wf-hint">위에서부터 처음 맞는 갈래로 가고, 맞는 것이 없으면 "그 외"로 갑니다.</small>
    </>}
    {node.type === 'join' && <Field label="이어 갈 때"><Dropdown label="이어 갈 때" value={node.mode ?? 'all'} options={[{ value: 'all', label: '들어오는 갈래가 모두 오면' }, { value: 'any', label: '하나가 오면' }]} onChange={mode => set({ mode })} /></Field>}
    {node.type === 'notify' && <>
      <Field label="알림 문구"><input type="text" aria-label="알림 문구" maxLength={300} value={node.text ?? ''} onChange={event => set({ text: event.target.value })} /></Field>
      <label className="wf-check"><input type="checkbox" checked={node.phone === true} onChange={event => set({ phone: event.target.checked })} />폰에도 알림</label>
    </>}
    {node.type === 'set' && <>
      {(node.assign ?? []).map((item, index) => <div key={index} className="wf-assign">
        <input type="text" aria-label="변수 이름" placeholder="변수 또는 state.이름" value={item.var} onChange={event => set({ assign: node.assign!.map((entry, at) => at === index ? { ...entry, var: event.target.value } : entry) })} />
        <Dropdown label="방식" value={item.op} options={[{ value: 'set', label: '= 넣기' }, { value: 'add', label: '+= 숫자 더하기' }, { value: 'append', label: '목록에 넣기' }, { value: 'remove', label: '목록에서 빼기' }]} onChange={op => set({ assign: node.assign!.map((entry, at) => at === index ? { ...entry, op: op as AssignOp } : entry) })} />
        <input type="text" aria-label="값" placeholder="값 (${steps.x.output|lastline} 가능)" value={item.value} onChange={event => set({ assign: node.assign!.map((entry, at) => at === index ? { ...entry, value: event.target.value } : entry) })} />
        <IconButton icon="x" label="빼기" onClick={() => set({ assign: node.assign!.filter((_, at) => at !== index) })} />
      </div>)}
      <button type="button" className="set-btn" onClick={() => set({ assign: [...(node.assign ?? []), { var: '', op: 'set', value: '' }] })}><Icon name="plus" size={13} />변수</button>
    </>}
    {node.type === 'confirm' && <>
      <Field label="물을 내용"><input type="text" aria-label="물을 내용" maxLength={300} value={node.text ?? ''} placeholder="예: 회신 초안을 보낼까요?" onChange={event => set({ text: event.target.value })} /></Field>
      <div className="wf-pair"><NumberField label="기다리는 시간(초, 0은 계속)" value={node.timeoutSec ?? 3600} max={604800} onChange={timeoutSec => set({ timeoutSec })} />
        <Field label="답이 없으면"><Dropdown label="답이 없으면" value={node.onTimeout ?? 'skip'} options={[{ value: 'skip', label: '건너뜀 쪽으로' }, { value: 'fail', label: '실행 실패' }]} onChange={onTimeout => set({ onTimeout: onTimeout as 'skip' | 'fail' })} /></Field></div>
      <label className="wf-check"><input type="checkbox" checked={node.phone !== false} onChange={event => set({ phone: event.target.checked })} />폰에도 알림</label>
      <p className="setting-note">승인은 스케줄러 화면의 기록과 폰에서 누릅니다. AI 에이전트는 대신 답할 수 없습니다.</p>
    </>}
    {node.type === 'check' && <>
      <Field label="MCP 서버 이름"><input type="text" aria-label="MCP 서버 이름" maxLength={60} value={node.server ?? ''} placeholder="예: onestore" onChange={event => set({ server: event.target.value })} /></Field>
      <Field label="필요한 도구 (쉼표로 나눔)"><input key={node.id} type="text" aria-label="필요한 도구" defaultValue={(node.tools ?? []).join(', ')} placeholder="예: jira_search, teams_get_chats" onBlur={event => set({ tools: event.target.value.split(',').map(item => item.trim()).filter(Boolean) })} /></Field>
      <p className="setting-note">없으면 "없음" 쪽으로 갑니다. 그 연결이 없으면 실행이 실패합니다.</p>
    </>}
    {node.type === 'end' && <Field label="끝낼 결과"><Dropdown label="끝낼 결과" value={node.status ?? 'success'} options={[{ value: 'success', label: '성공' }, { value: 'failure', label: '실패' }]} onChange={status => set({ status: status as 'success' | 'failure' })} /></Field>}
  </div>;
}

// ---- the editor ----
const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const shortId = () => Array.from({ length: 6 }, () => ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)]).join('');
export function blankWorkflow(): Workflow {
  return { vars: [], timeoutSec: 0, nodes: [{ id: 'start', type: 'start', x: 0, y: 80, label: '' }, { id: 'done', type: 'end', x: 420, y: 80, label: '', status: 'success' }], edges: [{ id: 'e-start', from: 'start', handle: 'out', to: 'done' }] };
}
function blankNode(type: WfType, at: { x: number; y: number }, steps: string[]): WfNode {
  const node: WfNode = { id: `${type}-${shortId()}`, type, x: Math.round(at.x), y: Math.round(at.y), label: '' };
  if (type === 'command') { let n = steps.length + 1; while (steps.includes(`step${n}`)) n++; Object.assign(node, { name: `step${n}`, commandId: '', action: 'on', retry: { count: 0, delaySec: 5 } }); }
  if (type === 'wait') Object.assign(node, { mode: 'delay', delaySec: 60 });
  if (type === 'branch') node.branches = [{ id: 'b1', label: '갈래 1', condition: { mode: 'and', items: [] } }];
  if (type === 'join') node.mode = 'all';
  if (type === 'notify') Object.assign(node, { text: '', phone: false });
  if (type === 'set') node.assign = [{ var: '', op: 'set', value: '' }];
  if (type === 'confirm') Object.assign(node, { text: '', phone: true, timeoutSec: 3600, onTimeout: 'skip' });
  if (type === 'check') Object.assign(node, { server: '', tools: [] });
  if (type === 'end') node.status = 'success';
  return node;
}

type EditorProps = { workflow: Workflow; commands: Command[]; callable?: ReadonlySet<string>; self?: string; name: string; onDone(workflow: Workflow): void; onClose(): void };
export function WorkflowEditor(props: EditorProps) {
  return <Modal className="wf-modal" labelledBy="wf-title" onClose={props.onClose}><ReactFlowProvider><Editor {...props} /></ReactFlowProvider></Modal>;
}
function Editor({ workflow, commands, callable, self, name, onDone, onClose }: EditorProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNodeT>(workflow.nodes.map(node => nodeOf(node)));
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(workflow.edges.map(edgeOf));
  const [vars, setVars] = useState(workflow.vars), [timeoutSec, setTimeoutSec] = useState(workflow.timeoutSec);
  const [note, setNote] = useState(''), flow = useReactFlow(), [box, sized] = useSized();
  const lookup = useMemo(() => ({ commands: new Map(commands.map(item => [item.id, item])), readOnly: false }), [commands]);
  const selectedNode = nodes.find(item => item.selected), selectedEdge = !selectedNode ? edges.find(item => item.selected) : undefined;
  const steps = nodes.map(item => item.data.node).filter(node => node.type === 'command' && node.name).map(node => node.name!);
  // A node that loses an exit (a branch removed, a wait no longer on a condition) loses the edges that left by it.
  const putNode = (next: WfNode) => {
    setNodes(list => list.map(item => item.id === next.id ? { ...item, data: { ...item.data, node: next } } : item));
    const exits = handlesOf(next);
    setEdges(list => list.filter(edge => edge.source !== next.id || exits.includes(edge.sourceHandle ?? 'out')));
  };
  useEffect(() => { if (!note) return; const timer = setTimeout(() => setNote(''), note.length > 60 ? 10000 : 4000); return () => clearTimeout(timer); }, [note]);

  // A new edge: none into an entry, and one that goes back (its target already reaches its source) gets a limit at once.
  const connect = useCallback((connection: Connection) => {
    const target = nodes.find(item => item.id === connection.target)?.data.node;
    if (!target || ENTRIES.includes(target.type) || connection.source === connection.target) return;
    const reaches = (from: string, to: string, seen = new Set<string>()): boolean => from === to || (!seen.has(from) && (seen.add(from), edges.some(edge => edge.source === from && !(edge.data as { max?: number })?.max && reaches(edge.target, to, seen))));
    const back = reaches(connection.target, connection.source);
    if (back) setNote('되돌아가는 연결이라 최대 3회로 정했습니다. 연결을 눌러 바꿀 수 있습니다.');
    const made = edgeOf({ id: `e-${shortId()}`, from: connection.source, handle: connection.sourceHandle ?? 'out', to: connection.target, ...(back && { max: 3 }) });
    setEdges(list => addEdge(made, list));
  }, [nodes, edges, setEdges]);
  const add = (type: WfType) => {
    if ((type === 'failure' || type === 'finally') && nodes.some(item => item.data.node.type === type)) { setNote(`${META[type].label} 노드는 하나만 둘 수 있습니다.`); return; }
    const area = box.current?.getBoundingClientRect();
    const at = area ? flow.screenToFlowPosition({ x: area.left + area.width / 2 - 80, y: area.top + area.height / 2 - 30 }) : { x: 0, y: 0 };
    // The middle of the view, or the nearest place below or above it (then a column to the right) where it covers no node.
    const free = (x: number, y: number) => !nodes.some(item => Math.abs(item.position.x - x) < 180 && Math.abs(item.position.y - y) < 100);
    const spots = Array.from({ length: 40 }, (_, index) => ({ x: at.x + Math.floor(index / 8) * 200, y: at.y + (index % 8 % 2 ? -1 : 1) * Math.ceil(index % 8 / 2) * 104 }));
    const spot = spots.find(item => free(item.x, item.y)) ?? { x: at.x + nodes.length % 5 * 24, y: at.y + nodes.length % 5 * 24 };
    const node = blankNode(type, spot, steps);
    setNodes(list => [...list.map(item => ({ ...item, selected: false })), { ...nodeOf(node), selected: true }]);
  };
  const setEdgeMax = (id: string, max: number | undefined) => setEdges(list => list.map(item => item.id === id ? { ...item, data: { ...item.data, max }, label: max ? `최대 ${max}회` : undefined } : item));
  // What saves but likely is not meant: a node no path reaches, a condition with nothing in it. Said once; a second 적용 applies anyway.
  const [warned, setWarned] = useState('');
  const done = () => {
    const flow = toWorkflow(nodes, edges, { vars: vars.filter(item => item.name.trim()), timeoutSec }), problems = workflowWarnings(flow);
    const key = problems.join('\n');
    if (problems.length && warned !== key) { setWarned(key); setNote(`${problems.join(' ')} 그래도 적용하려면 한 번 더 누르세요.`); return; }
    onDone(flow);
  };

  return <Lookup.Provider value={lookup}>
    <header className="wf-head"><h2 id="wf-title">워크플로 편집</h2><small>{name}</small><span className="spacer" />{note && <span className="wf-note" role="status">{note}</span>}
      <button type="button" onClick={onClose}>취소</button><button type="button" className="primary" onClick={done}>적용</button></header>
    <div className="wf-body">
      <aside className="wf-palette" aria-label="노드 더하기">{TYPES.map(item => <button key={item.type} type="button" title={item.hint} onClick={() => add(item.type)}><Icon name={item.icon} size={14} />{item.label}</button>)}</aside>
      <div className="wf-canvas" ref={box}>
        {sized && <ReactFlow nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={connect} fitView fitViewOptions={{ padding: '10%', maxZoom: 1 }}
          deleteKeyCode={['Delete', 'Backspace']} proOptions={{ hideAttribution: true }} minZoom={0.2} snapToGrid snapGrid={[8, 8]} defaultEdgeOptions={{ markerEnd: { type: MarkerType.ArrowClosed } }}>
          <Background gap={16} size={1} /><Controls showInteractive={false} /><MiniMap pannable zoomable />
        </ReactFlow>}
      </div>
      <aside className="wf-inspector" aria-label="고른 것">
        {selectedNode ? <>
          <h3><Icon name={META[selectedNode.data.node.type].icon} size={14} />{META[selectedNode.data.node.type].label}{selectedNode.data.node.type !== 'start' && <><span className="spacer" /><IconButton icon="trash" label="노드 지우기" onClick={() => { setNodes(list => list.filter(item => item.id !== selectedNode.id)); setEdges(list => list.filter(item => item.source !== selectedNode.id && item.target !== selectedNode.id)); }} /></>}</h3>
          <NodeForm key={selectedNode.id} node={selectedNode.data.node} onChange={putNode} steps={steps.filter(item => item !== selectedNode.data.node.name)} commands={commands} callable={callable} self={self} />
        </> : selectedEdge ? <>
          <h3><Icon name="arrowRight" size={14} />연결<span className="spacer" /><IconButton icon="trash" label="연결 지우기" onClick={() => setEdges(list => list.filter(item => item.id !== selectedEdge.id))} /></h3>
          <div className="wf-form">
            <Field label="최대 반복 횟수"><input type="number" aria-label="최대 반복 횟수" min={0} max={1000} value={(selectedEdge.data as { max?: number })?.max ?? ''} placeholder="없음" onChange={event => setEdgeMax(selectedEdge.id, Number(event.target.value) || undefined)} /></Field>
            <small className="wf-hint">되돌아가는 연결(반복)에는 꼭 정해야 합니다. 이 횟수만큼 지나면 더 가지 않습니다.</small>
          </div>
        </> : <>
          <h3><Icon name="settings" size={14} />워크플로</h3>
          <div className="wf-form">
            <NumberField label="전체 제한 시간(분, 0은 없음)" value={Math.round(timeoutSec / 60)} max={10080} onChange={minutes => setTimeoutSec(minutes * 60)} />
            <span className="wf-sub">변수</span>
            {vars.map((item, index) => <div key={index} className="wf-assign">
              <input type="text" aria-label="변수 이름" placeholder="이름" value={item.name} onChange={event => setVars(list => list.map((entry, at) => at === index ? { ...entry, name: event.target.value } : entry))} />
              <input type="text" aria-label="처음 값" placeholder="처음 값" value={item.value} onChange={event => setVars(list => list.map((entry, at) => at === index ? { ...entry, value: event.target.value } : entry))} />
              <IconButton icon="x" label="빼기" onClick={() => setVars(list => list.filter((_, at) => at !== index))} />
            </div>)}
            <button type="button" className="set-btn" onClick={() => setVars(list => [...list, { name: '', value: '' }])}><Icon name="plus" size={13} />변수</button>
            <small className="wf-hint">왼쪽에서 노드를 더하고, 노드 오른쪽 점을 끌어 다음 노드에 잇습니다. 노드나 연결을 누르면 여기서 고칩니다. Delete 키로 지웁니다.</small>
          </div>
        </>}
      </aside>
    </div>
  </Lookup.Provider>;
}

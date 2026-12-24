// The numbers beside the conversation (docs/DESK.md "오른쪽 목록"): how full a chat's context is and what it cost, and what is left of each Provider's plan.
import { Fragment, memo, useState, type ReactNode } from 'react';
import { compact, contextGauge, contextReported, displayCost, displayModel, effortLabel, effortLevel, effortStyle, modelAppearance } from '../chat-model';
import { usageHue } from '../Editor';
import { Icon, SettingGlyph, type IconName } from '../Icon';
import { untilReset } from '../Usage';
import { useLive, usePlans, type DeskChat, type DeskPlans } from './store';

export const PROVIDER: Record<string, string> = { claude: 'Claude', codex: 'Codex', grok: 'Grok', cursor: 'Cursor' };
const hue = (percent: number) => `hsl(${usageHue(percent)} 65% var(--usage-l, 55%))`;

// What a chat runs on, in the colors its own composer gives them: the Provider's mark, the model, its Effort. `brief`: beside the chat's name, which has the mark.
export function RunsOn({ agent, model, effort, why, brief }: { agent?: string; model?: string | null; effort?: string | null; why?: string; brief?: boolean }) {
  if (!agent) return null;
  const tone = model && effort ? effortStyle[effortLevel(effort)] : undefined, name = PROVIDER[agent] ?? agent;
  return <span className="desk-runs desk-brand" data-agent={agent} title={[[name, model && displayModel(model, agent), model && effort && `Effort ${effortLabel(effort)}`].filter(Boolean).join(', '), why].filter(Boolean).join('\n')}>{!brief && <Icon name={agent as IconName} size={12} />}
    {model ? <b style={{ color: modelAppearance(model, agent).color }}>{displayModel(model, agent)}</b> : <span>{name}</span>}
    {model && effort && <em style={{ color: tone?.color }}>{tone && <SettingGlyph icon={tone.icon} bars={tone.bars} size={12} />}{!brief && effortLabel(effort)}</em>}</span>;
}

// How full a chat's context is and what it cost; a Provider that tells no cost shows its tokens instead.
export const Load = memo(function Load({ chat }: { chat: DeskChat }) {
  const use = useLive(chat.working ? chat.chatId : undefined)?.use ?? chat.use;
  if (!use) return null;
  const state = { ...use, agent: chat.agent, model: chat.model ?? null }, gauge = contextReported(state) && (use.contextTokens ?? 0) > 0 ? contextGauge(state) : null, tokens = use.tokens;
  const spent = use.costUsd !== null && (use.costUsd > 0 || use.liveCostUsd > 0) ? <span title="이 채팅에서 든 비용">{displayCost(use.costUsd, use.liveCostUsd)}</span>
    : use.costUsd === null && tokens && tokens.input + tokens.output > 0 ? <span title={`${PROVIDER[chat.agent] ?? '이 AI'}는 비용을 알려 주지 않아 쓴 토큰을 보여 줍니다`}>{compact(tokens.input + tokens.output)} 토큰</span> : null;
  if (!gauge && !spent) return null;
  return <span className="desk-load-row">{gauge && <span title={`컨텍스트 ${compact(gauge.used)} / ${compact(gauge.basis)}${gauge.autoCompact ? ', 다 차면 자동으로 압축합니다' : ''}`}>컨텍스트 <b style={gauge.percent >= 60 ? { color: hue(gauge.percent) } : undefined}>{gauge.percent}%</b></span>}{spent}</span>;
});

// One line for each Provider: the window that runs out first. The rest is behind the heading.
export function Plans({ on, chats }: { on: boolean; chats: DeskChat[] }) {
  const value = usePlans(on), [open, setOpen] = useState(false), shown = value?.plans.filter(plan => plan.paid || plan.windows.length) ?? [], total = chats.reduce((sum, chat) => sum + (chat.use?.costUsd ?? 0), 0);
  if (!shown.length) return null;
  const line = (item: DeskPlans['plans'][number]['windows'][number], name?: ReactNode) => <p key={item.key} title={item.resetsAt ? `${untilReset(item.resetsAt)} 후 초기화` : undefined}>{name}<span>{item.label}</span><i className="desk-meter" aria-hidden="true"><i style={{ width: `${Math.min(100, item.percent)}%`, background: hue(item.percent) }} /></i><b style={{ color: hue(item.percent) }}>{Math.round(item.percent)}%</b>{open && item.resetsAt && <small>{untilReset(item.resetsAt)} 후 초기화</small>}</p>;
  return <><h3><button type="button" aria-expanded={open} onClick={() => setOpen(now => !now)}>사용량<Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} /></button></h3><div className="desk-plans" data-open={open || undefined}>
    {shown.map(plan => {
      const name = <span className="desk-plan-name desk-brand" data-agent={plan.agent}><Icon name={plan.agent} size={13} />{PROVIDER[plan.agent]}</span>;
      if (plan.paid) return <p key={plan.agent}>{name}<span className="desk-paid">쓴 만큼 과금</span></p>;
      if (!open) return <Fragment key={plan.agent}>{line(plan.windows.reduce((top, item) => item.percent > top.percent ? item : top), name)}</Fragment>;
      return <section key={plan.agent}><h4>{name}{value!.next.agent === plan.agent && <small title={value!.next.why || undefined}>다음 새 채팅</small>}</h4>{plan.windows.map(item => line(item))}</section>;
    })}
    {open && total > 0 && <p className="desk-total" title="Claude만 비용을 알려 줍니다"><span>목록에 있는 채팅의 비용</span><b>{displayCost(total)}</b></p>}
  </div></>;
}

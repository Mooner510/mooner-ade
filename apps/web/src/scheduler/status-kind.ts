// Which glyph a status of an issue DB gets, so the statuses of one DB are told apart by shape and not by colour alone. A status has no kind of its own: the
// shape comes from what it is called (the templates' and the usual words), then from its flags. The colour stays the status's own.
export type StatusKind = 'dashed' | 'empty' | 'quarter' | 'half' | 'threeQuarter' | 'new' | 'changed' | 'clock' | 'alert' | 'check' | 'cancel';
type Statusish = { id: string; name: string; done?: boolean; mine?: boolean };

// In the order they are tried: a status that matches two words takes the first (확인 중 is waiting, 확인 필요 is a review).
const WORDS: [StatusKind, RegExp][] = [
  ['dashed', /모름|unknown|backlog|someday|icebox|보관/i],
  ['new', /신규|새로|\bnew\b|inbox|incoming/i],
  ['changed', /변경|수정됨|changed|updated|modified/i],
  ['clock', /대기|보류|확인\s*중|waiting|wait\b|hold|pending|on[\s_-]?hold/i],
  ['alert', /조치|막힘|문제|오류|fix|block|problem|failed|urgent/i],
  ['threeQuarter', /확인\s*필요|검토|리뷰|review|check|verify|qa\b|testing/i],
  ['half', /진행|처리\s*중|작업\s*중|doing|progress|working|active|started/i],
  ['quarter', /곧|예정|다음|soon|next|queued?|planned|ready/i],
  ['empty', /해야|할\s*일|todo|to[\s_-]?do|open|열림/i]
];
const CANCELLED = /아님|제외|취소|무시|반려|cancel|won'?t|drop|reject|ignore|invalid|duplicate/i;

export function statusKind(status: Statusish): StatusKind {
  const text = `${status.name} ${status.id}`;
  if (status.done) return CANCELLED.test(text) ? 'cancel' : 'check';
  for (const [kind, pattern] of WORDS) if (pattern.test(text)) return kind;
  return status.mine ? 'half' : 'empty';
}

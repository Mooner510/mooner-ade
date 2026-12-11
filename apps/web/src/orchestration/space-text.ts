import type { Fit } from './space-layout';

// 칸 높이를 그리기 전에 정해야 해서 제목 줄 수를 글자 폭으로 미리 잰다(word-break: keep-all, overflow-wrap: anywhere와 같은 규칙).
export type Measure = (text: string, font: string) => number;

export function wrapLines(text: string, width: number, font: string, measure: Measure, most = 2): number {
  const words = text.trim().split(/\s+/).filter(Boolean);
  let lines = 1, line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (measure(next, font) <= width) { line = next; continue; }
    if (line) { lines++; line = ''; }
    // 한 단어가 한 줄보다 길면(경로·URL) 글자 단위로 끊긴다(overflow-wrap: anywhere).
    let rest = word;
    while (measure(rest, font) > width) {
      let cut = 1;
      while (cut < rest.length && measure(rest.slice(0, cut + 1), font) <= width) cut++;
      rest = rest.slice(cut); lines++;
      if (lines > most) return most;
    }
    line = rest;
    if (lines > most) return most;
  }
  return Math.min(lines, most);
}

// `room`: 제목 칸의 폭, `cluster`: 같은 줄에 붙는 상태·시간·버튼 묶음의 폭(없으면 0). 같이 들어가면 그대로 한 줄이다.
export function fitTitle(title: string, room: number, cluster: number, font: string, measure: Measure, gap = 8): Fit {
  if (measure(title, font) <= room - (cluster ? cluster + gap : 0)) return {};
  return { wrap: titleLines(title, room, font, measure), ...(cluster > 0 && { under: true }) };
}
// 한 줄보다 긴 낱말(띄어쓰기 없는 경로)이 들면 글자 단위로 끊겨 줄을 더 먹으므로 세 줄까지, 아니면 두 줄까지.
export const titleLines = (title: string, room: number, font: string, measure: Measure) =>
  wrapLines(title, room, font, measure, title.split(/\s+/).some(word => measure(word, font) > room) ? 3 : 2);

// 같은 글꼴로 캔버스에서 잰다. 글꼴이 늦게 불러와지면 캐시를 비우고 다시 잰다(Space.tsx가 fonts 'loadingdone'에서 다시 그린다).
export function canvasMeasure(): Measure & { clear(): void } {
  const context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d'), cache = new Map<string, number>();
  const measure = ((text: string, font: string) => {
    const key = `${font}\u0000${text}`, known = cache.get(key);
    if (known !== undefined) return known;
    if (!context) return text.length * 7;
    context.font = font;
    const width = context.measureText(text).width;
    cache.set(key, width);
    return width;
  }) as Measure & { clear(): void };
  measure.clear = () => cache.clear();
  return measure;
}

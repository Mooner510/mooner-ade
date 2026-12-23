import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ToolMediaView } from './ChatMedia';
import { toolMedia, type ToolMediaResult } from './tool-media';
import { isRemote } from './transport';
import type { ToolResultValue } from './chat-model';

const RAMP = ' .:-=+*#%@';
// 칸 한 변(px). 그림이 가로로 길어도 칸 크기는 그대로라 글자 간격이 같고, 칸 수만 늘어난다(정사각형 440px = 44칸)
const CELL = 10, REVEAL_MS = 1700, FRAME_MS = 33, REVEAL_FRAME_MS = 15;
const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
// 창이 다른 앱 뒤에 있을 때(data-blurred)는 다른 로딩 표시처럼 멈춘다
const paused = () => document.hidden || document.documentElement.hasAttribute('data-blurred');
// 채팅 그림의 최대 높이(.md-media img의 max-height)와 같아야 자리 표시가 끝난 그림과 같은 크기로 잡힌다
const maxHeight = () => Math.min(440, window.innerHeight * 0.6);
type Size = { w: number; h: number };
const placeholder = (width: number): Size => { const side = Math.round(Math.min(width, maxHeight())); return { w: side, h: side }; };
const fit = (img: HTMLImageElement, width: number): Size => {
  const scale = Math.min(1, width / img.naturalWidth, maxHeight() / img.naturalHeight);
  return { w: Math.round(img.naturalWidth * scale), h: Math.round(img.naturalHeight * scale) };
};

type Rgb = [number, number, number];
type Grid = { ctx: CanvasRenderingContext2D; cols: number; rows: number; cw: number; ch: number; w: number; h: number; dpr: number; font: string; dim: Rgb; accent: Rgb; bg: string; sprites: Sprites };
function rgbOf(ctx: CanvasRenderingContext2D, color: string): Rgb {
  ctx.fillStyle = '#000'; ctx.fillStyle = color;
  const value = String(ctx.fillStyle), hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value);
  if (hex) return [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16)];
  const parts = value.match(/\d+(\.\d+)?/g)?.map(Number) ?? [];
  return parts.length >= 3 ? [parts[0], parts[1], parts[2]] : [128, 128, 128];
}
function prepare(canvas: HTMLCanvasElement, w: number, h: number): Grid {
  const dpr = window.devicePixelRatio || 1, ctx = canvas.getContext('2d')!;
  canvas.width = Math.max(1, Math.round(w * dpr)); canvas.height = Math.max(1, Math.round(h * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const style = getComputedStyle(canvas), cols = Math.max(8, Math.round(w / CELL)), rows = Math.max(1, Math.round(h / CELL)), cw = w / cols, ch = h / rows, pick = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const g = { ctx, cols, rows, cw, ch, w, h, dpr, font: `${Math.max(6, Math.min(cw, ch) * 0.92)}px ui-monospace, SFMono-Regular, Menlo, monospace`,
    dim: rgbOf(ctx, pick('--muted', '#8b8f98')), accent: rgbOf(ctx, pick('--accent', '#5ec8e5')), bg: pick('--bg', '#0f1115') };
  return { ...g, sprites: spritesFor(g) };
}
const mix = (a: Rgb, b: Rgb, k: number) => `rgb(${Math.round(a[0] + (b[0] - a[0]) * k)},${Math.round(a[1] + (b[1] - a[1]) * k)},${Math.round(a[2] + (b[2] - a[2]) * k)})`;

// 기다리는 동안의 무늬(0~1): 겹친 물결 몇 개가 천천히 흐르고 옅은 빛줄기가 대각선으로 지나간다. 가장자리는 어둡게 눌러 둔다.
function field(x: number, y: number, g: Grid, t: number) {
  const cx = g.cols / 2, cy = g.rows / 2;
  const wave = (Math.sin(x * 0.17 + t * 0.9) + Math.sin(y * 0.14 - t * 0.7) + Math.sin((x * 0.6 + y) * 0.1 + t * 1.2) + Math.sin(Math.hypot(x - cx, y - cy) * 0.24 - t * 1.5)) / 8 + 0.5;
  const d = (x + y) / (g.cols + g.rows) - ((t * 0.32) % 1.6 - 0.3), sweep = Math.exp(-d * d * 60);
  const edge = Math.min(1, Math.min(x + 1, y + 1, g.cols - x, g.rows - y) / 4);
  return Math.min(1, (wave ** 1.8 * 0.85 + sweep * 0.55) * edge);
}
function cellText(g: Grid, x: number, y: number, text: string) { g.ctx.fillText(text, x * g.cw + g.cw / 2, y * g.ch + g.ch / 2); }
function hueOf([r, g, b]: Rgb) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min || 1;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
// 무늬의 글자는 밝기(LEVELS)와 색상(HUES)별로 한 번만 그려 두고 칸마다 복사한다. 칸마다 색이 달라 글자로 그리면 카드 한 장에 매번 1,900번 넘게 글자를 새로 그렸다
type Sprites = { sheet: HTMLCanvasElement; w: number; h: number };
const LEVELS = 32, HUE_LOW = -55, HUE_STEP = 4, HUES = Math.round((55 + 25 - HUE_LOW) / HUE_STEP) + 1;
let sprites: { key: string; value: Sprites } | null = null; // 카드의 칸 크기와 테마는 거의 늘 같아서 마지막 한 벌만 둔다
function spritesFor({ cw, ch, dpr, font, dim, accent }: Omit<Grid, 'sprites'>): Sprites {
  const key = [cw, ch, dpr, font, dim, accent].join('|');
  if (sprites?.key === key) return sprites.value;
  const sheet = document.createElement('canvas'), w = Math.ceil(cw * dpr), h = Math.ceil(ch * dpr), hue = hueOf(accent);
  sheet.width = w * LEVELS; sheet.height = h * HUES;
  const ctx = sheet.getContext('2d')!;
  ctx.font = font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let row = 0; row < HUES; row++) for (let level = 0; level < LEVELS; level++) {
    const k = level / (LEVELS - 1);
    ctx.setTransform(dpr, 0, 0, dpr, level * w, row * h);
    ctx.globalAlpha = 0.1 + k * 0.9;
    ctx.fillStyle = k < 0.12 ? mix(dim, accent, k * 1.3) : `hsl(${hue + HUE_LOW + row * HUE_STEP} ${45 + k * 35}% ${45 + k * 30}%)`;
    ctx.fillText(RAMP[Math.max(1, Math.round(k * (RAMP.length - 1)))], cw / 2, ch / 2);
  }
  sprites = { key, value: { sheet, w, h } };
  return sprites.value;
}
function drawField(g: Grid, x: number, y: number, k: number, t = 0) {
  // 테마 강조색을 기준으로 자리와 시간에 따라 색상을 앞뒤로 일렁이게 한다(오로라)
  const shift = 55 * Math.sin(x * 0.07 + y * 0.05 + t * 0.35) + 25 * k, { sheet, w, h } = g.sprites;
  // 화소에 맞춰 놓아야 복사한 글자가 흐려지지 않는다
  g.ctx.globalAlpha = 1;
  g.ctx.drawImage(sheet, Math.round(k * (LEVELS - 1)) * w, Math.round((shift - HUE_LOW) / HUE_STEP) * h, w, h, Math.round(x * g.cw * g.dpr) / g.dpr, Math.round(y * g.ch * g.dpr) / g.dpr, w / g.dpr, h / g.dpr);
}
function clear(g: Grid) {
  g.ctx.globalAlpha = 1; g.ctx.fillStyle = g.bg; g.ctx.fillRect(0, 0, g.w, g.h);
  g.ctx.font = g.font; g.ctx.textAlign = 'center'; g.ctx.textBaseline = 'middle';
}

function Waiting({ size, since }: { size: Size; since: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current; if (!element) return;
    const g = prepare(element, size.w, size.h), fade = (now: number) => Math.min(1, (now - since) / 600);
    const draw = (t: number, level: number) => { clear(g); for (let y = 0; y < g.rows; y++) for (let x = 0; x < g.cols; x++) drawField(g, x, y, field(x, y, g, t) * level, t); };
    const first = performance.now(); draw(2 + (first - since) / 1000, calm() ? 1 : fade(first));
    if (calm()) return;
    // 다음 그릴 때까지 잠든다: requestAnimationFrame을 계속 걸어 두면 그리지 않는 프레임까지 화면 갱신 속도(120Hz)로 돈다
    let frame = 0, timer = 0;
    const tick = (now: number) => { if (!paused()) draw(2 + (now - since) / 1000, fade(now)); timer = window.setTimeout(next, FRAME_MS - 8); };
    const next = () => { frame = requestAnimationFrame(tick); };
    next();
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [size.w, size.h]);
  return <canvas ref={canvas} className="image-gen-canvas" style={{ width: size.w, height: size.h }} role="img" aria-label="이미지를 만드는 중" />;
}

// 다 만들어진 그림을 대각선으로 훑으며 무늬 → 밝기 문자 → 색 문자로 바꾸고, 끝에 실제 그림이 드러난다
function Reveal({ img, size, since, onFade, onDone }: { img: HTMLImageElement; size: Size; since: number; onFade(): void; onDone(): void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // 그려지기 전에 한 번이라도 칠해지면 밑의 실제 그림이 번쩍 보이므로, 첫 칸을 그리는 것까지 화면이 그려지기 전에 끝낸다
  useLayoutEffect(() => {
    const element = canvas.current; if (!element) return onDone();
    const g = prepare(element, size.w, size.h), { cols, rows, ctx } = g, sample = document.createElement('canvas');
    sample.width = cols; sample.height = rows;
    let pixels: Uint8ClampedArray;
    try { const sctx = sample.getContext('2d', { willReadFrequently: true })!; sctx.drawImage(img, 0, 0, cols, rows); pixels = sctx.getImageData(0, 0, cols, rows).data; } catch { return onDone(); }
    // 밤 풍경처럼 어두운 그림도 문자가 보이게 그림 안의 가장 어두운 곳~밝은 곳을 0~1로 늘린다
    const lums = Float32Array.from({ length: cols * rows }, (_, i) => 0.299 * pixels[i * 4] + 0.587 * pixels[i * 4 + 1] + 0.114 * pixels[i * 4 + 2]);
    let low = 255, high = 0; for (const value of lums) { low = Math.min(low, value); high = Math.max(high, value); }
    const range = Math.max(1, high - low);
    const order = Float32Array.from({ length: cols * rows }, (_, i) => ((i % cols) / cols + Math.floor(i / cols) / rows) * 0.25 + Math.random() * 0.12);
    const start = performance.now();
    let frame = 0, faded = false, last = 0;
    const draw = (now: number) => {
      if (now - last < REVEAL_FRAME_MS) { frame = requestAnimationFrame(draw); return; }
      last = now;
      const p = Math.min(1, (now - start) / REVEAL_MS), t = 2 + (now - since) / 1000;
      clear(g);
      for (let i = 0; i < cols * rows; i++) {
        const x = i % cols, y = Math.floor(i / cols), lum = (lums[i] - low) / range;
        if (p <= order[i]) { drawField(g, x, y, field(x, y, g, t), t); continue; }
        // 색을 그대로 쓰면 어두운 칸이 배경에 묻혀서 밝기를 끌어올린다
        const lift = 1 + (1 - lum) * 1.2, r = pixels[i * 4], gr = pixels[i * 4 + 1], b = pixels[i * 4 + 2];
        ctx.globalAlpha = 0.5 + lum * 0.5;
        ctx.fillStyle = p > 0.32 + order[i] ? `rgb(${Math.min(255, r * lift + 30)},${Math.min(255, gr * lift + 30)},${Math.min(255, b * lift + 30)})` : mix(g.dim, g.accent, 0.5 + lum * 0.5);
        cellText(g, x, y, RAMP[Math.max(1, Math.round(lum * (RAMP.length - 1)))]);
      }
      element.style.opacity = String(p < 0.78 ? 1 : 1 - (p - 0.78) / 0.22);
      if (p >= 0.78 && !faded) { faded = true; onFade(); }
      if (p < 1) frame = requestAnimationFrame(draw); else onDone();
    };
    draw(start);
    return () => cancelAnimationFrame(frame);
  }, [img]);
  return <canvas ref={canvas} className="image-gen-canvas" style={{ width: size.w, height: size.h }} aria-hidden="true" />;
}

// 그림을 만드는 도구(Codex imageGeneration 등)는 사용자가 기다리는 결과물이라 "과정"에 접지 않고 답 안에 그림째 둔다.
// 자리(frame)는 처음부터 끝난 그림이 차지할 크기로 잡고, 실제 비율이 다르면 부드럽게 바뀐다. 그래서 그림이 와도 대화가 튀지 않고 스크롤도 따라 흐른다.
// 이 화면에서 생성을 지켜본 경우에만 문자 연출을 하고, 다시 연 채팅에서는 그림을 바로 보여 준다.
// 자리를 미리 잡는 건 이 화면이 직접 불러오는 그림 한 장일 때뿐이다. 링크 그림의 '원본 열기', 원격 기기의 줄임 안내, 여러 장, 영상은 제 크기대로 둔다
const framable = (made: ToolMediaResult) => !isRemote && made.media.length === 1 && (made.media[0].kind === 'inline' ? made.media[0].type === 'image' : made.media[0].spec.type === 'image' && !made.media[0].spec.remote);

export function ImageGenCard({ name, result, running, header }: { name: string; result?: ToolResultValue; running: boolean; header: ReactNode }) {
  const live = useRef(!result).current, stage = useRef<HTMLDivElement>(null), frameRef = useRef<HTMLDivElement>(null);
  // 옛 기록에는 그림이 수 MB의 base64로 들어 있어, 다시 그릴 때마다 읽지 않는다
  const made = useMemo(() => result && !result.isError && !result.lazy ? toolMedia(name, result.content) : null, [name, result]), framed = !made || framable(made);
  const waiting = !result && running, shown = waiting || Boolean(made);
  const [size, setSize] = useState<Size | 'auto' | null>(null), [img, setImg] = useState<HTMLImageElement | null>(null);
  const [revealing, setRevealing] = useState(false), [smooth, setSmooth] = useState(false), [fading, setFading] = useState(false);
  const since = useRef(performance.now()).current; // 대기와 전환 무늬가 같은 시계로 흐른다
  // 문자 무늬는 화면에 보이는 카드만 그린다. 그림은 lazy라 화면 밖이나 숨은 탭에서는 다 만들어진 뒤에도 불러오지 않는다.
  // 그래서 보이는지 따지지 않으면 끝난 카드 수만큼 대기 무늬가 계속 돌아 프레임이 떨어진다
  const [seen, setSeen] = useState(false), seenNow = useRef(false), drawing = live && shown && (!img || revealing);
  useEffect(() => {
    const element = stage.current; if (!drawing || !element) return;
    const observer = new IntersectionObserver(entries => { const now = entries[entries.length - 1].isIntersecting; seenNow.current = now; setSeen(now); if (!now) setRevealing(false); });
    observer.observe(element);
    return () => observer.disconnect();
  }, [drawing]);

  // 자리 크기: 그림이 오기 전에는 끝난 그림이 차지할 정사각형, 온 뒤에는 그 비율. 채팅 폭이 바뀌면 다시 잡는다
  useLayoutEffect(() => {
    const element = stage.current; if (!element || !shown) return;
    const measure = () => setSize(now => now === 'auto' || !framed ? 'auto' : img ? fit(img, element.clientWidth) : placeholder(element.clientWidth));
    measure();
    const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, [shown, img, framed]);

  // ChatMedia가 그림을 다 받으면 실제 비율로 넘어가며 문자 연출을 시작한다. 원격 기기의 카드처럼 그림이 아닌 것이 오면 자리를 풀어 준다
  useEffect(() => {
    const frame = frameRef.current; if (!made || !frame || !framed) return;
    let done = false;
    const found = (element: HTMLImageElement) => {
      if (done || !element.naturalWidth) return; done = true; watch.disconnect();
      const animate = live && seenNow.current && !calm(), width = stage.current?.clientWidth;
      // 연출은 실제 비율의 크기로 시작해야 문자가 늘어나 보이지 않는다
      if (width) setSize(fit(element, width));
      setSmooth(animate); setImg(element); setFading(false); setRevealing(animate);
    };
    const look = () => {
      const element = frame.querySelector<HTMLImageElement>('img');
      if (element) { if (element.complete) found(element); else element.addEventListener('load', () => found(element), { once: true }); return; }
      if (frame.querySelector('figcaption, .md-media-card')) setSize('auto');
    };
    const watch = new MutationObserver(look); watch.observe(frame, { childList: true, subtree: true }); look();
    return () => watch.disconnect();
  }, [Boolean(made)]);

  const box = size && size !== 'auto' ? size : null;
  return <div className="image-gen">
    {header}
    {shown && <div className="image-gen-stage" ref={stage}>
      <div className="image-gen-frame" ref={frameRef} style={box ? { width: box.w, height: box.h } : undefined} data-auto={size === 'auto' || undefined} data-smooth={smooth || undefined} data-live={live || undefined} data-veil={(revealing && !fading) || undefined}>
        {made && <ToolMediaView media={made.media} />}
        {box && live && seen && !img && <Waiting size={box} since={since} />}
        {box && img && seen && revealing && <Reveal img={img} size={box} since={since} onFade={() => setFading(true)} onDone={() => setRevealing(false)} />}
      </div>
    </div>}
  </div>;
}

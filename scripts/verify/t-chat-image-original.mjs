// Sent pictures: a big opaque PNG leaves as a JPEG at its own size, a transparent one stays a PNG, and the thread's enlarged view opens the full picture (not the small preview).
// Needs the shared verify session (fake claude). Usage: VERIFY_TAB=<name> node scripts/verify/t-chat-image-original.mjs
import { connect } from './cdp.mjs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const c = await connect(p => p.url.includes('127.0.0.1'));
let failed = 0;
const ok = (cond, label, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`); if (!cond) failed++; };

// a new chat of its own (the shared window has other agents' chats open)
await c.key('t', 'KeyT', 2 | 8); await sleep(800);
if (await c.ev(`return [...document.querySelectorAll('button')].some(b => b.offsetParent && b.textContent.includes('Chat 모드'))`)) { await c.clickSel('button', 'Chat 모드'); await sleep(400); }
await c.clickSel('button', 'Claude'); await sleep(2500);
const box = `[...document.querySelectorAll('textarea[aria-label="메시지 입력"]')].find(e => e.offsetParent)`;

// paste a picture of the given kind: a gradient with a little noise, so the PNG is over 5MB while its small JPEG preview stays small
const paste = kind => c.ev(`
  const w = 2400, h = 1600, canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d'), data = g.createImageData(w, h);
  for (let i = 0, p = 0; i < data.data.length; i += 4, p++) { const x = p % w, y = (p / w) | 0, n = () => (Math.random() - .5) * 40; data.data[i] = 128 + x / w * 80 + n(); data.data[i + 1] = 128 + y / h * 80 + n(); data.data[i + 2] = 160 + n(); data.data[i + 3] = ${kind === 'alpha' ? '128' : '255'}; }
  g.putImageData(data, 0, 0);
  const blob = await new Promise(r => canvas.toBlob(r, 'image/png')), dt = new DataTransfer(); dt.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
  const el = ${box}; el.focus(); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  return blob.size;`);
const strip = () => c.ev(`const imgs = ${visibleStrip}; return JSON.stringify(imgs.map(i => ({ mime: i.src.slice(5, i.src.indexOf(';')), chars: i.src.length })))`).then(JSON.parse);
const visibleStrip = `[...document.querySelectorAll('.chat-attachments img')].filter(i => i.offsetParent)`;
const clear = async () => { for (let i = 0; i < 8; i++) { await c.ev(`const b = [...document.querySelectorAll('.chat-attachment-remove')].find(b => b.offsetParent); if (b) b.click()`); await sleep(150); } await c.waitFor(`${visibleStrip}.length === 0`, 5000); };

await clear(); // a chat that an earlier run left pictures in
const size = await paste('opaque'); console.log('opaque PNG bytes', size);
ok(size > 5 * 1024 * 1024, 'the test PNG is over 5MB');
await c.waitFor(`${visibleStrip}.length === 1`, 60000);
let shown = await strip();
ok(shown.length === 1 && shown[0].mime === 'image/jpeg', 'opaque PNG over 5MB is attached as a JPEG', JSON.stringify(shown));
ok(shown[0] && shown[0].chars < 7_000_000, 'and fits the 5MB cap (base64)');
await clear();

await paste('alpha');
await c.waitFor(`${visibleStrip}.length === 1`, 60000);
shown = await strip();
ok(shown.length === 1 && shown[0].mime === 'image/png', 'PNG with transparency stays a PNG', JSON.stringify(shown));
await clear();

// send the opaque one and open it in the thread: the enlarged picture is the attached one, the thumbnail is the small preview
await paste('opaque');
await c.waitFor(`${visibleStrip}.length === 1`, 60000);
const attached = (await strip())[0];
const before = await c.ev(`return [...document.querySelectorAll('.chat-user-images img')].filter(i => i.offsetParent).length`);
await c.ev(`${box}.focus()`); await c.type('원본 확인'); await c.key('Enter', 'Enter');
await c.waitFor(`[...document.querySelectorAll('.chat-user-images img')].filter(i => i.offsetParent).length > ${before}`, 30000);
// the server's event replaces the drawn message with the preview; wait for the small one
await c.waitFor(`[...document.querySelectorAll('.chat-user-images img')].filter(i => i.offsetParent && i.src.length < 200000).length > ${before}`, 30000);
const thumb = await c.ev(`const i = [...document.querySelectorAll('.chat-user-images img')].filter(i => i.offsetParent && i.src.length < 200000).at(-1); return i ? i.src.length : 0`);
ok(thumb > 0 && thumb <= 150_000, 'the thread shows the small preview', `chars ${thumb}`);
await c.ev(`[...document.querySelectorAll('.chat-user-images button')].filter(b => b.offsetParent && b.querySelector('img').src.length < 200000).at(-1).click()`);
await sleep(600);
const modal = await c.ev(`const img = document.querySelector('.image-modal img'); return img ? JSON.stringify({ mime: img.src.slice(5, img.src.indexOf(';')), chars: img.src.length, w: img.naturalWidth }) : null`);
const big = modal && JSON.parse(modal);
ok(big && big.chars === attached.chars, 'the enlarged view opens the attached picture, not the preview', modal ?? 'no modal');
await c.shot('chat-image-original');
c.close();
process.exit(failed ? 1 : 0);

// In the phone app a terminal is drawn by the app itself (transport.ts openNativeTerminal), over this page. What stays here is the card a terminal's
// place shows: it opens the app's terminal by itself when the user brings that pane to the front, and has a button for coming back to it later.
import { useEffect, useRef } from 'react';
import { Icon } from './Icon';
import { openNativeTerminal, type NativeTerminal } from './transport';

// The pane last handed to the app. Coming back from the app, or a pane that mounts again in place, must not open it a second time.
let handed = '', forget: ReturnType<typeof setTimeout> | undefined;

export function PhoneTerminal({ id, front, target }: { id: string; front: boolean; target(): NativeTerminal }) {
  const latest = useRef(target); latest.current = target;
  useEffect(() => {
    if (!front) return;
    if (handed === id) clearTimeout(forget);
    else { clearTimeout(forget); handed = id; openNativeTerminal?.(latest.current()); }
    return () => { forget = setTimeout(() => { if (handed === id) handed = ''; }, 500); };
  }, [front, id]);
  return <div className="phone-terminal"><Icon name="terminal" size={26} />
    <button type="button" className="primary" onClick={() => { handed = id; openNativeTerminal?.(latest.current()); }}>터미널 열기</button>
  </div>;
}

import fs from 'node:fs';
import path from 'node:path';

const marker = 'remote-ready';
export const MAC_UPDATE_WORK = 'ADE_MAC_UPDATE_WORK';

export function confirmMacRemoteRestart(work) {
  fs.writeFileSync(path.join(work, marker), '', { flag: 'wx', mode: 0o600 });
}

// The helper is outside either bundle. Keep the previous install until the restarted
// app has started its local server and authenticated its remote-access link.
export const APPLY_MAC = `#!/bin/sh
while kill -0 "$1" 2>/dev/null; do /bin/sleep 0.2; done
next=$2
target=$3
backup=$4
stage=$5
work=$6
executable=$7
direct=$8
remote=$9

start_installed() {
  if [ -n "$direct" ]; then "$target/Contents/MacOS/$executable" >/dev/null 2>&1 & else /usr/bin/open "$target"; fi
}

if ! /bin/mv "$target" "$backup"; then
  start_installed
  exit 1
fi
if ! /bin/mv "$next" "$target"; then
  if /bin/mv "$backup" "$target"; then start_installed; fi
  exit 1
fi
/usr/bin/xattr -cr "$target" 2>/dev/null

if [ "$remote" != yes ]; then
  start_installed
  /bin/rm -rf "$stage" "$work"
  exit 0
fi

${MAC_UPDATE_WORK}="$work" "$target/Contents/MacOS/$executable" >/dev/null 2>&1 &
child=$!
attempt=0
while [ "$attempt" -lt 120 ] && kill -0 "$child" 2>/dev/null; do
  if [ -f "$work/${marker}" ]; then
    /bin/rm -rf "$stage" "$work"
    exit 0
  fi
  attempt=$((attempt + 1))
  /bin/sleep 1
done

if kill -0 "$child" 2>/dev/null; then
  kill "$child" 2>/dev/null
  attempt=0
  while [ "$attempt" -lt 5 ] && kill -0 "$child" 2>/dev/null; do
    attempt=$((attempt + 1))
    /bin/sleep 1
  done
  kill -KILL "$child" 2>/dev/null
fi
wait "$child" 2>/dev/null
if ! /bin/mv "$target" "$next"; then exit 1; fi
if ! /bin/mv "$backup" "$target"; then
  /bin/mv "$next" "$target"
  exit 1
fi
start_installed
/bin/rm -rf "$stage" "$work"
`;

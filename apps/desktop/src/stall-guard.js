// An abort signal that fires when nothing has happened for `ms`: call touch() on every sign of life (response headers, each chunk) and stop() when done.
// A download that stalls (a dead connection that never errors) would otherwise hold the updater's one-check-at-a-time lock until the app restarts.
// The reason is a TimeoutError, which describeFailure words as a network problem.
export function stallGuard(ms, message = '다운로드가 멈췄습니다.') {
  const controller = new AbortController();
  let timer;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new DOMException(message, 'TimeoutError')), ms);
    timer.unref?.();
  };
  touch();
  return { signal: controller.signal, touch, stop: () => clearTimeout(timer) };
}

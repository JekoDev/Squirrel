export function sessionIsCurrent(expiresAt: unknown, now = Date.now()): expiresAt is string {
  return typeof expiresAt === 'string' && Date.parse(expiresAt) > now;
}

// A connection error is not proof of revocation. Keep the local deadline
// active even while a network probe is pending or the browser is offline.
export function watchSession(options: {
  expiresAt: string;
  probe: (signal: AbortSignal) => Promise<'current' | 'revoked' | 'changed'>;
  end: (reason: 'expired' | 'revoked' | 'changed') => void;
}) {
  const controller = new AbortController();
  let checking = false;
  const end = (reason: 'expired' | 'revoked' | 'changed') => {
    if (controller.signal.aborted) return;
    controller.abort();
    options.end(reason);
  };
  const check = async () => {
    if (controller.signal.aborted) return;
    if (!sessionIsCurrent(options.expiresAt)) return end('expired');
    if (checking || !navigator.onLine || document.visibilityState === 'hidden') return;
    checking = true;
    try {
      const result = await options.probe(AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]));
      if (result !== 'current') end(result);
    } catch { /* Retry after a transient transport or server failure. */ }
    finally { checking = false; }
  };
  const timeout = window.setTimeout(()=>end('expired'), Math.max(0,Date.parse(options.expiresAt)-Date.now()));
  const interval = window.setInterval(check,30000);
  document.addEventListener('visibilitychange',check);
  window.addEventListener('focus',check);
  window.addEventListener('pageshow',check);
  window.addEventListener('online',check);
  return () => {
    controller.abort();
    window.clearTimeout(timeout);
    window.clearInterval(interval);
    document.removeEventListener('visibilitychange',check);
    window.removeEventListener('focus',check);
    window.removeEventListener('pageshow',check);
    window.removeEventListener('online',check);
  };
}

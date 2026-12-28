/**
 * Coordinates document visibility with pagehide/pageshow (including BFCache).
 * Suspend/resume callbacks are edge-triggered and therefore idempotent.
 */
export function createPageLifecycle({
  documentRef = globalThis.document,
  windowRef = globalThis.window,
  navigatorRef = globalThis.navigator,
  onSuspend = () => {},
  onResume = () => {},
  onPageHideFinal = () => {}
} = {}) {
  if (!documentRef || !windowRef) throw new TypeError("Document and window are required");

  let pageSuspended = false;
  let networkOffline = navigatorRef?.onLine === false;
  let suspended = Boolean(documentRef.hidden) || networkOffline;
  let destroyed = false;

  function isSuspended() {
    return destroyed || Boolean(documentRef.hidden) || pageSuspended || networkOffline;
  }

  function suspend() {
    if (destroyed || suspended) return;
    suspended = true;
    onSuspend();
  }

  function resume() {
    if (destroyed || !suspended || isSuspended()) return;
    suspended = false;
    onResume();
  }

  function syncVisibility() {
    if (isSuspended()) suspend();
    else resume();
  }

  function onOffline() { networkOffline = true; suspend(); }

  function onOnline() { networkOffline = false; syncVisibility(); }

  function onPageHide(event) {
    pageSuspended = true;
    suspend();
    if (event?.persisted === false) onPageHideFinal();
  }

  function onPageShow() {
    pageSuspended = false;
    syncVisibility();
  }

  documentRef.addEventListener("visibilitychange", syncVisibility, { passive: true });
  windowRef.addEventListener("pagehide", onPageHide, { passive: true });
  windowRef.addEventListener("pageshow", onPageShow, { passive: true });
  windowRef.addEventListener("offline", onOffline, { passive: true });
  windowRef.addEventListener("online", onOnline, { passive: true });

  // The page may already be hidden before this lifecycle manager is mounted.
  // No visibilitychange event is guaranteed for that initial state, so apply
  // the suspend transition immediately instead of leaving engines running.
  if (suspended) onSuspend();

  return Object.freeze({
    isSuspended,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      documentRef.removeEventListener("visibilitychange", syncVisibility);
      windowRef.removeEventListener("pagehide", onPageHide);
      windowRef.removeEventListener("pageshow", onPageShow);
      windowRef.removeEventListener("offline", onOffline);
      windowRef.removeEventListener("online", onOnline);
    }
  });
}

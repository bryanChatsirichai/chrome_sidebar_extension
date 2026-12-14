/**
 * Frame-side boot signal and service-worker cleanup for pinned-site embeds.
 *
 * Runs in EVERY sub-frame (all_frames: true, document_start) and asks the
 * background whether this frame's origin is a pinned site; unrelated iframes
 * on normal pages do nothing further. For a pinned frame it:
 *
 * 1. Sends `panelFrameBooted`. A frame that COMMITTED a real document runs
 *    this script; a frame blocked by X-Frame-Options or a partitioned
 *    service worker never runs anything. From the parent both look the same
 *    (SecurityError on location access, no readable document), so the
 *    sidebar's verification treats a missing signal as an embed failure.
 *
 * 2. Keeps its third-party storage partition free of service workers. A
 *    service worker registered in the (host-site, origin) partition answers
 *    later panel navigations from cache with X-Frame-Options intact, which
 *    the declarativeNetRequest header stripping never sees. Unregistering on
 *    a ~3s interval and on pagehide stops in-panel navigations (sign-in
 *    flows, hard SPA navigations) from re-poisoning it. This only helps once
 *    a frame has loaded; the sidebar's repair action handles frames that are
 *    already blocked.
 */
(function frameBootAndWorkerCleanup(): void {
  if (window.self === window.top) {
    return;
  }

  try {
    chrome.runtime.sendMessage({ action: 'shouldManageServiceWorkers' }, (response: { ok?: boolean } | undefined) => {
      if (!response?.ok) {
        return;
      }
      void chrome.runtime
        .sendMessage({ action: 'panelFrameBooted', url: location.href })
        .catch(() => {});
      const unregisterPartitionWorkers = () => {
        navigator.serviceWorker
          ?.getRegistrations()
          .then((registrations) => {
            for (const registration of registrations) {
              void registration.unregister().catch(() => {});
            }
          })
          .catch(() => {});
      };
      unregisterPartitionWorkers();
      setInterval(unregisterPartitionWorkers, 3000);
      window.addEventListener('pagehide', unregisterPartitionWorkers);
    });
  } catch {
    // sendMessage throws once the extension context is invalidated (the
    // frame outlived an extension update): no signal, no cleanup.
  }
})();

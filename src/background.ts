/**
 * Service worker: extension lifecycle, toolbar toggle, and message routing
 * between popup, content scripts, and the sidebar panel.
 */
import { browserSidebarGetPinHostnames, browserSidebarSyncEmbedBypassRules } from './lib/embed-bypass';
import { browserSidebarRelaxPinnedSiteCookies, browserSidebarWatchPinnedSiteCookies } from './lib/cookie-auth';
import {
  browserSidebarGetStorageData,
  browserSidebarInitializeStorage,
  browserSidebarResetStorageToDefaults,
  browserSidebarSaveLastActivePinId
} from './lib/storage';
import { computePinUrlSignature, getUrlOrigin } from './lib/pin-utils';
import type { Pin, Settings } from './lib/types';

// --- Extension lifecycle ---

// One-time cleanup of the stale pre-rename session keys (gxPanelOpen /
// gxPanelPinId); harmless no-op once they are gone.
void chrome.storage.session?.remove(['gxPanelOpen', 'gxPanelPinId']).catch(() => {});

// Re-writes pinned-site cookies so panel iframes reuse existing sessions.
// Registered synchronously so it survives service-worker restarts.
browserSidebarWatchPinnedSiteCookies();

// --- Embed-support sync with per-open fast path ---
//
// Session DNR rules live for the whole browser session and the cookie
// watcher covers re-issued cookies, so a full re-sync per panel open was
// pure latency (hundreds of ms of cookie getAll/set per click). The
// signature below marks what was last synced THIS worker lifetime; when it
// matches, ensureEmbedRules answers immediately.
let browserSidebarEmbedSyncSignature: string | null = null;

/** Full embed-support sync: rules first (they gate panel navigations), cookies second. */
async function browserSidebarSyncEmbedSupport(pins: Pin[]): Promise<void> {
  await browserSidebarSyncEmbedBypassRules(pins);
  await browserSidebarRelaxPinnedSiteCookies(pins);
  browserSidebarEmbedSyncSignature = computePinUrlSignature(pins);
}

// Re-assert the embed-bypass DNR session rules on EVERY worker wake, not just
// onInstalled/onStartup. DNR session rules are cleared when the browser
// session ends, and Chrome does not fire onStartup on crash-restore sessions —
// leaving pinned sites un-embeddable ("refused to connect") until a pin
// change. The sync is idempotent (removeRuleIds + addRules), so re-running it
// on wake just re-writes the same two rules. Any event-driven wake (message,
// toolbar click, storage change, cookie change) re-triggers this and
// guarantees the rules exist before the panel needs them.
void browserSidebarGetStorageData()
  .then((data) => browserSidebarSyncEmbedSupport(data.pins))
  .catch((error) => {
    console.warn('[browser-sidebar] Wake-time embed bypass re-sync failed:', error);
  });

chrome.runtime.onInstalled.addListener(async () => {
  await browserSidebarInitializeStorage();
  const data = await browserSidebarGetStorageData();
  await browserSidebarSyncEmbedSupport(data.pins);
});

chrome.runtime.onStartup.addListener(async () => {
  const data = await browserSidebarGetStorageData();
  await browserSidebarSyncEmbedSupport(data.pins);
});

// --- Toolbar icon: show/hide sidebar ---

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id || !isInjectableUrl(tab.url)) {
    return;
  }

  const stored = await chrome.storage.sync.get(['sidebarHidden']);
  const hidden = !Boolean(stored.sidebarHidden);
  await chrome.storage.sync.set({ sidebarHidden: hidden });

  try {
    await chrome.tabs.sendMessage(tab.id, { action: 'setSidebarHidden', hidden });
  } catch {
    // Content script not loaded yet — inject and retry on next toggle.
    try {
      const sidebarScript = chrome.runtime.getManifest().content_scripts?.[0]?.js?.[0];
      if (!sidebarScript) {
        return;
      }

      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: [sidebarScript]
      });
    } catch {
      // Tab may have navigated or become restricted before injection.
    }
  }

  await broadcastToAllTabs({ action: 'setSidebarHidden', hidden });
});

// --- Panel-frame failure forwarding ---

/** Is this URL's host (ignoring `www.`) one of the pinned sites? */
async function browserSidebarIsPinnedHost(url: string): Promise<boolean> {
  const hostname = new URL(url).hostname.replace(/^www\./, '');
  const { pins } = (await chrome.storage.sync.get('pins')) as { pins?: Pin[] };
  return browserSidebarGetPinHostnames(pins ?? []).includes(hostname);
}

chrome.webRequest.onErrorOccurred.addListener((details) => {
  if (details.type !== 'sub_frame') {
    return;
  }

  // Forward real net failures (ERR_BLOCKED_BY_RESPONSE, ERR_CONNECTION_*)
  // to the content script. A blocked frame is indistinguishable from a
  // committed cross-origin document to the in-page verification code
  // (SecurityError on location, no contentDocument either way) — this is
  // the only reliable blocked-frame signal.
  void (async () => {
    try {
      if (typeof details.tabId !== 'number' || details.tabId < 0) {
        return;
      }
      // A panel frame can also be blocked on a host that is not pinned: a
      // pinned site's "Log in" navigates the frame to its auth domain (e.g.
      // chatgpt.com -> auth.openai.com), whose framing headers are not
      // stripped. Forward header blocks on direct children of the page too;
      // the sidebar matches them to its own frames by frameId.
      const isPinnedHost = await browserSidebarIsPinnedHost(details.url);
      const isBlockedTopLevelChild =
        details.parentFrameId === 0 && /ERR_BLOCKED_BY_(RESPONSE|CSP)/.test(details.error);
      if (!isPinnedHost && !isBlockedTopLevelChild) {
        return;
      }
      await chrome.tabs.sendMessage(details.tabId, {
        action: 'embedSubFrameFailed',
        url: details.url,
        error: details.error,
        frameId: details.frameId
      });
    } catch {
      // No content script in that tab — nothing to notify.
    }
  })();
},
{ urls: ['<all_urls>'] });

// Some sign-in providers refuse a framed request with an ordinary error page
// instead of a framing block (accounts.google.com serves "403. That's an
// error."), so onErrorOccurred never fires. Forward HTTP errors on non-pinned
// direct children of the page; the sidebar acts only when the frameId is one
// of its own panel frames. Pinned hosts are skipped so their error statuses
// stay with the existing embed verification.
chrome.webRequest.onCompleted.addListener((details) => {
  if (details.parentFrameId !== 0 || details.statusCode < 400 || details.tabId < 0) {
    return;
  }
  void (async () => {
    try {
      if (await browserSidebarIsPinnedHost(details.url)) {
        return;
      }
      await chrome.tabs.sendMessage(details.tabId, {
        action: 'embedSubFrameFailed',
        url: details.url,
        error: `HTTP ${details.statusCode}`,
        frameId: details.frameId
      });
    } catch {
      // No content script in that tab — nothing to notify.
    }
  })();
},
{ urls: ['<all_urls>'], types: ['sub_frame'] });

// --- Runtime message handlers ---

// Push zoom changes to the tab's content script so the sidebar can keep its
// counter-scale in sync while the user Ctrl+/-zooms the page.
chrome.tabs.onZoomChange.addListener((change) => {
  void chrome.tabs
    .sendMessage(change.tabId, { action: 'pageZoomChanged', zoom: change.newZoomFactor })
    .catch(() => {
      // Tab gone or no listener — nothing to do.
    });
});

/**
 * Message protocol (content script / options page -> background). Handlers
 * that answer asynchronously return true to keep `sendResponse` alive.
 *
 *   openTab                     open a URL in a new tab
 *   shouldMountSidebar          is the sender tab in a normal window (not a popup)?
 *   saveLastActivePin           persist the last clicked pin id
 *   broadcastPinsUpdated        fan out pins/settings to all tabs, re-sync embed support
 *   getZoomFactor               report the sender tab's browser zoom
 *   repairEmbedPartition        user/auto-invoked SW + cache wipe (see below)
 *   ensureEmbedRules            gate: DNR rules are installed before panel navigation
 *   shouldGuardScroll           frameScrollGuard: is this frame a pinned origin?
 *   shouldReportAudio           frameAudio: is this frame a pinned origin?
 *   shouldManageServiceWorkers  frameDiagnostics: is this frame a pinned origin?
 *   panelFrameBooted            frameDiagnostics boot signal, forwarded to the tab
 *   getStorageData / resetStorage
 *
 * Background -> tab messages: setSidebarHidden, pinsUpdated, pageZoomChanged,
 * embedSubFrameFailed, panelFrameBooted.
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'openTab' && message.url) {
    // Open beside the tab the panel lives in (same window, next position)
    // rather than at the end of whichever window was focused last.
    const sourceTab = sender.tab;
    chrome.tabs.create({
      url: message.url,
      active: true,
      windowId: sourceTab?.windowId,
      index: sourceTab ? sourceTab.index + 1 : undefined,
      openerTabId: sourceTab?.id
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === 'saveLastActivePin' && message.pinId) {
    void browserSidebarSaveLastActivePinId(message.pinId).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.action === 'broadcastPinsUpdated') {
    const nextPins = message.pins as Pin[];
    void broadcastToAllTabs({
      action: 'pinsUpdated',
      pins: nextPins,
      settings: message.settings as Settings
    })
      .then(() => browserSidebarSyncEmbedSupport(nextPins))
      .then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.action === 'shouldMountSidebar') {
    // Only normal browser windows get the sidebar — not window.open() popups
    // (OAuth / "Sign in with Google" dialogs), app or devtools windows.
    // Content scripts can't see the window type, so the background checks it.
    const windowId = sender.tab?.windowId;
    if (typeof windowId !== 'number') {
      sendResponse({ ok: false });
      return false;
    }
    void chrome.windows
      .get(windowId)
      .then((win) => sendResponse({ ok: win.type === 'normal' }))
      .catch(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.action === 'getZoomFactor') {
    // Content scripts can't call chrome.tabs.*; the background reports the
    // sender tab's browser-zoom factor so the sidebar can counter-scale.
    const tabId = sender.tab?.id;
    if (typeof tabId !== 'number') {
      sendResponse({ ok: false, zoom: 1 });
      return false;
    }
    void chrome.tabs
      .getZoom(tabId)
      .then((zoom) => sendResponse({ ok: true, zoom }))
      .catch(() => sendResponse({ ok: false, zoom: 1 }));
    return true;
  }

  if (message.action === 'repairEmbedPartition') {
    // One-click repair for partitioned-service-worker embed poisoning
    // (x.com "refused to connect"): a pinned site's SW registered in the
    // (host-site, site) third-party storage partition serves panel
    // navigations from cache with X-Frame-Options intact — DNR and
    // webRequest never see those responses, so header stripping can't
    // reach them. Only the FULL browsingData.remove (no origins filter —
    // the origins-scoped call leaves partitioned SWs in place) heals the
    // poisoned partition. Cost: it clears every site's SWs, so the sidebar
    // runs it at most once per panel open (with a cooldown) or on the
    // user's Repair & retry click.
    void (async () => {
      try {
        console.warn('[browser-sidebar] Repair: clearing all service workers + cache...');
        await chrome.browsingData.remove({}, { serviceWorkers: true, cache: true });
        console.warn('[browser-sidebar] Repair: clear complete.');
        sendResponse({ ok: true });
      } catch (error) {
        console.error('[browser-sidebar] Repair failed:', error);
        sendResponse({ ok: false, error: String(error) });
      }
    })();
    return true;
  }

  if (message.action === 'ensureEmbedRules') {
    // Panel navigation gate: the content script awaits this response before
    // pointing the panel iframe at a pinned site, so the sub_frame request
    // can never beat the DNR session rules out of a just-woken worker.
    void (async () => {
      try {
        const data = await browserSidebarGetStorageData();
        const signature = computePinUrlSignature(data.pins);

        if (signature === browserSidebarEmbedSyncSignature) {
          // Fast path: rules live for the whole browser session, the cookie
          // watcher covers rotation — skip the redundant per-open re-sync.
          sendResponse({ ok: true });
          return;
        }

        await browserSidebarSyncEmbedSupport(data.pins);
        sendResponse({ ok: true });
      } catch (error) {
        console.error('[browser-sidebar] ensureEmbedRules failed:', error);
        sendResponse({ ok: false, error: String(error) });
      }
    })();
    return true;
  }

  if (
    message.action === 'shouldGuardScroll' ||
    message.action === 'shouldReportAudio' ||
    message.action === 'shouldManageServiceWorkers'
  ) {
    // Gates for the scripts that run in every sub-frame on every site. Only
    // pinned-origin frames (the panel's embeds) get their behaviour, so
    // unrelated iframes on normal pages are left alone:
    //  - shouldGuardScroll (frameScrollGuard.ts): overscroll containment, so
    //    scrolling inside the panel never chains to the host page.
    //  - shouldReportAudio (frameAudio.ts): audio state posted to the parent.
    //  - shouldManageServiceWorkers (frameDiagnostics.ts): boot signal and
    //    removal of partitioned service workers that would serve panel
    //    navigations from cache with X-Frame-Options intact.
    void browserSidebarSenderOriginIsPinned(sender).then((isPinned) =>
      sendResponse({ ok: isPinned })
    );
    return true;
  }

  if (message.action === 'panelFrameBooted' && typeof message.url === 'string') {
    // A pinned-origin sub-frame's scripts started running — proof that the
    // frame COMMITTED a real document (not an XFO/partition-SW error page,
    // which never executes scripts). Forwarded to the tab so the sidebar's
    // verification can use it: the parent-side view of a blocked frame and
    // a committed cross-origin document is identical otherwise.
    if (sender.tab && typeof sender.frameId === 'number' && sender.frameId > 0) {
      const tabId = sender.tab.id;
      if (typeof tabId === 'number') {
        void Promise.resolve(
          chrome.tabs.sendMessage(tabId, {
            action: 'panelFrameBooted',
            url: message.url,
            frameId: sender.frameId
          })
        ).catch(() => {});
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === 'getStorageData') {
    void browserSidebarGetStorageData().then((data) => sendResponse(data));
    return true;
  }

  if (message.action === 'resetStorage') {
    void browserSidebarResetStorageToDefaults()
      .then((data) =>
        broadcastToAllTabs({ action: 'pinsUpdated', pins: data.pins, settings: data.settings })
          .then(() => browserSidebarSyncEmbedSupport(data.pins))
          .then(() => data)
      )
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }

  return false;
});

// --- Helpers ---

/** Does the frame that sent this message have a pinned-site origin? */
async function browserSidebarSenderOriginIsPinned(
  sender: chrome.runtime.MessageSender
): Promise<boolean> {
  try {
    const frameUrl = sender.url ?? sender.origin;
    if (!frameUrl) {
      return false;
    }
    const frameOrigin = new URL(frameUrl).origin;
    const stored = (await chrome.storage.sync.get('pins')) as { pins?: Pin[] };
    return (stored.pins ?? []).some((pin) => getUrlOrigin(pin.url) === frameOrigin);
  } catch {
    return false;
  }
}

/** Returns true for standard web pages where content scripts can run. */
function isInjectableUrl(url: string | undefined): boolean {
  if (!url) {
    return false;
  }

  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** Sends a message to every injectable tab, ignoring tabs without the content script. */
async function broadcastToAllTabs(message: Record<string, unknown>): Promise<void> {
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map(async (tab) => {
      if (!tab.id || !isInjectableUrl(tab.url)) {
        return;
      }

      try {
        await chrome.tabs.sendMessage(tab.id, message);
      } catch {
        // Tab may not have content script loaded yet.
      }
    })
  );
}

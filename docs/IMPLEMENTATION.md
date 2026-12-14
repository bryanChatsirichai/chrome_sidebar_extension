# browser-sidebar: Implementation Guide

For engineers changing the extension. Read sections 1–3 first, then the section for the area you're touching. Most of the non-obvious code is explained in [6. Embed pipeline](#6-embed-pipeline) and [8. Race conditions](#8-race-conditions).

1. [Overview](#1-overview)
2. [Rules you must not break](#2-rules-you-must-not-break)
3. [Architecture](#3-architecture)
4. [Data, storage and permissions](#4-data-storage-and-permissions)
5. [Sidebar UI](#5-sidebar-ui)
6. [Embed pipeline](#6-embed-pipeline)
7. [Message protocol](#7-message-protocol)
8. [Race conditions](#8-race-conditions)
9. [Limitations](#9-limitations)
10. [Extending the codebase](#10-extending-the-codebase)
11. [Debugging and testing](#11-debugging-and-testing)
12. [Known issues](#12-known-issues)

---

## 1. Overview

A **Chrome Manifest V3 extension** that injects a sidebar into every `http(s)` page of a normal browser window:

- a **48px icon strip** on the left (or, with `settings.side = 'right'`, the right) window edge, which shifts the page away from it;
- a **panel** (300–1000px, default 600) that **overlays** the page and shows the clicked pin in an `<iframe>`;
- an **in-panel fallback** (**Open in new tab** / **Repair & retry**) when a site can't be embedded;
- **inline settings**: theme, sidebar position, pins, panel width, reset.

**Why an iframe?** Native browser sidebars use real top-level browsing contexts, where `X-Frame-Options` and CSP `frame-ancestors` don't apply. Extensions can't create one beside a page, so the panel is an iframe: exactly the context sites like X, Instagram and Discord block. **Most of this codebase exists to undo those blocks for pinned domains only, and to detect reliably when that fails.**

---

## 2. Rules you must not break

Each rule guards against a real failure. The linked section explains why.

| Rule | Breaks if ignored |
|------|-------------------|
| Keep `main.tsx` as `content_scripts[0]` in the manifest | Toolbar re-injection loads the wrong script (§3) |
| Send every content-side message through `browserSidebarSafeSendMessage` | One throw after an extension reload kills the sidebar (§5.9) |
| Mirror any state read by a listener or timer into a ref (`panelOpenRef`, `pinsRef`, …) | Listeners read stale state |
| Never reorder the warm-frame array; never hide frames with `display: none` | DOM moves reload the iframe; `display: none` freezes it (§5.5) |
| Call `refreshFixedElementShift()` only on explicit state changes | Full sweeps on mutations fight site JS, e.g. on github.com (§5.3) |
| Gate every subframe content script on a background `should*` origin check | It would act inside every iframe on the web (§3) |
| Read the theme through `resolveThemeId` | Old values (`dark`, `gx-red`) render unstyled (§4) |
| Keep partition repair rate-limited and user-visible | It wipes **all sites'** service workers and cache (§6, layer 4) |
| Keep header stripping and cookie relaxation scoped to pinned domains | Both weaken site security browser-wide (§6) |
| Bump `version` in `manifest.json`, not `package.json` | The release ZIP and Chrome read only the manifest ([RELEASE.md](RELEASE.md)) |

---

## 3. Architecture

```mermaid
flowchart TB
  subgraph pages [Top frame of every http/https tab]
    MAIN[content/main.tsx] --> SA[SidebarApp.tsx + components]
    SA --> SU[sidebarUtils.ts]
    SA --> FS[fixedShift.ts]
    SA --> RG[runtimeGuard.ts]
    MAIN --> KI[keyboardIsolation.ts]
  end
  subgraph frames [Every subframe]
    FSG[frameScrollGuard.ts]
    FD[frameDiagnostics.ts]
    FA[frameAudio.ts]
  end
  subgraph sw [background.ts service worker]
    BG[Message router + webRequest failure forwarding] --> EB[lib/embed-bypass.ts]
    BG --> CA[lib/cookie-auth.ts]
    BG --> ST[lib/storage.ts]
  end
  POP[Options page: popup/PopupApp.tsx]

  MAIN -->|shouldMountSidebar| BG
  SA <-->|messages, section 7| BG
  FSG & FD & FA -->|should* origin checks| BG
  FD -->|panelFrameBooted| BG
  FA -.->|window.postMessage| SA
  POP -->|getStorageData / broadcastPinsUpdated / resetStorage| BG
```

**Stack:** TypeScript (strict), React 19, SCSS, Vite 5 + `@crxjs/vite-plugin` (bundles every entry `manifest.json` references). The sidebar renders inside a **closed shadow root** with its stylesheet inlined (`?inline`). Vite keeps class names unscoped (`generateScopedName: '[local]'`) so the shadow-DOM markup matches the SCSS selectors.

### Source layout

| Path | Role |
|------|------|
| `manifest.json` | MV3 config. **Source of truth for the version** |
| `src/background.ts` | Service worker: message router, embed-support sync, toolbar toggle, zoom relay, partition repair, `webRequest` failure forwarding |
| **Top-frame content script** | |
| `src/content/main.tsx` | Entry: mount check, page-shift CSS, `#browser-sidebar-host` + closed shadow root, React mount |
| `src/content/SidebarApp.tsx` | Root component; owns all sidebar state (panel, warm frames, verification, pins, theme, resize, zoom, audio) |
| `src/content/components/` | `IconStrip`, `AppPanel`, `SettingsPanel` (presentational; form state lives in `SidebarApp`) |
| `src/content/sidebarUtils.ts` | Host-page side: layout classes, CSS variables, zoom compensation, initial storage load |
| `src/content/fixedShift.ts` | Moves viewport-anchored page elements clear of the strip |
| `src/content/keyboardIsolation.ts` | Stops page shortcuts from swallowing sidebar input |
| `src/content/runtimeGuard.ts` | Extension-context invalidation guards |
| `src/content/sidebar.module.scss` | Shadow-DOM styles and theme tokens |
| `src/content/page-shift.module.scss` | Global page styles: `html` margin, `--browser-sidebar-shift`, transitions |
| **Subframe content scripts** | |
| `src/content/frameScrollGuard.ts` | Scroll isolation for pinned embeds |
| `src/content/frameDiagnostics.ts` | Boot signal, partitioned-SW cleanup |
| `src/content/frameAudio.ts` | Reports audible/silent to the parent for the audio badge |
| **Shared library** (`src/lib/`) | |
| `types.ts`, `defaults.ts`, `themes.ts` | Types, layout limits + default pins/settings, theme ids |
| `storage.ts` | `chrome.storage.sync` helpers, first-install seeding, reset |
| `pin-utils.ts` | URL parsing, icon resolution, pin signature, current-page defaults, `reindexPins` |
| `embed-bypass.ts`, `cookie-auth.ts` | Embed pipeline layers 1–3 (§6) |
| **Other** | |
| `src/popup/*` | Full-page **options page** (`options_ui`). Despite the name there is no toolbar popup: the toolbar icon toggles the sidebar |
| `icons/icon{16,32,48,128}.png` | Extension and toolbar icons |
| `icons/apps/*` | Pin SVGs, web-accessible so the content script can load them |
| `tests/e2e/*` | Ad-hoc Playwright scripts (§11) |
| `.github/workflows/` | `release.yml` ([RELEASE.md](RELEASE.md)); `pr-review.yml` ([GITHUB-RULES.md](GITHUB-RULES.md)) |

### Content-script entries

| Script | Frames | Run at |
|--------|--------|--------|
| `main.tsx` | top only (and self-guards `window.top !== window.self`) | `document_start` |
| `frameScrollGuard.ts` | all | `document_idle` |
| `frameDiagnostics.ts` | all | `document_start` |
| `frameAudio.ts` | all; acts only in direct children of the top frame | `document_start` |

**The subframe scripts run in every iframe on every page.** Each asks the background whether its origin is pinned (`browserSidebarSenderOriginIsPinned`, exact-origin match) before doing anything visible.

---

## 4. Data, storage and permissions

```ts
interface Pin {
  id: string;       // "discord", or "custom-<timestamp>" for user pins
  name: string;     // ≤ 32 chars (form maxLength)
  url: string;      // normalized absolute URL
  iconUrl: string;  // "icons/apps/x.svg" (extension-relative), absolute http(s), or ""
  order: number;    // 0..n-1, kept contiguous by reindexPins()
}

interface Settings {
  panelWidth: number; // 300–1000, default 600
  theme: ThemeId;     // 'crimson' | 'ultraviolet' | 'rose-quartz' | 'ocean' | 'toxic' | 'light'
  side: SidebarSide;  // 'left' (default) | 'right'; missing on older installs, read as left
}
```

All keys live in **`chrome.storage.sync`**, so they follow the user across devices: `pins`, `settings`, `lastActivePinId` (written, never effectively read; §12), `sidebarHidden`.

- **Panel-open state is per-tab React state** and is never persisted. Session storage is unused; the worker only deletes the stale keys `gxPanelOpen` / `gxPanelPinId` at start.
- **Defaults** (`lib/defaults.ts`): pins for Messenger, Instagram, X, Reddit, Discord, ChatGPT, Claude; `STRIP_WIDTH` 48; panel 300 / 1000 / 600; `IFRAME_LOAD_TIMEOUT_MS` 15000.
- **Defaults are seeded only on first install** (no `pins` key) or by **Reset to defaults**. Existing users never receive new default pins.
- **Side:** anything but `'right'` (including a missing value) is treated as left.
- **Theme:** `resolveThemeId()` maps any unknown stored value, including the old `dark` and `gx-red`, to `crimson`.

### Permissions

| Permission | Used for |
|------------|----------|
| `storage` | The keys above |
| `scripting` | Injecting the sidebar on toolbar click into a tab that lacks it |
| `tabs` | `openTab`, broadcasts, `getZoom` / `onZoomChange` |
| `windows` | Only `normal` windows get a sidebar (`shouldMountSidebar`) |
| `cookies` | SameSite relaxation (§6, layer 3) |
| `declarativeNetRequestWithHostAccess` | Header stripping and `Sec-Fetch-*` rewrite (§6, layers 1–2) |
| `webRequest` | Forwarding `sub_frame` failures |
| `browsingData` | Partition repair (§6, layer 4) |
| `host_permissions: <all_urls>` | Content scripts everywhere; required by DNR, cookies and `webRequest` |

---

## 5. Sidebar UI

### 5.1 Mounting (`main.tsx`)

1. Bail out in iframes, or if `#browser-sidebar-host` already exists (toolbar re-injection).
2. In parallel, ask `shouldMountSidebar` and load storage. The background answers `false` for non-`normal` windows (OAuth popups, app and devtools windows). **No answer means mount** (fail-open).
3. Re-check for the host (it may have appeared during the round trip), inject page-shift CSS, attach a **closed** shadow root to `#browser-sidebar-host` on `<html>`, render `SidebarApp`.

```
.sidebar-root[data-theme]     (.side-right, .hidden, .resizing)
├── .reload-notice            extension context died (§5.9)
├── IconStrip                 pin buttons, .pin-audio-badge, gear
├── AppPanel (.open)          overlays the page
│   ├── .panel-header         title, refresh, close
│   └── .panel-body           .loading-view, .panel-iframe ×N, .fallback-view, .resize-handle
└── SettingsPanel (.open)     theme grid, position, pin list, current-page card, add/edit form, width, reset
```

`SidebarApp.tsx` is split into labelled sections: warm frames → timers and iframe inspection → embed verification → panel open/close/preload → strip and iframe events → settings and pins → resize → effects.

### 5.2 Themes and sidebar position

Each preset is a `[data-theme='<id>']` block of CSS custom properties in `sidebar.module.scss`; Crimson is the base and also applies with no `data-theme`. **Every colour resolves to a theme token**, so switching is one attribute change. `themes.ts` holds only ids and names; each settings swatch carries its own `data-theme` to preview real colours. **Sidebar position** (`settings.side`) adds `.side-right` to the root: `row-reverse` puts the strip on the right edge and the panels to its left, with borders, the active-pin marker and the resize handle mirrored. The page side is handled by `browser-sidebar-right` (§5.3).

Both settings go through `changeSettings()` → `saveAndBroadcast()` (§5.10), so every tab follows. The options page has neither picker but preserves the stored values.

### 5.3 Page layout and fixed-element shift

**The panel overlays the page; only the strip shifts it.** `applyLayoutClasses()` sets one class on `<html>` (styles in `page-shift.module.scss`):

| Class | When | Shift |
|-------|------|-------|
| `browser-sidebar-strip-visible` | strip only | strip width |
| `browser-sidebar-open` | panel or settings open | strip width |
| `browser-sidebar-hidden` | hidden via toolbar | `0` |
| `browser-sidebar-right` (extra) | `settings.side === 'right'` | moves the shift from `margin-left` to `margin-right` |
| `browser-sidebar-resizing` (extra) | live width gesture | disables the 0.2s transitions |

`--browser-sidebar-strip-width` / `--browser-sidebar-panel-width` are written on both `documentElement` and the sidebar root, because both sides of the shadow boundary read them.

The page margin doesn't move viewport-anchored elements (`position: fixed`, or `absolute` against the initial containing block, e.g. YouTube's `ytd-app`). `fixedShift.ts` handles those:

- Elements whose left edge is under the strip get `translate: var(--browser-sidebar-shift)` (the standalone property, so the site's `transform` is untouched); full-viewport-width bars also get a reduced `width`. Originals are saved for release; descendants of a managed element are skipped.
- **Right-docked** (`html.browser-sidebar-right`, page shift via `margin-right`): mirrored. Elements whose right edge (measured against `clientWidth`, i.e. left of the page scrollbar, where the strip also sits) is under the strip get `translate: calc(shift * -1)`; full-width bars only get the reduced `width`.
- **Only `translate` is transitioned.** A width transition breaks site-managed bars' own measure/set loops.
- **Sweep strategy:** `refreshFixedElementShift()` does a full release-and-reapply and runs **only on explicit state changes** (layout class flip, committed width, zoom). DOM mutations go through a `MutationObserver` debounced 250ms that updates incrementally.

### 5.4 Zoom compensation and resize

**Zoom.** Ctrl +/- would scale the in-page sidebar, so it is counter-scaled to stay a constant physical size. The zoom comes from the background (`getZoomFactor` at mount, `pageZoomChanged` on change), since content scripts can't call `chrome.tabs`. `setSidebarZoomFactor()` applies `scale(1/zoom)` to `.sidebar-root` and sets the page-side strip width to `48 / zoom` CSS px. At 100% the transform is removed entirely, because a transform creates a containing block for fixed children. `transform-origin` (stylesheet) is the docked edge's top corner, so a right-docked root stays flush right when scaled.

**Resize** (handle drag and settings slider share one design):

- **Pointer capture** on the handle, not document listeners: cross-origin iframes swallow document mouse events.
- **The iframe is width-locked during the gesture** (and `pointer-events: none`), so the embed reflows **once, on release**. Per-frame reflow made heavy embeds such as chatgpt.com jank and crash.
- Live updates write only the CSS variable, rAF-throttled; React state is untouched. Pointer deltas are multiplied by the zoom factor, and negated when right-docked (the handle is on the panel's left edge).
- **`commitPanelWidth()` runs once at gesture end**: React state, storage, `broadcastPinsUpdated`.
- A `storage.onChanged` listener applies width changes from elsewhere, ignored while a local gesture is live (`widthGestureActiveRef`).

### 5.5 Warm frames (instant switching)

Up to **`WARM_FRAME_LIMIT` (4)** panel iframes stay mounted; each is a live renderer process, so the cap is deliberate.

- One iframe per pin, keyed `` `${pinId}:${src}:${nav}` `` (`warmFrameKey`). Bumping `nav` remounts a pristine frame.
- **The array is insertion-stable**: moving an iframe in the DOM destroys its browsing context. LRU uses `lastUsed`; the active pin is never evicted.
- **Inactive frames use `opacity: 0; pointer-events: none`, never `display: none`**, which would freeze rAF and stall background loads.
- **Preload** after a 150ms hover or on pointer-down; a preload never evicts and is skipped when the cache is full.
- Frames are dropped on pin delete or URL change, embed failure, refresh, and LRU eviction.

### 5.6 Audio badge

`frameAudio.ts` (pinned-origin frames that are direct children of the top frame) watches `<audio>`/`<video>` with capture-phase media listeners and posts `{ type: 'browser-sidebar:frame-audio', audible }` to the parent.

- **Audible** = connected, playing, unmuted, volume > 0. Silence is reported after 1.5s, so track gaps don't flicker. While audible it re-checks every 2s, because removing a playing element fires no event the window sees.
- **`postMessage`, not the background**, so `SidebarApp` can match `event.source` to an iframe's `contentWindow`. That identifies the exact pin even when two pins share an origin.
- State is keyed by `warmFrameKey` (a remounted frame drops its badge). The badge shows only on **non-active** pins.

### 5.7 Input isolation

- **Keyboard:** a capture-phase document listener (registered at `document_start`) stops key events aimed at sidebar form fields; a bubble-phase stop on the host keeps sidebar key events from reaching page listeners.
- **Wheel, sidebar → page:** a non-passive wheel listener on `.sidebar-root` calls `preventDefault()` except over `.icon-strip` / `.settings-body`, which contain overscroll via CSS.
- **Wheel, embed → page:** wheel events in a cross-origin iframe never reach the parent, so `frameScrollGuard.ts` sets `overscroll-behavior: contain` inside pinned frames.

### 5.8 Panel animation and dismissal

`.app-panel` animates `width` (open 0.22s, close 0.18s; none under `prefers-reduced-motion`). **Header and body keep the full panel width and are clipped**, a curtain reveal; tracking the animated width would re-lay out the embed every frame. When right-docked, `align-items: flex-end` keeps the contents anchored to the strip side. While closing, `AppPanel` keeps the last frame visible (`closingPinId`).

The panel or settings closes on: the same pin again, ✕, the gear (swaps to settings), a click anywhere on the page (capture-phase document listener), **leaving the tab** (`visibilitychange`), and **Open in new tab**. Closing settings by any path discards a half-filled form.

### 5.9 Runtime guard

After an extension reload, content scripts in open tabs are orphaned and every `chrome.runtime.*` / `chrome.storage.*` call throws.

- `browserSidebarRuntimeAlive()` checks `chrome.runtime?.id` (undefined, no throw, once invalidated).
- `browserSidebarSafeSendMessage()` never throws; `undefined` means "no answer".
- `resolveIconUrl()` caches and fails soft, so icons keep rendering.
- A 5s interval shows **"Extension reloaded — refresh this page"**. The UI keeps rendering; only messaging is dead.

### 5.10 User flows

**Click a pin** (`handlePinClick`): close settings → if it's the open pin, `closePanel()` (warm frames stay mounted) → else set active pin, `saveLastActivePin`, open the panel and call `openPanelForPin`.

**`openPanelForPin`:**

1. Reset per-open guards (failure flag, auto-repair budget, verify generation, fallback).
2. **Warm fast path:** frame mounted with the same URL, `ready`, **and proven to run scripts** (boot signal, or same origin as the page) → show instantly. A `ready` frame without proof is re-verified, because blocked error pages also fire `onLoad`.
3. **Loading in background:** show the spinner, restart verification and the timeout.
4. **Cold open:** `await ensureEmbedRules`, bump `nav`, clear the origin's boot signal, mount, arm the 15s timeout.

Panel iframes use `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"`. **`allow-same-origin` is required**: it keeps the real origin, so cookies, SW cleanup and verification work. **Refresh** evicts the frame and takes the cold path.

**Fallback actions:** **Open in new tab** opens the URL next to the source tab (`index + 1`, `openerTabId`) and closes the panel. **Repair & retry** runs `repairEmbedPartition`, evicts the frame and cold-opens.

**Settings:** theme, sidebar position, **Pin current page** (one click from `getCurrentPagePinDefaults()`, rejects duplicate URLs) or **Edit before adding**, **+ Add website** (manual form, no duplicate check), edit/delete, drag-to-reorder (strip too), width slider, reset. **Every change goes through `saveAndBroadcast()`**: a sync-storage write, then `broadcastPinsUpdated`, which pushes `pinsUpdated` to all tabs and re-syncs embed support. The options page offers the same except theme, position and pin-current-page.

**Toolbar icon:** toggles `sidebarHidden`, messages the clicked tab, then broadcasts to all tabs. A tab without the content script gets `content_scripts[0]` injected. Non-`http(s)` tabs are skipped.

---

## 6. Embed pipeline

Each layer targets a different kind of block. Layers 1–3 run in the background.

| Layer | Problem | Mechanism |
|-------|---------|-----------|
| 1 | Framing response headers | DNR rule 1 strips them |
| 2 | Server-side detection via fetch metadata | DNR rule 2 rewrites `Sec-Fetch-*` |
| 3 | Session cookies not sent to a third-party frame | Re-write cookies `SameSite=None` |
| 4 | Partitioned service worker serves cached XFO | In-frame SW unregister + global repair |
| 5 | Anything left: JS frame-busting, off-site sign-in | Runtime verification → fallback view |

### Layer 1: response-header stripping

Chrome enforces framing headers before any script runs, so they must be removed from the response. A DNR session rule for `sub_frame` requests to pinned hostnames (`www.` stripped; `requestDomains` matches subdomains) **removes** `X-Frame-Options`, `Content-Security-Policy`, `Content-Security-Policy-Report-Only`, `X-Content-Security-Policy`, `Cross-Origin-Embedder-Policy`, and **sets** `Cross-Origin-Resource-Policy: cross-origin` (needed when the host page enforces COEP).

**Only pinned hosts are covered.** A redirect to another domain (chatgpt.com → auth.openai.com) keeps its headers; see layer 5.

### Layer 2: fetch-metadata spoofing

Meta (messenger.com) answers `Sec-Fetch-Dest: iframe` with "Your Request Couldn't be Processed". Rule 2 makes the request look like a typed address-bar visit (`document` / `navigate` / `none` / `?1`, no `Referer`). It is committed in a **separate `updateSessionRules` call** so a rejected rewrite can't take rule 1 down.

**When rules sync** (`browserSidebarSyncEmbedSupport`, rules then cookies; idempotent): `onInstalled`, `onStartup`, `broadcastPinsUpdated`, `resetStorage`, `ensureEmbedRules` on signature change, and **at the top level of every worker wake**. Session rules die with the browser session, and Chrome skips `onStartup` on crash-restore.

### Layer 3: cookie/session reuse (`cookie-auth.ts`)

The panel is third-party, so `SameSite=Lax`/`Strict`/unspecified cookies aren't sent and signed-in sites show a login page. The cookie jar is browser-wide, so re-writing the cookies lets the frame reuse the normal session:

- `browserSidebarRelaxPinnedSiteCookies()` re-writes every **Secure** pinned-domain cookie as `no_restriction`, preserving domain/host-only and session/persistent. Non-Secure cookies are skipped.
- A `cookies.onChanged` watcher, registered synchronously at worker top level, re-relaxes cookies that sites re-issue. Its own writes are `no_restriction` and ignored, so it can't loop.

> **Security cost:** this weakens CSRF protection for pinned sites **browser-wide**, not just in the panel. Keep it scoped to pinned domains.

### Layer 4: service-worker partition defense

A pinned site's SW in the **(host-site, site) storage partition** can answer panel navigations **from cache with `X-Frame-Options` intact**; DNR and `webRequest` never see it. This is the x.com "refused to connect" failure.

- **In-frame:** `frameDiagnostics.ts` unregisters the partition's SWs immediately, every 3s, and on `pagehide`. It only helps after a successful load, since blocked frames run no scripts.
- **Repair** (`repairEmbedPartition`): `browsingData.remove({}, { serviceWorkers: true, cache: true })`. **It must be unfiltered**: the origin-scoped variant leaves partitioned SWs in place. **So it clears every site's SWs and cache**, and is limited to **once per panel-open automatically, with a 30s global cooldown** (`AUTO_REPAIR_COOLDOWN_MS`), plus the manual **Repair & retry**.

### Layer 5: runtime verification (`SidebarApp.tsx`)

**Core problem:** from the parent, a blocked frame and a committed cross-origin document look identical (SecurityError on `location`, no `contentDocument`). **The discriminator is the boot signal:** a committed pinned-origin document runs `frameDiagnostics.ts`, which sends `panelFrameBooted`; the background relays it with the `frameId`; the sidebar records the origin (`bootedOriginsRef`) and `frameId → origin` (`panelFrameOriginsRef`). Boot signals are cleared before every fresh navigation. Each verification chain carries a **generation number**, bumped on open, close or failure, which cancels stale timers.

| Check | Detail |
|-------|--------|
| Load timeout | 15s → `handleEmbedFailure` |
| `about:blank` stall poll | every 250ms; **never fails on its own** (failing misclassified slow commits such as chatgpt.com) |
| Boot-signal grace | cross-origin: up to 2s (polled every 100ms) for the boot signal, else "blocked at commit" |
| Error-page match | readable frames only: `chrome-error:` URL, or body ≤ 250 chars matching `EMBED_BLOCKED_PATTERN` |
| Network failure | `embedSubFrameFailed` from the background (below) |
| Post-success watchdog | 4s at 500ms: catches late error pages |

The background forwards `embedSubFrameFailed { url, error, frameId }` from:

- `onErrorOccurred` (`sub_frame`): a pinned host, **or** a direct child of the page failing with `ERR_BLOCKED_BY_RESPONSE`/`ERR_BLOCKED_BY_CSP`;
- `onCompleted`: a direct child of the page, status ≥ 400, **non-pinned** host (e.g. accounts.google.com's "403. That's an error.").

| Handler | Trigger | Auto-repair |
|---------|---------|-------------|
| `handleEmbedFailure` | any check above, or a failure on the active pin's origin | yes (layer 4 budget) |
| `handleOffSiteBlocked` | a **non-pinned** failure whose `frameId` booted the active pin's origin: the site navigated to a sign-in page that refuses framing | no: the pinned site itself embeds fine |

**The `frameId` match prevents an unrelated iframe on the host page from triggering the fallback.** Both handlers evict the frame and show the fallback view.

### Rule gating (`ensureEmbedRules`)

A just-woken worker may still be installing rules when the panel navigates, so **every cold navigation awaits `ensureEmbedRules`**. If messaging fails, navigation proceeds and the 15s net still applies. Both sides skip work when `computePinUrlSignature(pins)` (the sorted pinned-URL list) is unchanged: the background answers immediately if it already synced that signature this worker lifetime, and the content script skips the message for 60s after a successful assert (`EMBED_RULES_CACHE_TTL_MS`).

---

## 7. Message protocol

`chrome.runtime.sendMessage` / `chrome.tabs.sendMessage` with an `action` field. Async handlers return `true` and call `sendResponse` later. Frame audio is the only exception (`window.postMessage`, §5.6).

**To the background**

| Action | From | Purpose |
|--------|------|---------|
| `shouldMountSidebar` | `main.tsx` | Is the sender tab in a `normal` window? |
| `openTab` | sidebar | Open a URL next to the sender tab |
| `saveLastActivePin` | sidebar | Persist `lastActivePinId` |
| `broadcastPinsUpdated` | sidebar, options | Push `pinsUpdated` to all tabs, re-sync embed support |
| `getStorageData` | options | Load pins/settings with defaults |
| `resetStorage` | sidebar, options | Restore defaults, broadcast, re-sync |
| `getZoomFactor` | sidebar | Sender tab's zoom |
| `ensureEmbedRules` | sidebar | Navigation gate (§6) |
| `repairEmbedPartition` | sidebar | Global SW + cache wipe |
| `shouldGuardScroll` / `shouldReportAudio` / `shouldManageServiceWorkers` | frame scripts | Is this frame a pinned origin? |
| `panelFrameBooted` | `frameDiagnostics` | Boot signal, relayed to the tab with `frameId` |

**To the sidebar** (`SidebarApp` message effect)

| Action | Source | Purpose |
|--------|--------|---------|
| `pinsUpdated` | broadcast, reset | Replace pins/settings; drop warm frames for deleted/edited pins; close the panel if its pin is gone |
| `setSidebarHidden` | toolbar | Show/hide the strip |
| `pageZoomChanged` | `tabs.onZoomChange` | Update zoom compensation |
| `panelFrameBooted` | relay | Record a booted origin and `frameId` |
| `embedSubFrameFailed` | `webRequest` | Network or HTTP embed failure |

**Adding an action:** handle it in `background.ts` `onMessage` (return `true` if async), send it with `browserSidebarSafeSendMessage` or handle it in the `SidebarApp` listener, then update these tables and the protocol comment above the background `onMessage`.

---

## 8. Race conditions

| Problem | Mitigation |
|---------|------------|
| Several failure signals for one load | `embedFailureHandledRef`, reset per open |
| Stale verify / watchdog timers | Verify generation bumped on open, close, failure |
| Cross-origin frame mistaken for failure | Boot signal + 2s grace |
| Retry inheriting a stale success | Boot signals cleared before each navigation / preload |
| Warm `ready` frame that was an error page | Instant reuse requires boot proof |
| Network block invisible in-page | `embedSubFrameFailed` from `webRequest` |
| Unrelated page iframe triggering fallback | Off-site failures need a matching booted `frameId` |
| Navigation racing a cold worker's rules | Wake-time re-sync + `ensureEmbedRules` gate |
| SW-wipe storm | One auto-repair per open + 30s cooldown |
| Warm frame moved in the DOM (= reload) | Insertion-stable array, LRU via `lastUsed` |
| External width change during a drag | `widthGestureActiveRef` gate |
| Resize fight with site JS | Full shift sweeps only on state changes; observer disconnected during sweeps |
| Stuck audio badge after frame replacement | Badge keyed by `warmFrameKey`, pruned on unmount |
| Preload timer after unmount | Cleared in an unmount effect |
| Double mount | Host checked before and after the async mount check |
| Extension reload orphaning scripts | `runtimeGuard.ts` + reload notice |

---

## 9. Limitations

**These follow from the iframe approach. Don't try to "fix" them without an architectural change.**

1. The panel overlays the page; the viewport is never actually narrower.
2. JS / server-side anti-framing (mainly Google/Microsoft OAuth) can't be undone by header rewriting. These pages land on the fallback view by design.
3. Blocking third-party cookies defeats layer 3; localStorage/IndexedDB stay partitioned, so some sites keep asking to sign in.
4. Partitioned SW caches can poison embeds beyond the header rules' reach; the only fix is global.
5. Content scripts don't run on `chrome://`, the Web Store, etc.
6. New default pins reach existing installs only via **Reset to defaults**.
7. Fixed-element shift doesn't reach site shadow roots or same-origin iframes; an element the site restyles while managed keeps a stale override until the next state change.
8. Audio detection misses Web Audio, detached `new Audio()` elements and media in shadow roots.

---

## 10. Extending the codebase

| Task | How |
|------|-----|
| Add a default pin | Append to `DEFAULT_PINS` in `lib/defaults.ts`, add an SVG under `icons/apps/`. Existing installs get it only via reset |
| Add a setting | Field in `Settings` (`lib/types.ts`) + default in `DEFAULT_SETTINGS` (storage reads merge defaults under stored values, so older installs get it). Persist via `changeSettings()` in `SidebarApp`; add the control to `SettingsPanel` |
| Add a theme | `{ id, name }` in `THEME_PRESETS` + a `[data-theme='<id>']` block in `sidebar.module.scss`. Use tokens, never literal colours |
| Strip another header | Add to `HEADERS_TO_STRIP` in `lib/embed-bypass.ts`. Keep it conservative: it applies to every pinned domain |
| Change layout sizes | `BROWSER_SIDEBAR_DEFAULTS`; both width sliders read the min/max. The SCSS files hold fallback values for the CSS variables |
| Touch the page | Go through `sidebarUtils.ts`; call `refreshFixedElementShift()` after anything that changes the shift |
| Add a subframe script | Gate it on a `should*` origin check (§2) |
| Add a message | §7 |

---

## 11. Debugging and testing

### Logs

Only warnings and errors are logged, all prefixed `[browser-sidebar]`:

| Console | What appears |
|---------|--------------|
| Service worker (extension card → **Service worker**) | Rule/cookie sync failures, repair, `ensureEmbedRules failed` |
| Tab | `Embed failure:` (pin + reason), `Auto-repairing embed partition`, `Panel frame left the pinned site and was blocked`, `ensureEmbedRules failed`, `Repair failed` |

Reload the extension after manifest or permission changes; open tabs show the reload notice until refreshed.

### A site won't embed

1. **Tab DevTools → Network** (panel requests appear there): did the frame request fire, and does its response still carry `X-Frame-Options` / CSP `frame-ancestors`? A response served by a service worker with those headers intact means a poisoned SW partition: **Repair & retry**.
2. **Did the frame redirect to another domain?** Rules only cover pinned hostnames. `Panel frame left the pinned site and was blocked` is the expected off-site case.
3. **`Embed failure:` reason.** `no frame boot signal` means the frame never ran scripts within 2s (blocked at commit, or JS/server-side anti-framing); the fallback is correct.
4. Fallback instantly on a working site: check `EMBED_BLOCKED_PATTERN` isn't matching real page text.

### Manual test checklist

**CI runs only `typecheck` and `build`.** Run these before a release:

| Scenario | Expected |
|----------|----------|
| Click a default pin | Panel animates open and loads the site |
| OAuth page as a pin, or sign in inside an embed | Fallback; **Open in new tab** opens beside the tab and closes the panel |
| X after repeated opens | "Refused to connect" triggers one auto-repair; **Repair & retry** heals |
| Same pin again / click page / switch tabs | Panel closes, no empty flash |
| Hover a pin 150ms then click; reopen a recent pin | Instant, no reload |
| Audio in a pin, then switch pins | Badge on the first pin; clears ~1.5s after it stops |
| Scroll an embed past its end | Page doesn't scroll |
| Drag resize / slider | Smooth; embed reflows once; other tabs follow |
| Change theme | All tabs switch; options-page save keeps it |
| Sidebar position → Right | Strip on the right edge, panel opens leftward, drag-resize grows leftward; page scrollbar stays usable; all tabs follow |
| Ctrl +/- | Sidebar keeps its physical size |
| Pin current page | Added with title + favicon |
| Close settings mid-form | Form empty on reopen |
| Toolbar click | Strip hides/shows on all tabs; margin resets |
| "Sign in with Google" popup | No sidebar in the popup |
| Reload the extension with tabs open | Reload notice |

### E2E scripts

`tests/e2e/` holds ad-hoc Playwright scripts that load `dist/` into Playwright's Chromium:

| Script | Checks |
|--------|--------|
| `verify-run.cjs` | Page and fixed-element shift (`test.html`) |
| `scrolltest-run.cjs` | Scroll isolation (`scroll.html`) |
| `dragtest.cjs` | Strip drag-to-reorder |
| `zoomtest.cjs` | Zoom compensation |
| `yt-diagnostic.cjs` | YouTube layout |
| `probe.js` | Layout on live sites (YouTube, ChatGPT, X, GitHub, Reddit) |

To run one:

1. `npm run build`
2. `npm install --no-save playwright-core`, then `npx playwright-core install chromium`. They load the extension with `--load-extension`, which branded Chrome builds ignore, so use Playwright's Chromium.
3. Edit the hardcoded macOS `DIST` and profile paths at the top of the script.
4. `node tests/e2e/<script>`

**They are not in `package.json` or CI**, and none cover themes, sidebar position or the audio badge.

---

## 12. Known issues

Not fixed; listed so they aren't rediscovered.

| Item | Where | Notes |
|------|-------|-------|
| `lastActivePinId` never effectively read | `saveLastActivePin`, `handleReset` | A sync write per pin click; the one read is immediately cleared by `closePanel()` |
| `package.json` version stays 0.1.0 | root | Only the manifest version is used; see [RELEASE.md](RELEASE.md) |
| No `LICENSE` file | root | README declares MIT |
| E2E scripts hardcode macOS paths | `tests/e2e/*` | `DIST` and profile paths at the top of each script |
| `frameDiagnostics.ts` name is outdated | `src/content/` | It now only sends the boot signal and clears service workers. Renaming means updating the manifest and these docs |
| 7 unreferenced pin icons | `icons/apps/` | `example`, `spotify`, `telegram`, `twitch`, `whatsapp`, `youtube`, `youtube-music` ship in the ZIP; usable by typing e.g. `icons/apps/spotify.svg` as an icon URL |

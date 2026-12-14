# browser-sidebar

[![Release](https://img.shields.io/github/v/release/bryanChatsirichai/chrome_operaGX_sidebar_extension?label=download)](https://github.com/bryanChatsirichai/chrome_operaGX_sidebar_extension/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](#license)

A Chrome extension that adds a sidebar to every website: a slim icon strip on the left (or right) edge, and a panel that opens your pinned web apps (Messenger, Discord, ChatGPT, or any site) beside the page you're on.

## Features

- **Embeds sites that normally refuse it**, such as X, Instagram, Messenger, ChatGPT and Claude, signed in with your normal browser session.
- **Instant switching:** the four most recent apps stay loaded, and hovering an icon preloads it.
- **Audio badge** on an app playing sound in the background.
- **Left or right side:** dock the sidebar to either window edge; the panel opens toward the page.
- **Resizable panel**, width synced across tabs.
- **Stays out of the way:** the page shifts clear of the strip, scrolling an app never scrolls the page, and the sidebar ignores page zoom.
- **One-click pinning** of the current page; edit, reorder and delete in settings.
- **Six themes:** Crimson (default), Ultraviolet, Rose Quartz, Ocean, Toxic, Light.
- **Synced** pins and settings across your Chrome profile.

## Install

1. Download **browser-sidebar-vX.Y.Z.zip** from [Releases](https://github.com/bryanChatsirichai/chrome_operaGX_sidebar_extension/releases/latest) and **extract it** (Chrome can't load the ZIP).
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select **the folder that directly contains `manifest.json`**.
4. Visit any website; the strip appears on the left edge.

**To update:** extract the new ZIP over the old folder, click **Reload** on the extension card, then refresh open tabs. Pins and settings are kept.

## Usage

| To… | Do this |
|-----|---------|
| Open / close an app | Click its icon. The panel also closes on ✕, a click on the page, or switching tabs |
| Refresh an app | Refresh button in the panel header |
| Resize the panel | Drag its outer edge (the one facing the page), or the slider in settings |
| Hide / show the sidebar on all tabs | Click the extension's toolbar icon |
| Move the sidebar to the right edge | **Settings → Sidebar position → Right** |
| Pin the page you're on | **Settings → Pin current page** |
| Add, edit (✎), delete (✕) or reorder pins | In settings; drag icons in the strip or the list to reorder |
| Change theme or panel width | In settings |
| Start over | **Settings → Reset to defaults** (replaces your pins) |

Settings open from the gear at the bottom of the strip. The options page (right-click the toolbar icon → **Options**) manages pins and width only.

## Troubleshooting

| Problem | Fix |
|---------|-----|
| "This page can't be shown in the panel" | The site refuses embedding, which is expected for most sign-in pages. Use **Open in new tab**, or try **Repair & retry** |
| A pin shows "refused to connect" | **Repair & retry**. **Note:** it clears service workers and cache for *all* sites, not just this one |
| The panel keeps asking you to sign in | Allow third-party cookies in Chrome's settings |
| No sidebar on a page | Chrome blocks extensions on `chrome://` pages and the Web Store. Popup windows (e.g. "Sign in with Google") get no sidebar by design |
| "Extension reloaded — refresh this page" | Refresh the tab (shown after an update or reload) |
| New default pins missing after an update | Defaults apply only to new installs. **Settings → Reset to defaults** adds them, but **replaces your pins** |
| "Manifest file is missing or unreadable" | Wrong folder: pick the one that directly contains `manifest.json` |

## How it works and limitations

Extensions can't add a real browser sidebar, so each app runs in an embedded frame. Many sites block framing, and **the extension removes those blocks only for sites you've pinned**.

- **The panel overlays the page** rather than shrinking it.
- **Some pages can't be embedded**, mostly Google and Microsoft sign-in. They offer **Open in new tab**.
- **Chrome only, installed in Developer mode**; it isn't on the Chrome Web Store.
- **Unusual page layouts** may not shift perfectly around the strip.

Technical design: [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md).

## Development

Requires **Node.js 20+**.

```bash
npm install
npm run dev        # rebuild dist/ on change
npm run build      # production build to dist/
npm run typecheck  # tsc --noEmit
```

Load `dist/` with **Load unpacked**, and click **Reload** on the extension card after each rebuild. **There is no automated test suite**; see the [manual checklist](docs/IMPLEMENTATION.md#manual-test-checklist).

| Doc | Read it to… |
|-----|-------------|
| [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) | Change the code: architecture, embed pipeline, messages, debugging |
| [docs/RELEASE.md](docs/RELEASE.md) | Publish a release |
| [docs/GITHUB-RULES.md](docs/GITHUB-RULES.md) | Configure who can push, merge and tag |

## License

MIT

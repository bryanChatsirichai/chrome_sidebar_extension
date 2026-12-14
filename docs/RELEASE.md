# Publishing a release

Users install from a ZIP on [GitHub Releases](https://github.com/bryanChatsirichai/chrome_operaGX_sidebar_extension/releases). **Pushing a `v*` tag builds and publishes it**; `dist/` and ZIPs are never committed.

> **Key points**
> - **Bump `version` in `manifest.json` before tagging.** CI names the ZIP from the manifest and does **not** check it against the tag: tag `v0.2.9` with manifest `0.2.8` ships `browser-sidebar-v0.2.8.zip`. `package.json`'s version is unused.
> - **The tagged commit must be on `main`**, or the workflow fails.
> - **CI runs no tests**, only typecheck and build. Run the [manual checklist](IMPLEMENTATION.md#manual-test-checklist) first.

## Publish a new version

1. On a branch, bump `"version"` in `manifest.json` (e.g. `0.2.9`) and merge to `main` via PR.
2. Tag the merged commit and push the tag:
   ```bash
   git checkout main && git pull
   git tag v0.2.9
   git push origin v0.2.9
   ```
3. Watch **Build and release extension** in the **Actions** tab (about a minute).
4. Check [Releases](https://github.com/bryanChatsirichai/chrome_operaGX_sidebar_extension/releases) for `browser-sidebar-v0.2.9.zip`.

Link users to `…/releases/latest`. ZIP names are versioned, so there is no stable `/latest/download/<file>` URL.

## What CI does

[`.github/workflows/release.yml`](../.github/workflows/release.yml), on every pushed `v*` tag:

1. Fails unless the tagged commit is on `origin/main`.
2. `npm ci`, `npm run typecheck`, `npm run build` on Node 20.
3. Zips the **contents** of `dist/` (so `manifest.json` is at the ZIP root) as `browser-sidebar-v<manifest version>.zip`.
4. Creates or updates the Release for the tag, attaches the ZIP (overwriting an existing one), and generates release notes.

**One-time setup:** allow Actions (**Settings → Actions → General**); no secrets are needed (`GITHUB_TOKEN` with `contents: write`). Import the tag ruleset so only the owner can push `v*` tags ([GITHUB-RULES.md](GITHUB-RULES.md)).

## Rebuilding an existing version

Pushing to `main` rebuilds nothing, and **Re-run** in Actions rebuilds the **old** tagged commit. **Prefer a patch bump** (`0.2.9` → `0.2.10`): no tag rewriting, and users can tell builds apart.

To keep the same version, move the tag (owner only):

```bash
git tag -d v0.2.9
git push origin :refs/tags/v0.2.9
git tag v0.2.9          # on the new commit on main
git push origin v0.2.9
```

The release ZIP is replaced, so earlier downloaders have a different build under the same version.

## Troubleshooting

| Problem | Cause / fix |
|---------|-------------|
| Workflow didn't run | The tag must start with `v` and be pushed; pushing commits alone doesn't trigger it |
| "Release tags must point to a commit on main" | Merge to `main` first, then tag the merged commit |
| No ZIP on the release | Typecheck or build failed; read the Actions log |
| ZIP has the wrong version | `manifest.json` wasn't bumped; bump it and move the tag |
| Tag push rejected | Only the owner can create/move/delete `v*` tags |

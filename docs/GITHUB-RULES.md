# GitHub repository access rules

Who can push, merge and tag. The rules live in `.github/rulesets/*.json`.

> **Key points**
> - **GitHub does not apply ruleset files automatically.** Import each under **Settings → Rules → Rulesets → New ruleset → Import a ruleset**, review it, and set enforcement to **Active**.
> - Patterns need full ref paths (`refs/heads/main`, `refs/tags/v*`); a bare `v*` fails import.
> - **This is a single-maintainer setup:** only the owner (user ID `89973472`) can push branches, merge, or tag. Grant collaborators **Write** at most; **Maintain** / **Admin** can edit or bypass rulesets.

## Effective policy

| Action | Who |
|--------|-----|
| Create, push to, or delete any branch | Owner only |
| Merge into `main` | Owner only (1 code-owner approval required; the owner bypasses it) |
| Create, move, or delete `v*` tags (these trigger releases) | Owner only |
| Contribute | Fork and open a PR; the owner merges |
| Download the extension | Anyone (GitHub Releases) |

## The rulesets

| File | Target | Rules |
|------|--------|-------|
| `main-branch.json` | `refs/heads/main` | `pull_request` (1 approval, code-owner review, stale approvals dismissed; merge/squash/rebase allowed); `update` (only bypass actors, which includes merging); `non_fast_forward`; `deletion` |
| `all-branches.json` | every branch (`~ALL`) | `creation`, `update`, `deletion` |
| `release-tags.json` | `refs/tags/v*` | `creation`, `update`, `deletion`, `non_fast_forward`. Also bypassed by the Repository Admin role |

The code owner for every path is `@bryanChatsirichai` (`.github/CODEOWNERS`).

**To open the repo to collaborators:** delete `all-branches.json` and remove the `update` rule from `main-branch.json`. The PR + code-owner rule then gates `main` on its own.

**To verify**, from a non-owner account with Write access, each of these should be rejected:

```bash
git push origin some-branch
git push origin main
git tag v9.9.9 && git push origin v9.9.9
```

## PR review workflow

`.github/workflows/pr-review.yml` posts LLM reviews on same-repo PRs (fork PRs are skipped) by calling the reusable workflow in `bryanChatsirichai/github_agentic_pr_reviewer`. It runs on PR open/update, or manually as a smoke test (**Run workflow**, available once the file is on `main`).

- **Off by default:** it runs only when the Actions variable `PR_REVIEW_ENABLED` is `on`.
- Requires the `LLM_API_KEY` secret and two variables: `LLM_MODEL` (e.g. `gpt-6-luna`) and `LLM_PROVIDER_OR_URL` (`openai` | `anthropic` | `google_genai`, or the `https://` address of an OpenAI-compatible API). The `LOG_LEVEL` variable is optional.
- **The `@main` ref pins only the workflow YAML.** The reviewer code that receives the API key is checked out at `main`, so it always tracks that repository's latest commit.

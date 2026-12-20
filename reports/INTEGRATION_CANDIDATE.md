# Integration candidate — PR #102 base + Camera/Lens branch subset

Date: 2026-12-20 · Branch `arena/7270e3f7-crush-x` · **0 protected merges performed**

This report answers one question with evidence: *what from the other production
branches can be combined with the shared runtime today, and what breaks when you
try the rest.*

## 1. What the branches actually are (measured, not assumed)

| Name in the task | Ref | Tip | Verdict |
|---|---|---|---|
| Editor X + Avatar (PR #102) | `arena/2ae4757b-crush-x` | `cce0d585` | **Already our integration base.** Every production tree used this round was extracted from it. |
| Camera / Lens X | `arena/1c02b365-crush-x` | `b2a84024` | 300 commits ahead of `main`, 603 changed files. **Predominantly Unity lens engine + `operating-system/` backend** (Postgres advice store, trusted receipts, rate limiter). Only *one* web file differs: `horizontal-swipe-navigation.js`. |
| Avatar X | `arena/c3f3d5fa-crush-x` | — | **Does not exist on the remote.** `git ls-remote` finds no such branch and no branch matching /avatar/. The Avatar ecosystem lives in PR #102. |
| AURA-X R169 | `arena/6aa2b27f-crush-x` | `f1e82963` | GitHub compares it to `main` as **0 commits ahead, 0 files** — its content is already merged (#100). There is no unmerged R169 work on that branch to integrate. |

Two of the four branch references in the task therefore point at work that is
already in `main`/PR #102. That is worth stating plainly instead of inventing an
integration.

## 2. Candidate A — take the whole Camera/Lens branch delta

`/tmp/candidate` = PR #102 tree + all 45 files changed by PR #99, then
`migrate-modules` (9 rules) and `install-runtime`.

**Result: 13/14 production browser suites.**
`horizontal-nav-browser.cjs` fails: `[data-advanced-comments] missing on Reel 1`.

Two distinct causes, both real:

1. PR #99's `horizontal-swipe-navigation.js` is an **older navigation module**
   (256 lines, camera/gallery flow) that predates PR #102's Reels rail.
2. PR #99 also carries its **own copies of the tests**, including a
   `horizontal-nav-browser.cjs` that asserts `[data-advanced-comments]` — an
   attribute PR #102's `social-advanced.js` no longer renders (it renders
   `[data-rq-comments]` from `app-improvements.js`).

Taking a branch's tests along with its source is how a stale assertion gets
mistaken for an app regression. It is also why the suites are run per candidate
rather than trusted from the branch's CI badge.

## 3. Candidate B — take the orthogonal subset

`/tmp/candidate2` = PR #102 tree + 42 files from PR #99, excluding
`horizontal-swipe-navigation.js`, `tests/horizontal-nav-browser.cjs`,
`tests/test_unity_source.py`; then migration + install.

**Result: 14/14 production browser suites** and **20/20 real-browser + visual
tests** against that tree (`CRUSHX_PROD_TREE=/tmp/candidate2`).

| Evidence | Path |
|---|---|
| Candidate A suites (13/14, with the failure text) | `artifacts/browser/browser-suites-candidate.json` |
| Candidate B suites (14/14) | `artifacts/browser/browser-suites-candidate2.json` |
| Baseline suites on the integrated tree (14/14) | `artifacts/browser/browser-suites.json` |
| Branch facts | `artifacts/reconciliation/named-branches.json` |

So: the Unity lens engine and the `operating-system/` backend hardening from the
Camera/Lens branch can be combined with the shared runtime **without touching the
web app**, and that combination is green. The web-side navigation module cannot,
until someone reconciles it with PR #102's Reels rail behaviour — that is a design
decision, not a merge conflict.

## 4. What was deliberately not done

- **No merges.** `mergesPerformed: 0` in `artifacts/reconciliation/named-branches.json`.
  Camera/Lens and Avatar are protected domains; combining them requires written
  authorisation, and the task forbids protected merges without it.
- **No lens catalogue changes.** Nothing here publishes lenses; unqualified lenses
  remain unlisted, as before.
- **No gate changes.** `production_qualified`, `execution_authorized` and
  `auto_promote` stay `false`.
- **No claim of R169 integration.** The branch named for it is behind `main`.

## 5. Reproduce

```bash
git fetch --depth=1 origin refs/heads/arena/1c02b365-crush-x:refs/remotes/origin/arena/1c02b365-crush-x
gh api "repos/mounnishant1/Crush.X/pulls/99/files?per_page=100" --paginate -q '.[].filename' > /tmp/pr99-files.txt

# Candidate B
rm -rf /tmp/candidate2 && mkdir -p /tmp/candidate2
git archive refs/remotes/origin/pr102 | tar -x -C /tmp/candidate2
while read -r f; do case "$f" in horizontal-swipe-navigation.js|tests/*) continue;; esac
  mkdir -p "/tmp/candidate2/$(dirname "$f")"
  git show "refs/remotes/origin/arena/1c02b365-crush-x:$f" > "/tmp/candidate2/$f"
done < /tmp/pr99-files.txt
node tools/migrate-modules.mjs --target /tmp/candidate2
node tools/install-runtime.mjs --target /tmp/candidate2
node tools/browser/run-suites.mjs --target /tmp/candidate2
CRUSHX_PROD_TREE=/tmp/candidate2 npm run test:browser
```

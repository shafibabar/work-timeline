# Work Timeline

A single web page that shows the activity on a GitHub Project as a timeline.

- **Top bar:** choose a project; see how many issues are in each status.
- **Left:** the project's issues as a tree (parent issues with their sub-issues), with search and filters.
- **Right, Timeline tab:** everything that happened on the selected issue and its sub-issues, in order and grouped into phases (Planning, Build, Evals, Review, Merged): status changes, comments, decisions, branches, pull requests, commits, merges, Claude prompts and interruptions. Each entry carries a label you can filter on.
- **Right, Evals tab:** each eval run with its result, per-case scores, cost, and the steps taken before and after it.

There is no server. The page runs in your browser and reads GitHub directly. This repository holds only the page's code; it contains none of your project data.

## Using it

1. Open the page.
2. Follow the link on the first screen to create a GitHub access token. It needs two permissions, `repo` and `read:project`, which the link pre-selects. Use a classic token: GitHub's newer fine-grained tokens are not known to read projects owned by a personal account.
3. Paste the token into the page.

The token is kept in your browser's storage for this page and is sent only to `api.github.com`. The page is built so that nothing else can receive it: it loads no outside scripts, fonts or images, and its security policy allows network requests to GitHub's API only. "Forget token" removes the token and the saved copy of your board from the browser.

The first load of a large board takes about a minute (GitHub hands the items over 100 at a time). After that the board opens instantly from a saved copy and refreshes itself when the copy is more than 15 minutes old. "Refresh" fetches everything again.

## What the page recognises in issue comments

The page labels a comment by its bold first line. Anything else is shown as a plain comment.

| First line starts with | Shown as |
|---|---|
| `**Eval run N: PASS`, `FAIL`, `INVALID` or `started` | Eval run |
| `**Decision (`, `**Decisions (`, `**Approved (`, `**Go (` | Decision |
| `**Rebuild finished`, `**Evals authored`, `**Run N diagnosis`, `**Fix applied`, `**Decision applied`, `**Eval changes after freeze`, `**Discovery`, `**Synthesis`, or a heading containing `check-in` | Work record |
| `**Claude prompt**` | Prompt |
| `**Interruption**` | Interruption |

An eval-run comment may also carry exact results in a hidden block, which the page prefers over the visible text:

```
<!-- work-timeline:eval {"verdict":"PASS","passed":3,"total":3,"delta":0.56,"cost":3.49,
  "started":"2026-01-02T13:40:00Z","finished":"2026-01-02T14:00:00Z","by":"subagent","skill":"my-skill",
  "cases":[{"name":"lean","with":1.0,"without":0.0,"pass":true}],
  "milestones":[{"at":"2026-01-02T13:40:00Z","text":"Run started"}]} -->
```

To add a new convention, add a row to `RULES` in `js/classify.js`.

## Recording Claude prompts and interruptions

GitHub does not know what you typed into Claude Code, so a small hook posts each prompt as a comment on the issue you are working on. See [hooks/install.md](hooks/install.md).

## Known limits

- Prompts and interruptions are recorded only from the day the hook is installed.
- GitHub does not record when a branch was created; a branch appears on the timeline when its pull request is opened.
- Pull requests are attached to an issue when they close it or when their branch is named `issue-<number>-…`.
- Draft items on a board (not yet real issues) are not shown.

## Development

No build step and no dependencies.

```
node --test tests/core.test.mjs    # page logic
node tests/smoke.mjs               # opens the real page in headless Chrome with invented data
bash tests/log-prompt.test.sh      # the hook, with a pretend gh
python3 -m http.server 8000        # then open http://localhost:8000
```

The Nunito font in `fonts/` is licensed under the SIL Open Font License (`fonts/OFL.txt`).

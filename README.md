# Work Timeline

A single web page that shows the activity on a GitHub Project as a timeline.

- **Top bar:** choose a project; see how many issues are in each status.
- **Left:** the project's issues as a tree (parent issues with their sub-issues), with search and filters.
- **Right, Timeline tab:** everything that happened on the selected issue and its sub-issues, in order and grouped into phases (Planning, Build, Evals, Review, Merged): status changes, comments, decisions, branches, pull requests, commits, merges, Claude prompts, interruptions and sub-agents. Each entry carries a label you can filter on.
- **Cost:** the Timeline tab shows the total cost of the work in dollars and how it splits between the main session, sub-agents and eval runs. The Sub-agents tab shows each sub-agent's cost.
- **Right, Evals tab:** each eval run with its result, per-case scores, cost, and the steps taken before and after it.
- **Right, Sub-agents tab:** each sub-agent Claude started while working on the issue, with the brief it was given, the steps it ran, the result it returned, and how long it took.

There is no server. The page runs in your browser and reads GitHub directly. This repository holds only the page's code; it contains none of your project data.

## Using it

1. Open the page.
2. Follow the link on the first screen to create a GitHub access token. It needs two permissions, `repo` and `read:project`, which the link pre-selects. Use a classic token: GitHub's newer fine-grained tokens are not known to read projects owned by a personal account.
3. Paste the token into the page.

The token is kept in your browser's storage for this page and is sent only to `api.github.com`. The page is built so that nothing else can receive it: it loads no outside scripts, fonts or images, and its security policy allows network requests to GitHub's API only. "Forget token" removes the token and the saved copy of your board from the browser.

The first load of a large board takes about a minute (GitHub hands the items over 100 at a time). After that the board opens instantly from a saved copy and refreshes itself when the copy is more than 15 minutes old. "Refresh board" fetches everything again.

"Refresh this issue", above the timeline, fetches only the selected issue (and its sub-issues, when they are included). It brings the Timeline, Evals and Sub-agents tabs up to date, along with that issue's title, state and status, in a few seconds. It does not find issues added to the board since the last board refresh; use "Refresh board" for that.

## What the page recognises in issue comments

The page labels a comment by its bold first line. Anything else is shown as a plain comment.

| First line starts with | Shown as |
|---|---|
| `**Eval run N: PASS`, `FAIL`, `INVALID` or `started` | Eval run |
| `**Decision (`, `**Decisions (`, `**Approved (`, `**Go (` | Decision |
| `**Rebuild finished`, `**Evals authored`, `**Run N diagnosis`, `**Fix applied`, `**Decision applied`, `**Eval changes after freeze`, `**Discovery`, `**Synthesis`, or a heading containing `check-in` | Work record |
| `**Claude prompt**` | Prompt |
| `**Interruption**` | Interruption |
| `**Sub-agent started:` or `**Sub-agent finished:` followed by the agent type | Sub-agent |
| `**Claude session usage**` | Usage |

An eval-run comment may also carry exact results in a hidden block, which the page prefers over the visible text:

```
<!-- work-timeline:eval {"verdict":"PASS","passed":3,"total":3,"delta":0.56,"cost":3.49,
  "started":"2026-01-02T13:40:00Z","finished":"2026-01-02T14:00:00Z","by":"subagent","skill":"my-skill",
  "cases":[{"name":"lean","with":1.0,"without":0.0,"pass":true}],
  "milestones":[{"at":"2026-01-02T13:40:00Z","text":"Run started"}]} -->
```

A sub-agent's two comments (started, finished) share an `id` in a hidden block and are shown as one timeline entry, placed where the sub-agent started. The finished comment carries the detail the Sub-agents tab shows:

```
<!-- work-timeline:subagent {"id":"a1b2c3","type":"Explore","status":"finished","description":"Find the widget tests",
  "started":"2026-01-02T11:10:02Z","finished":"2026-01-02T11:11:40Z","model":"…","out_tokens":420,
  "brief":"Find every test that covers the widget.",
  "steps":[{"at":"2026-01-02T11:10:05Z","tool":"Grep","text":"widget"}],"steps_dropped":0,
  "result":"Two test files cover it."} -->
```

A sub-agent's finished comment also carries `"cost"` (dollars) and `"tokens"`. A session-usage comment carries the main session's running cost in a `work-timeline:usage` block; the hook edits that one comment as the session goes on.

To add a new convention, add a row to `RULES` in `js/classify.js`.

## How cost is worked out

- **Main session and sub-agents:** the hooks read the token counts Claude Code saves for each response and multiply them by Anthropic's published API prices for the model used, including the cache, fast-mode and long-prompt rules. The price list is `PRICES` in `hooks/wt_common.py`, with the date it was read; update it when prices change. Costs already posted keep the prices of the day they were recorded.
- **Eval runs:** the cost each run reported in its own comment.
- **Total:** the three added together.

These are list prices. On a Claude subscription you are not billed per token, so read the figure as what the work would cost through the API. In two sessions checked, the main-session figure came out about 5% below Claude Code's own session total, because Claude Code makes some background requests that are not saved with the conversation.

## Recording Claude prompts, interruptions and sub-agents

GitHub does not know what you typed into Claude Code or which sub-agents Claude started, so three small hooks post them, and what the work cost, as comments on the issue you are working on. See [hooks/install.md](hooks/install.md).

## Known limits

- Prompts, interruptions and sub-agents are recorded only from the day the hooks are installed.
- A sub-agent's brief, steps and result are recorded when it finishes, not while it runs. One that is stopped early never reports a finish, so it stays on the page as "no end recorded".
- A sub-agent's step is its tool and target (a file, a search pattern, or the command's short description). Commands and tool output are not recorded. At most 150 steps are kept per sub-agent.
- Cost is recorded only from the day the hooks are installed. Earlier sessions and sub-agents show as "not recorded" and are left out of the total, and the page says so under the total.
- A model missing from the price list is named on the page and left out of the total rather than guessed.
- If an eval run is carried out by Claude sessions that themselves run on the issue's branch with the hooks active, its cost could be counted twice (once as the eval's reported cost, once as session usage).
- Each sub-agent adds two comments to the issue. A workflow that starts dozens of sub-agents adds dozens of comments, and GitHub may refuse some if they arrive too quickly; refusals are written to `~/.work-timeline/hook.log`.
- GitHub does not record when a branch was created; a branch appears on the timeline when its pull request is opened.
- Pull requests are attached to an issue when they close it or when their branch is named `issue-<number>-…`.
- Draft items on a board (not yet real issues) are not shown.

## Development

No build step and no dependencies.

```
node --test tests/core.test.mjs    # page logic
node tests/smoke.mjs               # opens the real page in headless Chrome with invented data
bash tests/log-prompt.test.sh      # the prompt hook, with a pretend gh
bash tests/log-subagent.test.sh    # the sub-agent hook, with a pretend gh and invented transcripts
bash tests/log-usage.test.sh       # the session-usage hook, likewise
python3 -m http.server 8000        # then open http://localhost:8000
```

The Nunito font in `fonts/` is licensed under the SIL Open Font License (`fonts/OFL.txt`).

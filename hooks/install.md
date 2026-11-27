# Recording Claude prompts, interruptions, sub-agents and cost

Three Claude Code hooks post what GitHub cannot see as comments on the issue you are working on. The Work Timeline page shows them.

- `log-prompt.py` runs each time you send a prompt. It posts the prompt. If you interrupted Claude since your previous prompt, it posts that first.
- `log-subagent.py` runs each time Claude starts a sub-agent and each time one finishes. It posts a short "started" comment, then a "finished" comment holding the brief the sub-agent was given, the steps it ran, and the result it returned. This covers sub-agents started by workflows and forks too.

- `log-usage.py` runs at the end of each turn. It works out what the main session has cost so far on this issue and keeps one comment per session up to date with the figure: it posts the comment after the first turn and edits it after later ones.

Costs are in dollars at Anthropic's published API prices; the sub-agent hook records each sub-agent's cost the same way. See "How cost is worked out" in the README.

All three act only while you are on a branch named `issue-<number>-…`, and post to that issue. A sub-agent working in its own git worktree posts to the issue of the main checkout's branch.

## What to expect

- **Every prompt you type on an issue branch is published to that issue,** and so are every sub-agent's brief and result. Anyone who can read the issue can read them.
- On any other branch (for example `main`) nothing is recorded.
- A sub-agent's step is recorded as the tool's name and its target: a file path, a search pattern, a web address, or the short description Claude gave a command. The command itself, file contents and tool output are never recorded.
- Token-shaped strings and `password: …` style values are removed before posting. Prompts, briefs and results over 4,000 characters are shortened, and at most 150 steps are kept per sub-agent. This is a safety net, not a guarantee: do not paste secrets into prompts.
- Each sub-agent adds two comments to the issue. Work that starts many sub-agents adds many comments. Each Claude session adds one usage comment, holding token counts, model names and a dollar figure, and nothing you or Claude wrote.
- A sub-agent that is stopped before it finishes posts only its "started" comment.
- The hooks never delay Claude. Posting happens in the background, and a failure is written to `~/.work-timeline/hook.log` instead of being shown.
- They need the `gh` command, logged in with access to the repository.

## Install

Add this to your user-level Claude Code settings file (`settings.json` in your Claude configuration folder), so it applies in every repository. Use the real path to your copy of this repo. Keep the files in `hooks/` together: every hook loads `wt_common.py` from the same folder.

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "python3 /path/to/work-timeline/hooks/log-prompt.py", "timeout": 10 } ] }
    ],
    "SubagentStart": [
      { "hooks": [ { "type": "command", "command": "python3 /path/to/work-timeline/hooks/log-subagent.py", "timeout": 10 } ] }
    ],
    "SubagentStop": [
      { "hooks": [ { "type": "command", "command": "python3 /path/to/work-timeline/hooks/log-subagent.py", "timeout": 10 } ] }
    ],
    "Stop": [
      { "hooks": [ { "type": "command", "command": "python3 /path/to/work-timeline/hooks/log-usage.py", "timeout": 10 } ] }
    ],
    "SessionEnd": [
      { "hooks": [ { "type": "command", "command": "python3 /path/to/work-timeline/hooks/log-usage.py", "timeout": 10 } ] }
    ]
  }
}
```

If the file already has a list for one of these events, add the entry to it rather than replacing the list. Each hook works on its own: leave out the entries for anything you do not want recorded.

## Turn it off

- In one repository: create an empty file named `.work-timeline-off` in the repository's root folder.
- Everywhere, temporarily: set the environment variable `WORK_TIMELINE_OFF=1`.
- Permanently: remove the entries from the settings file.

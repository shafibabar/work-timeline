# Recording Claude prompts and interruptions

`log-prompt.py` is a Claude Code hook. Each time you send a prompt while on a branch named `issue-<number>-…`, it posts the prompt as a comment on that issue. If you interrupted Claude since your previous prompt, it posts that first. The Work Timeline page shows both.

## What to expect

- **Every prompt you type on an issue branch is published to that issue.** Anyone who can read the issue can read your prompts.
- On any other branch (for example `main`) nothing is recorded.
- Token-shaped strings and `password: …` style values are removed before posting, and prompts over 4,000 characters are shortened. This is a safety net, not a guarantee: do not paste secrets into prompts.
- The hook never delays your prompt. Posting happens in the background, and a failure is written to `~/.work-timeline/hook.log` instead of being shown.
- It needs the `gh` command, logged in with access to the repository.

## Install

Add this to your user-level Claude Code settings file (`settings.json` in your Claude configuration folder), so it applies in every repository. Use the real path to your copy of this repo.

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "python3 /path/to/work-timeline/hooks/log-prompt.py", "timeout": 10 } ] }
    ]
  }
}
```

If the file already has a `UserPromptSubmit` list, add the entry to it rather than replacing the list.

## Turn it off

- In one repository: create an empty file named `.work-timeline-off` in the repository's root folder.
- Everywhere, temporarily: set the environment variable `WORK_TIMELINE_OFF=1`.
- Permanently: remove the entry from the settings file.

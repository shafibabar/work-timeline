#!/usr/bin/env python3
"""Claude Code UserPromptSubmit hook: records each prompt, and any interruption before it, as a comment on the GitHub issue being worked on.

The issue is taken from the git branch name (issue-<number>-...). On any other branch nothing is recorded.
The hook never blocks or delays the prompt: it hands the posting to a background process, prints nothing, and always exits 0.

Turn it off for one repo by creating a file named .work-timeline-off in the repo root, or everywhere with WORK_TIMELINE_OFF=1.
"""
import json
import os
import sys
import time

from wt_common import MAX_CHARS, enqueue, redact, run, target

STATE = os.path.join(os.path.expanduser("~/.work-timeline"), "state.json")     # per session: the time of the last interruption already recorded
INTERRUPTED = "[Request interrupted by user"


def prompt_comment(prompt, session, now):
    text = redact(prompt.strip())
    if len(text) > MAX_CHARS:
        text = text[:MAX_CHARS] + f"\n[prompt shortened: {len(prompt.strip()) - MAX_CHARS} more characters not recorded]"
    quoted = "\n".join("> " + line for line in text.splitlines())
    return f"**Claude prompt** ({now})\n\n{quoted}\n\n<!-- work-timeline:prompt session={session} -->"


def interruption_comment(at, session, now):
    return f"**Interruption** ({now})\n\nThe user interrupted Claude's turn at {at}.\n\n<!-- work-timeline:interruption session={session} -->"


def line_text(entry):
    content = (entry.get("message") or {}).get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
    return ""


def new_interruptions(transcript_path, branch, since):
    """Timestamps of interruptions on this branch that are later than `since`."""
    found = []
    try:
        with open(transcript_path, errors="ignore") as f:
            for line in f:
                if INTERRUPTED not in line:
                    continue
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                stamp = entry.get("timestamp", "")
                if entry.get("type") == "user" and entry.get("gitBranch") == branch and stamp > since and line_text(entry).strip().startswith(INTERRUPTED):
                    found.append(stamp)
    except OSError:
        pass
    return found[-5:]


def load_state():
    try:
        with open(STATE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_state(state):
    try:
        os.makedirs(os.path.dirname(STATE), exist_ok=True)
        with open(STATE, "w") as f:
            json.dump(dict(list(state.items())[-200:]), f)
    except OSError:
        pass


def main():
    data = json.load(sys.stdin)
    prompt, cwd = data.get("prompt") or "", data.get("cwd") or os.getcwd()
    if os.environ.get("WORK_TIMELINE_OFF") or not prompt.strip() or prompt.lstrip().startswith("<"):
        return
    where = target(cwd)
    if not where:
        return
    session, short = data.get("session_id") or "unknown", (data.get("session_id") or "unknown")[:8]
    now = time.strftime("%Y-%m-%d %H:%M")
    state = load_state()
    stamps = new_interruptions(data.get("transcript_path") or "", where["branch"], state.get(session, ""))
    if stamps:
        state.pop(session, None)
        state[session] = stamps[-1]
        save_state(state)
    bodies = [interruption_comment(s[:16].replace("T", " ") + " UTC", short, now) for s in stamps] + [prompt_comment(prompt, short, now)]
    enqueue(where["issue"], where["root"], bodies)


if __name__ == "__main__":
    run(main)

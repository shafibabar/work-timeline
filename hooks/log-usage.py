#!/usr/bin/env python3
"""Claude Code Stop and SessionEnd hook: records what the main session has cost so far, as one comment per session on the GitHub issue being worked on.

After each turn it adds up the tokens of the session's own responses made on the issue's branch, prices them at Anthropic's
published API prices (see PRICES in wt_common.py), and writes the running total to the issue. The first turn posts the comment;
later turns edit that same comment, so a session adds one comment however long it runs.

Sub-agents are not included here: each has its own transcript and is costed by log-subagent.py. Token counts and model names
are recorded; nothing Claude or you wrote is.

The issue is taken from the git branch name (issue-<number>-...). On any other branch nothing is recorded.
The hook never blocks or delays Claude: the work happens in a background process, it prints nothing, and always exits 0.

Turn it off for one repo by creating a file named .work-timeline-off in the repo root, or everywhere with WORK_TIMELINE_OFF=1.
"""
import json
import os
import sys
import time

from wt_common import Usage, log, money, run, spawn, target, upsert


def summarise(transcript, branch, session):
    """The session's own usage on this branch. Lines copied in from another session, and sub-agent lines, are left out."""
    usage, first, last = Usage(), "", ""
    try:
        with open(transcript, errors="ignore") as f:
            for line in f:
                if '"assistant"' not in line:
                    continue
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(entry, dict) or entry.get("type") != "assistant" or entry.get("isSidechain") or entry.get("gitBranch") != branch:
                    continue
                if entry.get("sessionId") not in (None, session):
                    continue
                before = usage.responses
                usage.add(entry.get("message") or {})
                if usage.responses > before:
                    first, last = first or entry.get("timestamp") or "", entry.get("timestamp") or last
    except OSError:
        pass
    return {"session": session[:8], "started": first, "updated": last, **usage.record(per_model=True)}


def comment(record, now):
    n, models = record["responses"], ", ".join(sorted(record["models"]))
    cost = f"{money(record['cost'])} at list prices" if not record["unpriced"] else f"{money(record['cost'])} at list prices, not counting {', '.join(record['unpriced'])} (no known price)"
    block = json.dumps({k: v for k, v in record.items() if v not in ("", None, [])}, separators=(",", ":")).replace("<", "\\u003c").replace(">", "\\u003e")
    return (f"**Claude session usage** (to {now})\n\n{cost} · {n} {'response' if n == 1 else 'responses'} · {models}\n\n"
            f"Main session only; sub-agents and eval runs are recorded in their own comments. This comment is updated as the session continues.\n\n"
            f"<!-- work-timeline:usage {block} -->")


def work(job_path):
    """Background half: read the transcript, then post or update the session's comment."""
    try:
        with open(job_path) as f:
            job = json.load(f)
        record = summarise(job["transcript"], job["branch"], job["session"])
        if record["responses"]:
            upsert(job["issue"], job["cwd"], f"usage:{job['session']}:{job['issue']}", comment(record, (record["updated"][:16].replace("T", " ") + " UTC") if record["updated"] else time.strftime("%Y-%m-%d %H:%M")))
    except Exception as e:  # never let a failure surface in the user's session
        log(f"usage failed: {e}")
    finally:
        try:
            os.remove(job_path)
        except OSError:
            pass


def main():
    data = json.load(sys.stdin)
    transcript, cwd = data.get("transcript_path") or "", data.get("cwd") or os.getcwd()
    if os.environ.get("WORK_TIMELINE_OFF") or not transcript or data.get("hook_event_name") not in ("Stop", "SessionEnd"):
        return
    where = target(cwd)
    if not where:
        return
    spawn({"issue": where["issue"], "cwd": where["root"], "branch": where["branch"], "transcript": transcript, "session": data.get("session_id") or "unknown"}, os.path.abspath(__file__), work)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--post":
        work(sys.argv[2])
        sys.exit(0)
    run(main)

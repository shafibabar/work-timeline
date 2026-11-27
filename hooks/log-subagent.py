#!/usr/bin/env python3
"""Claude Code SubagentStart and SubagentStop hook: records each sub-agent as comments on the GitHub issue being worked on.

Start posts a short "started" comment. Stop posts the full record: the brief the sub-agent was given, one line per step it
ran, the result it returned, and how long it took. The record is read from the sub-agent's own transcript file.

A step is recorded as the tool's name and its target (a file path, a search pattern, or the command's short description).
The command itself, file contents and tool output are never recorded.

The issue is taken from the git branch name (issue-<number>-...). On any other branch nothing is recorded.
The hook never blocks or delays Claude: it hands the posting to a background process, prints nothing, and always exits 0.

Turn it off for one repo by creating a file named .work-timeline-off in the repo root, or everywhere with WORK_TIMELINE_OFF=1.
"""
import calendar
import json
import os
import sys
import time

from wt_common import MAX_CHARS, Usage, enqueue, money, redact, run, target

MAX_STEPS = 150          # steps kept per sub-agent
MAX_STEP_CHARS = 120
MAX_BODY = 60000         # GitHub refuses comments over 65,536 characters
STEP_KEYS = ("description", "file_path", "path", "notebook_path", "pattern", "url", "query", "skill", "subject")   # never "command" or "content"
TASK_MARK = "The computed task text follows:"
FORK_MARK = "Your directive:"


def clip(text, limit=MAX_CHARS):
    text = redact(str(text or "").strip())
    return text if len(text) <= limit else text[:limit] + f"\n[shortened: {len(text) - limit} more characters not recorded]"


def step_text(tool_input, cwd):
    """The one-line target of a step, or "" when the tool has none that is safe to publish."""
    for key in STEP_KEYS:
        value = tool_input.get(key)
        if isinstance(value, str) and value.strip():
            value = value.strip().splitlines()[0]
            if cwd and value.startswith(cwd + os.sep):
                value = value[len(cwd) + 1:]
            home = os.path.expanduser("~")
            if value.startswith(home + os.sep):
                value = "~" + value[len(home):]
            return redact(value)[:MAX_STEP_CHARS]
    return ""


def entries(path):
    try:
        with open(path, errors="ignore") as f:
            for line in f:
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                if isinstance(entry, dict) and entry.get("type") in ("user", "assistant"):
                    yield entry
    except OSError:
        return


def brief_from(said):
    """The brief, from what the sub-agent was told. A Workflow agent and a fork each wrap it differently."""
    for text in said:
        if TASK_MARK in text:
            return "\n".join(line[2:] if line.startswith("  ") else line for line in text.split(TASK_MARK, 1)[1].strip("\n").splitlines())
    for text in said:
        if FORK_MARK in text:
            return text.split(FORK_MARK, 1)[1]
    for text in said:
        if not text.lstrip().startswith(("<", "[Workflow harness")):
            return text
    return ""


def read_run(data, cwd):
    """What a finished sub-agent did, read from its transcript. Missing pieces are left empty, never guessed."""
    path = data.get("agent_transcript_path") or ""
    meta = {}
    try:
        with open(os.path.splitext(path)[0] + ".meta.json") as f:
            meta = json.load(f)
    except (OSError, ValueError):
        pass
    said, steps, texts, usage = [], [], [], Usage()
    brief = handback = started = model = ""
    for entry in entries(path):
        message = entry.get("message") or {}
        content, stamp = message.get("content"), entry.get("timestamp") or ""
        blocks = [{"type": "text", "text": content}] if isinstance(content, str) else content if isinstance(content, list) else []
        started = started or stamp
        if entry["type"] == "user":
            if not entry.get("isMeta"):
                said += [b.get("text") or "" for b in blocks if isinstance(b, dict) and b.get("type") == "text" and (b.get("text") or "").strip()]
            continue
        model = message.get("model") or model
        own = True
        for b in blocks:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "text" and (b.get("text") or "").strip():
                texts.append(b["text"])
            elif b.get("type") == "tool_use":
                name, tool_input = str(b.get("name") or "tool"), b.get("input") if isinstance(b.get("input"), dict) else {}
                if meta.get("toolUseId") and b.get("id") == meta["toolUseId"]:
                    # A fork's transcript opens with the parent's own call that spawned it: that is the brief, and nothing before it is the fork's work.
                    brief, said, steps, texts, usage, started = str(tool_input.get("prompt") or ""), [], [], [], Usage(), ""
                    own = False
                elif name == "SubagentHandback":
                    handback = str(tool_input.get("message") or "")
                elif name == "StructuredOutput":
                    handback = json.dumps(tool_input, indent=1)
                else:
                    steps.append({"at": stamp, "tool": name, "text": step_text(tool_input, cwd)})
        if own:
            usage.add(message)
    result = data.get("last_assistant_message") or handback or (texts[-1] if texts else "")
    spent = usage.record()
    return {
        "description": clip(meta.get("description"), 200), "model": model, "started": started,
        "brief": clip(brief or brief_from(said)), "steps": steps[:MAX_STEPS], "steps_dropped": max(0, len(steps) - MAX_STEPS),
        "result": clip(result), "out_tokens": spent["tokens"]["out"], "depth": meta.get("spawnDepth"), "phase": meta.get("workflowPhase"),
        **({k: spent[k] for k in ("cost", "tokens", "unpriced", "prices")} if spent["responses"] else {}),
    }


def seconds_between(start, end):
    try:
        return max(0, calendar.timegm(time.strptime(end[:19], "%Y-%m-%dT%H:%M:%S")) - calendar.timegm(time.strptime(start[:19], "%Y-%m-%dT%H:%M:%S")))
    except ValueError:
        return None


def took(seconds):
    if seconds is None:
        return ""
    return f"{seconds} s" if seconds < 60 else f"{seconds // 60} min {seconds % 60} s" if seconds < 3600 else f"{seconds // 3600} h {seconds % 3600 // 60} min"


def hidden(record):
    """The record as a hidden block the page reads. Angle brackets are escaped so nothing inside can end the block early."""
    kept = {k: v for k, v in record.items() if v not in ("", None, []) and (v != 0 or k == "cost")}
    return "<!-- work-timeline:subagent " + json.dumps(kept, separators=(",", ":")).replace("<", "\\u003c").replace(">", "\\u003e") + " -->"


def visible(text):
    """Text for the readable part of the comment: it cannot close the code block or look like a hidden block."""
    return text.replace("~~~~", "~~~ ~").replace("<!--", "<! --").replace("-->", "-- >")


def started_comment(record, now):
    return f"**Sub-agent started: {record['type']}** ({now})\n\n{hidden(record)}"


def finished_comment(record, now):
    steps, dropped = record["steps"], record["steps_dropped"]
    facts = [record["description"], f"{len(steps) + dropped} {'step' if len(steps) + dropped == 1 else 'steps'}", took(seconds_between(record["started"], record["finished"])),
             money(record["cost"]) if "cost" in record and not record.get("unpriced") else ""]
    shown = [f"{s['at'][11:19]}  {s['tool']}" + (f": {s['text']}" if s["text"] else "") for s in steps[:30]]
    if len(steps) + dropped > 30:
        shown.append(f"… and {len(steps) + dropped - 30} more")
    parts = ["BRIEF", clip(record["brief"], 1000) or "(not recorded)", "", "STEPS", *(shown or ["(none)"]), "", "RESULT", clip(record["result"], 2000) or "(not recorded)"]
    return (f"**Sub-agent finished: {record['type']}** ({now})\n\n{visible(' · '.join(f for f in facts if f))}\n\n"
            f"<details><summary>Brief, steps and result</summary>\n\n~~~~text\n{visible(chr(10).join(parts))}\n~~~~\n\n</details>\n\n{hidden(record)}")


def main():
    data = json.load(sys.stdin)
    event, agent, cwd = data.get("hook_event_name"), str(data.get("agent_id") or ""), data.get("cwd") or os.getcwd()
    if os.environ.get("WORK_TIMELINE_OFF") or not agent or event not in ("SubagentStart", "SubagentStop"):
        return
    if event == "SubagentStop" and not data.get("agent_type") and not os.path.exists(data.get("agent_transcript_path") or ""):
        return      # Claude Code's own background helpers (such as the session recap) end with a stop event but are not sub-agents: no type, no transcript
    where = target(cwd)
    if not where:
        return
    now, stamp = time.strftime("%Y-%m-%d %H:%M"), time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    record = {"id": agent, "type": str(data.get("agent_type") or "agent").replace("*", ""), "session": (data.get("session_id") or "unknown")[:8]}
    if event == "SubagentStart":
        body = started_comment({**record, "status": "started", "started": stamp}, now)
    else:
        record = {**record, "status": "finished", **read_run(data, cwd), "finished": stamp}
        record["started"] = record["started"] or stamp
        body = finished_comment(record, now)
        while len(body) > MAX_BODY and record["steps"]:     # a very long run: keep the brief and result, drop steps from the end
            record["steps_dropped"] += len(record["steps"][-10:])
            record["steps"] = record["steps"][:-10]
            body = finished_comment(record, now)
    enqueue(where["issue"], where["root"], [body])


if __name__ == "__main__":
    run(main)

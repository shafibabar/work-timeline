#!/usr/bin/env python3
"""Claude Code UserPromptSubmit hook: records each prompt, and any interruption before it, as a comment on the GitHub issue being worked on.

The issue is taken from the git branch name (issue-<number>-...). On any other branch nothing is recorded.
The hook never blocks or delays the prompt: it hands the posting to a background process, prints nothing, and always exits 0.

Turn it off for one repo by creating a file named .work-timeline-off in the repo root, or everywhere with WORK_TIMELINE_OFF=1.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import time

HOME = os.path.expanduser("~/.work-timeline")
STATE = os.path.join(HOME, "state.json")     # per session: the time of the last interruption already recorded
LOG = os.path.join(HOME, "hook.log")
MAX_CHARS = 4000
BRANCH = re.compile(r"^issue-(\d+)-")
INTERRUPTED = "[Request interrupted by user"
SECRETS = [
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----", re.S), "[private key removed]"),
    (re.compile(r"\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})"), "[secret removed]"),
    (re.compile(r"(?i)\b(password|passwd|secret|token|api[_-]?key)(\s*[:=]\s*)(\S+)"), r"\1\2[removed]"),
]


def log(message):
    try:
        os.makedirs(HOME, exist_ok=True)
        with open(LOG, "a") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + message + "\n")
    except OSError:
        pass


def redact(text):
    for pattern, replacement in SECRETS:
        text = pattern.sub(replacement, text)
    return text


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
        os.makedirs(HOME, exist_ok=True)
        with open(STATE, "w") as f:
            json.dump(dict(list(state.items())[-200:]), f)
    except OSError:
        pass


def post(job_path):
    """Background half: post each comment in order, then remove the job file."""
    try:
        with open(job_path) as f:
            job = json.load(f)
        for body in job["bodies"]:
            result = subprocess.run(["gh", "issue", "comment", str(job["issue"]), "--body-file", "-"], input=body, text=True, capture_output=True, cwd=job["cwd"], timeout=60)
            if result.returncode != 0:
                log(f"could not post to #{job['issue']}: {result.stderr.strip()[:300]}")
    except Exception as e:  # never let a failure surface in the user's session
        log(f"post failed: {e}")
    finally:
        try:
            os.remove(job_path)
        except OSError:
            pass


def main():
    data = json.load(sys.stdin)
    prompt, cwd = data.get("prompt") or "", data.get("cwd") or os.getcwd()
    if os.environ.get("WORK_TIMELINE_OFF") or not prompt.strip() or prompt.lstrip().startswith("<"):
        return
    top = subprocess.run(["git", "-C", cwd, "rev-parse", "--show-toplevel"], capture_output=True, text=True)
    branch = subprocess.run(["git", "-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], capture_output=True, text=True).stdout.strip()
    match = BRANCH.match(branch)
    if top.returncode != 0 or not match or os.path.exists(os.path.join(top.stdout.strip(), ".work-timeline-off")):
        return
    session, short = data.get("session_id") or "unknown", (data.get("session_id") or "unknown")[:8]
    now = time.strftime("%Y-%m-%d %H:%M")
    state = load_state()
    stamps = new_interruptions(data.get("transcript_path") or "", branch, state.get(session, ""))
    if stamps:
        state.pop(session, None)
        state[session] = stamps[-1]
        save_state(state)
    bodies = [interruption_comment(s[:16].replace("T", " ") + " UTC", short, now) for s in stamps] + [prompt_comment(prompt, short, now)]
    os.makedirs(HOME, exist_ok=True)
    fd, job_path = tempfile.mkstemp(prefix="job-", suffix=".json", dir=HOME)
    with os.fdopen(fd, "w") as f:
        json.dump({"issue": int(match.group(1)), "cwd": cwd, "bodies": bodies}, f)
    if os.environ.get("WORK_TIMELINE_SYNC"):   # used by the test, so it can check the result straight away
        post(job_path)
    else:
        subprocess.Popen([sys.executable, os.path.abspath(__file__), "--post", job_path], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


if __name__ == "__main__":
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "--post":
            post(sys.argv[2])
        else:
            main()
    except Exception as e:
        log(f"hook failed: {e}")
    sys.exit(0)

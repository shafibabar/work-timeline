#!/usr/bin/env python3
"""Shared by the Work Timeline hooks: which issue to post to, removing secrets, and posting comments in the background.

Run as `wt_common.py --post <job file>` it is the background half: it posts the comments in the job file and removes the file.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import time

HOME = os.path.expanduser("~/.work-timeline")
LOG = os.path.join(HOME, "hook.log")
MAX_CHARS = 4000
BRANCH = re.compile(r"^issue-(\d+)-")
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


def git(cwd, *args):
    result = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True)
    return result.stdout.strip() if result.returncode == 0 else ""


def target(cwd):
    """The issue to post to, as {"issue", "branch", "root"}, or None when nothing should be recorded.

    The issue comes from the branch name (issue-<number>-...). A sub-agent working in its own git worktree is on a
    throwaway branch, so the main checkout's branch is tried next. `root` is the main checkout, which outlives the worktree.
    """
    top, branch = git(cwd, "rev-parse", "--show-toplevel"), git(cwd, "rev-parse", "--abbrev-ref", "HEAD")
    if not top:
        return None
    root, main_branch = top, branch
    for line in git(cwd, "worktree", "list", "--porcelain").split("\n\n")[0].splitlines():   # the first entry is the main checkout
        if line.startswith("worktree "):
            root = line[9:]
        elif line.startswith("branch refs/heads/"):
            main_branch = line[18:]
    match = BRANCH.match(branch)
    if not match:
        match, branch = BRANCH.match(main_branch), main_branch
    if not match or any(os.path.exists(os.path.join(d, ".work-timeline-off")) for d in {top, root}):
        return None
    return {"issue": int(match.group(1)), "branch": branch, "root": root if os.path.isdir(root) else top}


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


def enqueue(issue, cwd, bodies):
    """Hand the comments to a background process so the hook returns at once."""
    os.makedirs(HOME, exist_ok=True)
    fd, job_path = tempfile.mkstemp(prefix="job-", suffix=".json", dir=HOME)
    with os.fdopen(fd, "w") as f:
        json.dump({"issue": issue, "cwd": cwd, "bodies": bodies}, f)
    if os.environ.get("WORK_TIMELINE_SYNC"):   # used by the tests, so they can check the result straight away
        post(job_path)
    else:
        subprocess.Popen([sys.executable, os.path.abspath(__file__), "--post", job_path], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def run(main):
    """Run a hook's main(). A hook prints nothing and always exits 0; failures go to the log."""
    try:
        main()
    except Exception as e:
        log(f"hook failed: {e}")
    sys.exit(0)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--post":
        post(sys.argv[2])
    sys.exit(0)

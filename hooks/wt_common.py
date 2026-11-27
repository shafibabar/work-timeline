#!/usr/bin/env python3
"""Shared by the Work Timeline hooks: which issue to post to, removing secrets, pricing token usage, and posting comments in the background.

Run as `wt_common.py --post <job file>` it is the background half: it posts the comments in the job file and removes the file.
"""
import fcntl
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


# Anthropic's published API prices in US dollars per million tokens: (input, output, cache-read multiplier).
# Source: https://platform.claude.com/docs/en/about-claude/pricing, read on the date below. Update both together.
PRICES_AS_OF = "2026-11-28"
PRICES = {
    "claude-fable-5-2": (8, 40, 0.025), "claude-mythos-5-2": (8, 40, 0.025),
    "claude-fable-5-1": (10, 50, 0.025), "claude-mythos-5-1": (10, 50, 0.025),
    "claude-fable-5": (10, 50, 0.1), "claude-mythos-5": (10, 50, 0.1),
    "claude-opus-5-5": (4, 20, 0.05),
    "claude-opus-5": (5, 25, 0.1), "claude-opus-4-8": (5, 25, 0.1), "claude-opus-4-7": (5, 25, 0.1), "claude-opus-4-6": (5, 25, 0.1), "claude-opus-4-5": (5, 25, 0.1),
    "claude-opus-4-1": (15, 75, 0.1), "claude-opus-4": (15, 75, 0.1),
    "claude-sonnet-5-5": (2, 10, 0.05), "claude-sonnet-5": (2, 10, 0.1),
    "claude-sonnet-4-6": (3, 15, 0.1), "claude-sonnet-4-5": (3, 15, 0.1), "claude-sonnet-4": (3, 15, 0.1),
    "claude-haiku-5-5": (0.10, 0.50, 0.1), "claude-haiku-4-5": (1, 5, 0.1),
}
FAST_X2 = {"claude-fable-5-2", "claude-mythos-5-2", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"}   # fast mode doubles every price
CACHE_WRITE_5M, CACHE_WRITE_1H, US_ONLY, WEB_SEARCH = 1.25, 2.0, 1.1, 0.01     # multipliers on the input price; dollars per web search
HAIKU_LONG = ("claude-haiku-5-5", 100_000, 5)                                  # prompts over 100,000 tokens cost five times as much
SNAPSHOT = re.compile(r"^([-@]\d{8})?$")                                       # a model id may end in a date, e.g. claude-haiku-4-5-20251001


def price_key(model):
    """The PRICES entry for a model id, or None for a model with no published price here."""
    found = [k for k in PRICES if str(model).startswith(k) and SNAPSHOT.match(str(model)[len(k):])]
    return max(found, key=len) if found else None


class Usage:
    """Adds up the tokens of a transcript's assistant messages and prices them. Each API response is counted once."""

    def __init__(self):
        self.seen, self.models, self.unpriced, self.responses = set(), {}, set(), 0

    def add(self, message):
        usage, model, mid = message.get("usage"), message.get("model") or "", message.get("id")
        if not isinstance(usage, dict) or (mid and mid in self.seen) or model == "<synthetic>":
            return
        self.seen.add(mid)
        n = lambda v: v if isinstance(v, (int, float)) else 0
        split = usage.get("cache_creation") if isinstance(usage.get("cache_creation"), dict) else {}
        w1h = n(split.get("ephemeral_1h_input_tokens"))
        w5m = max(0, n(usage.get("cache_creation_input_tokens")) - w1h)
        t_in, t_out, t_read = n(usage.get("input_tokens")), n(usage.get("output_tokens")), n(usage.get("cache_read_input_tokens"))
        if not (t_in or t_out or t_read or w5m or w1h):
            return
        self.responses += 1
        m = self.models.setdefault(model, {"in": 0, "out": 0, "cache_read": 0, "cache_write": 0, "cost": 0.0})
        m["in"] += t_in; m["out"] += t_out; m["cache_read"] += t_read; m["cache_write"] += w5m + w1h
        key = price_key(model)
        if not key:
            self.unpriced.add(model)
            return
        p_in, p_out, read_x = PRICES[key]
        x = (2 if usage.get("speed") == "fast" and key in FAST_X2 else 1) * (US_ONLY if usage.get("inference_geo") == "us" else 1)
        if key == HAIKU_LONG[0] and t_in + t_read + w5m + w1h > HAIKU_LONG[1]:
            x *= HAIKU_LONG[2]
        searches = n((usage.get("server_tool_use") or {}).get("web_search_requests")) if isinstance(usage.get("server_tool_use"), dict) else 0
        m["cost"] += x * (t_in * p_in + t_out * p_out + t_read * p_in * read_x + w5m * p_in * CACHE_WRITE_5M + w1h * p_in * CACHE_WRITE_1H) / 1e6 + searches * WEB_SEARCH

    def record(self, per_model=False):
        """Totals for a hidden block: cost in dollars at list prices, token counts, and any models that could not be priced."""
        total = lambda k: sum(m[k] for m in self.models.values())
        out = {"cost": round(total("cost"), 4), "tokens": {k: total(k) for k in ("in", "out", "cache_read", "cache_write")}, "responses": self.responses,
               "unpriced": sorted(self.unpriced), "prices": PRICES_AS_OF}
        if per_model:
            out["models"] = {name: {**m, "cost": round(m["cost"], 4)} for name, m in self.models.items()}
        return out


def money(value):
    return f"${value:,.2f}" if value >= 0.995 or value == 0 else f"${value:.3f}" if value >= 0.01 else f"${value:.4f}"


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


def upsert(issue, cwd, key, body):
    """Post a comment the first time, and edit that same comment afterwards. `key` names the comment (one per session and issue)."""
    os.makedirs(HOME, exist_ok=True)
    with open(os.path.join(HOME, "comments.lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)      # two turns ending close together must not both create the comment
        path = os.path.join(HOME, "comments.json")
        try:
            with open(path) as f:
                known = json.load(f)
        except (OSError, ValueError):
            known = {}
        entry = known.get(key) or {}
        if entry.get("body") == body:
            return
        if entry.get("id"):
            result = subprocess.run(["gh", "api", "-X", "PATCH", f"repos/{{owner}}/{{repo}}/issues/comments/{entry['id']}", "-F", "body=@-"], input=body, text=True, capture_output=True, cwd=cwd, timeout=60)
            if result.returncode != 0:
                entry = {}                    # the comment was deleted, or cannot be edited: post a new one
        if not entry.get("id"):
            result = subprocess.run(["gh", "issue", "comment", str(issue), "--body-file", "-"], input=body, text=True, capture_output=True, cwd=cwd, timeout=60)
            found = re.search(r"issuecomment-(\d+)", result.stdout)
            if result.returncode != 0 or not found:
                log(f"could not post to #{issue}: {(result.stderr or result.stdout).strip()[:300]}")
                return
            entry = {"id": found.group(1)}
        known.pop(key, None)
        known[key] = {"id": entry["id"], "body": body}
        with open(path, "w") as f:
            json.dump(dict(list(known.items())[-300:]), f)


def enqueue(issue, cwd, bodies):
    """Hand the comments to a background process so the hook returns at once."""
    spawn({"issue": issue, "cwd": cwd, "bodies": bodies}, os.path.abspath(__file__), post)


def spawn(job, script, work):
    """Write a job file and run `script --post <job file>` in the background; `work(job_path)` is what that command does."""
    os.makedirs(HOME, exist_ok=True)
    fd, job_path = tempfile.mkstemp(prefix="job-", suffix=".json", dir=HOME)
    with os.fdopen(fd, "w") as f:
        json.dump(job, f)
    if os.environ.get("WORK_TIMELINE_SYNC"):   # used by the tests, so they can check the result straight away
        work(job_path)
    else:
        subprocess.Popen([sys.executable, script, "--post", job_path], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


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

#!/usr/bin/env bash
# Tests hooks/log-prompt.py with a pretend `gh` and a throwaway git repo. Nothing is sent to GitHub.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOOK="$ROOT/hooks/log-prompt.py"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
FAILS=0
ok() { if eval "$2"; then echo "PASS: $1"; else echo "FAIL: $1"; FAILS=$((FAILS+1)); fi; }

mkdir -p "$T/bin" "$T/home" "$T/repo"
cat > "$T/bin/gh" <<EOF
#!/usr/bin/env bash
if [ -n "\${GH_FAIL:-}" ]; then echo "boom" >&2; exit 1; fi
{ echo "ARGS: \$*"; cat; echo; echo "=====" ; } >> "$T/gh.out"
EOF
chmod +x "$T/bin/gh"
git -C "$T/repo" init -q -b main && git -C "$T/repo" -c user.email=t@example.test -c user.name=t commit -q --allow-empty -m init

run() { # run <prompt> [transcript]
  python3 - "$1" "${2:-}" "$T/repo" <<'PY' | HOME="$T/home" PATH="$T/bin:$PATH" WORK_TIMELINE_SYNC=1 ${EXTRA_ENV:-} python3 "$HOOK"
import json, sys
print(json.dumps({"prompt": sys.argv[1], "transcript_path": sys.argv[2], "cwd": sys.argv[3], "session_id": "abcdef123456", "hook_event_name": "UserPromptSubmit"}))
PY
}
reset() { rm -f "$T/gh.out"; }

OUT="$(run "hello on main")"; RC=$?
ok "on main: nothing is posted" '[ ! -f "$T/gh.out" ]'
ok "on main: exits 0 and prints nothing" '[ $RC -eq 0 ] && [ -z "$OUT" ]'

git -C "$T/repo" checkout -q -b issue-12-widget
OUT="$(run "fix the widget
second line")"; RC=$?
ok "on an issue branch: one comment goes to issue 12" 'grep -q "ARGS: issue comment 12 --body-file -" "$T/gh.out" && [ "$(grep -c "^ARGS" "$T/gh.out")" -eq 1 ]'
ok "the comment has the marker line and the quoted prompt" 'grep -q "^\*\*Claude prompt\*\* (" "$T/gh.out" && grep -q "^> fix the widget" "$T/gh.out" && grep -q "^> second line" "$T/gh.out" && grep -q "work-timeline:prompt session=abcdef12" "$T/gh.out"'
ok "the hook prints nothing and exits 0" '[ $RC -eq 0 ] && [ -z "$OUT" ]'

reset; run "my token is ghp_abcdefghijklmnopqrstuvwxyz012345 and password: hunter2" >/dev/null
ok "secrets are removed before posting" '! grep -q "ghp_abc" "$T/gh.out" && ! grep -q "hunter2" "$T/gh.out" && grep -q "secret removed" "$T/gh.out"'

reset; run "$(python3 -c 'print("x" * 5000)')" >/dev/null
ok "a very long prompt is shortened" 'grep -q "prompt shortened: 1000 more characters" "$T/gh.out"'

reset; run "<system-reminder>injected</system-reminder>" >/dev/null
ok "system-injected text is not recorded" '[ ! -f "$T/gh.out" ]'

cat > "$T/transcript.jsonl" <<'EOF'
{"type":"user","timestamp":"2026-01-02T10:00:00.000Z","gitBranch":"issue-12-widget","message":{"role":"user","content":"start"}}
{"type":"user","timestamp":"2026-01-02T10:05:00.000Z","gitBranch":"issue-12-widget","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}}
{"type":"user","timestamp":"2026-01-02T10:06:00.000Z","gitBranch":"main","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}
{"type":"user","timestamp":"2026-01-02T10:07:00.000Z","gitBranch":"issue-12-widget","message":{"role":"user","content":"I typed [Request interrupted by user] myself"}}
EOF
reset; run "carry on" "$T/transcript.jsonl" >/dev/null
ok "an interruption on this branch is posted before the prompt" '[ "$(grep -c "^ARGS" "$T/gh.out")" -eq 2 ] && [ "$(grep -n "^\*\*Interruption\*\*" "$T/gh.out" | cut -d: -f1)" -lt "$(grep -n "^\*\*Claude prompt\*\*" "$T/gh.out" | cut -d: -f1)" ] && grep -q "2026-01-02 10:05 UTC" "$T/gh.out"'
reset; run "carry on again" "$T/transcript.jsonl" >/dev/null
ok "the same interruption is not posted twice" '[ "$(grep -c "^ARGS" "$T/gh.out")" -eq 1 ] && ! grep -q "Interruption" "$T/gh.out"'

reset; touch "$T/repo/.work-timeline-off"; run "quiet please" >/dev/null
ok "the opt-out file stops recording" '[ ! -f "$T/gh.out" ]'
rm "$T/repo/.work-timeline-off"

reset; OUT="$(EXTRA_ENV="env GH_FAIL=1" run "gh is broken")"; RC=$?
ok "a GitHub failure is logged, not shown, and the hook still exits 0" '[ $RC -eq 0 ] && [ -z "$OUT" ] && grep -q "could not post to #12" "$T/home/.work-timeline/hook.log"'

[ $FAILS -eq 0 ] || exit 1

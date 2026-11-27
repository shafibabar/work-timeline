#!/usr/bin/env bash
# Tests hooks/log-usage.py with a pretend `gh`, a throwaway git repo and an invented transcript. Nothing is sent to GitHub.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOOK="$ROOT/hooks/log-usage.py"
T="$(mktemp -d)"; T="$(cd "$T" && pwd -P)"; trap 'rm -rf "$T"' EXIT
FAILS=0
ok() { if eval "$2"; then echo "PASS: $1"; else echo "FAIL: $1"; FAILS=$((FAILS+1)); fi; }

mkdir -p "$T/bin" "$T/home" "$T/repo"
# The pretend gh: `issue comment` answers with a new comment's address; `api -X PATCH` edits one (and fails when PATCH_FAIL is set).
cat > "$T/bin/gh" <<EOF
#!/usr/bin/env bash
echo "ARGS: \$*" >> "$T/gh.out"; cat >> "$T/gh.out"; echo >> "$T/gh.out"; echo "=====" >> "$T/gh.out"
if [ "\$1" = "api" ]; then [ -z "\${PATCH_FAIL:-}" ] || { echo "Not Found" >&2; exit 1; }; exit 0; fi
n=\$(( \$(cat "$T/count" 2>/dev/null || echo 100) + 1 )); echo \$n > "$T/count"
echo "https://github.com/octo/demo/issues/12#issuecomment-\$n"
EOF
chmod +x "$T/bin/gh"
git -C "$T/repo" init -q -b main && git -C "$T/repo" -c user.email=t@example.test -c user.name=t commit -q --allow-empty -m init

line() { # line <id> <branch> <output tokens> [extra json fields]
  echo "{\"type\":\"assistant\",\"timestamp\":\"2026-01-02T10:0$1:00.000Z\",\"gitBranch\":\"$2\",\"sessionId\":\"abcdef123456\"${4:-},\"message\":{\"id\":\"m$1\",\"model\":\"claude-opus-5-5\",\"usage\":{\"input_tokens\":1000,\"output_tokens\":$3}}}" >> "$T/t.jsonl"
}
run() { # run [event]
  echo "{\"hook_event_name\":\"${1:-Stop}\",\"session_id\":\"abcdef123456\",\"transcript_path\":\"$T/t.jsonl\",\"cwd\":\"$T/repo\"}" | HOME="$T/home" PATH="$T/bin:$PATH" WORK_TIMELINE_SYNC=1 ${EXTRA_ENV:-} python3 "$HOOK"
}
field() { python3 -c 'import re,sys,json; d=json.loads(re.findall(r"<!-- work-timeline:usage (.*) -->", open(sys.argv[1]).read())[-1]); print(('"$1"'))' "$T/gh.out"; }
calls() { grep -c "^ARGS" "$T/gh.out" 2>/dev/null || echo 0; }
reset() { rm -f "$T/gh.out"; }

line 1 main 1000
OUT="$(run)"; RC=$?
ok "on main: nothing is posted, nothing printed, exit 0" '[ ! -f "$T/gh.out" ] && [ $RC -eq 0 ] && [ -z "$OUT" ]'

git -C "$T/repo" checkout -q -b issue-12-widget
run
ok "no responses on this branch yet: nothing is posted" '[ ! -f "$T/gh.out" ]'

line 2 issue-12-widget 1000
line 2 issue-12-widget 1000                                  # the same response, written twice
line 3 issue-12-widget 500 ',"isSidechain":true'             # a sub-agent's line
echo '{"type":"assistant","timestamp":"2026-01-02T09:00:00.000Z","gitBranch":"issue-12-widget","sessionId":"another-session","message":{"id":"old","model":"claude-opus-5-5","usage":{"input_tokens":1000,"output_tokens":9000}}}' >> "$T/t.jsonl"
echo 'not json "assistant"' >> "$T/t.jsonl"
OUT="$(run)"; RC=$?
# one response on this branch: (1000*4 + 1000*20)/1e6 = 0.024
ok "first turn: one comment is posted to issue 12" 'grep -q "^ARGS: issue comment 12 --body-file -" "$T/gh.out" && [ "$(calls)" -eq 1 ] && grep -q "^\*\*Claude session usage\*\* (" "$T/gh.out"'
ok "only this session's own responses on this branch are counted, each once" '[ "$(field "d[\"cost\"], d[\"responses\"], d[\"tokens\"][\"out\"], d[\"session\"], d[\"started\"]")" = "(0.024, 1, 1000, '"'"'abcdef12'"'"', '"'"'2026-01-02T10:02:00.000Z'"'"')" ]'
ok "the readable line shows the cost and the model" 'grep -q "^\$0.024 at list prices · 1 response · claude-opus-5-5$" "$T/gh.out"'
ok "the hook prints nothing and exits 0" '[ $RC -eq 0 ] && [ -z "$OUT" ]'

reset; run SessionEnd
ok "nothing new: GitHub is not called again" '[ ! -f "$T/gh.out" ]'

line 4 issue-12-widget 2000
reset; run
# two responses: 0.024 + (1000*4 + 2000*20)/1e6 = 0.068
ok "a later turn edits the same comment instead of adding one" 'grep -q "^ARGS: api -X PATCH repos/{owner}/{repo}/issues/comments/101 -F body=@-" "$T/gh.out" && [ "$(calls)" -eq 1 ] && [ "$(field "d[\"cost\"], d[\"responses\"], d[\"updated\"][11:16]")" = "(0.068, 2, '"'"'10:04'"'"')" ]'

line 5 issue-12-widget 1000
reset; EXTRA_ENV="env PATCH_FAIL=1" run
ok "if the comment can no longer be edited, a new one is posted" '[ "$(calls)" -eq 2 ] && grep -q "^ARGS: issue comment 12" "$T/gh.out"'
line 6 issue-12-widget 1000
reset; run
ok "and later turns edit the new one" 'grep -q "issues/comments/102 " "$T/gh.out" && [ "$(calls)" -eq 1 ]'

echo '{"type":"assistant","timestamp":"2026-01-02T10:07:00.000Z","gitBranch":"issue-12-widget","message":{"id":"m7","model":"claude-mystery-9","usage":{"input_tokens":5,"output_tokens":5}}}' >> "$T/t.jsonl"
reset; run
ok "a model with no known price is named rather than guessed" '[ "$(field "d[\"unpriced\"]")" = "['"'"'claude-mystery-9'"'"']" ] && grep -q "not counting claude-mystery-9 (no known price)" "$T/gh.out"'

line 8 issue-12-widget 1000
reset; touch "$T/repo/.work-timeline-off"; run
ok "the opt-out file stops recording" '[ ! -f "$T/gh.out" ]'
rm "$T/repo/.work-timeline-off"

[ $FAILS -eq 0 ] || exit 1

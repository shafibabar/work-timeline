#!/usr/bin/env bash
# Tests hooks/log-subagent.py with a pretend `gh`, a throwaway git repo and invented transcripts. Nothing is sent to GitHub.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOOK="$ROOT/hooks/log-subagent.py"
T="$(mktemp -d)"; T="$(cd "$T" && pwd -P)"; trap 'rm -rf "$T"' EXIT
FAILS=0
ok() { if eval "$2"; then echo "PASS: $1"; else echo "FAIL: $1"; FAILS=$((FAILS+1)); fi; }

mkdir -p "$T/bin" "$T/home" "$T/repo" "$T/tr"
cat > "$T/bin/gh" <<EOF
#!/usr/bin/env bash
{ echo "ARGS: \$*"; echo "CWD: \$PWD"; cat; echo; echo "=====" ; } >> "$T/gh.out"
EOF
chmod +x "$T/bin/gh"
git -C "$T/repo" init -q -b main && git -C "$T/repo" -c user.email=t@example.test -c user.name=t commit -q --allow-empty -m init

run() { # run <event> <agent id> [cwd] [last message]
  python3 - "$1" "$2" "${3:-$T/repo}" "${4:-}" "$T/tr" <<'PY' | HOME="$T/home" PATH="$T/bin:$PATH" WORK_TIMELINE_SYNC=1 python3 "$HOOK"
import json, sys
event, agent, cwd, last, tr = sys.argv[1:6]
d = {"hook_event_name": event, "agent_id": agent, "agent_type": "general-purpose", "cwd": cwd, "session_id": "abcdef123456"}
if event == "SubagentStop":
    d["agent_transcript_path"] = f"{tr}/agent-{agent}.jsonl"
    if last: d["last_assistant_message"] = last
print(json.dumps(d))
PY
}
record() { # the hidden block of the posted comment, as JSON
  python3 -c 'import re,sys; print(re.search(r"<!-- work-timeline:subagent (.*) -->", open(sys.argv[1]).read()).group(1))' "$T/gh.out"
}
field() { record | python3 -c "import json,sys; d=json.load(sys.stdin); print(($1))"; }
reset() { rm -f "$T/gh.out"; }

# A plain sub-agent: brief as its first message, two steps, the result handed back through a tool call.
python3 - "$T" <<'PY'
import json, sys
T = sys.argv[1]
u = lambda ts, content, **x: {"type": "user", "timestamp": ts, "message": {"role": "user", "content": content}, **x}
a = lambda ts, mid, blocks, out=10, model="claude-test-1", **u: {"type": "assistant", "timestamp": ts, "message": {"id": mid, "model": model, "content": blocks, "usage": {"output_tokens": out, **u}}}
use = lambda name, inp, i="t": {"type": "tool_use", "id": i, "name": name, "input": inp}
res = [{"type": "tool_result", "tool_use_id": "t", "content": "TOOL-OUTPUT-TEXT"}]
def write(name, lines, meta):
    open(f"{T}/tr/agent-{name}.jsonl", "w").write("\n".join(json.dumps(l) for l in lines) + "\n")
    json.dump(meta, open(f"{T}/tr/agent-{name}.meta.json", "w"))
write("plain", [
    u("2026-01-02T10:00:00.000Z", "Find where the widget is built. --> <!-- work-timeline:subagent {} -->"),
    u("2026-01-02T10:00:00.100Z", "<system-reminder>hand back</system-reminder>", isMeta=True),
    a("2026-01-02T10:00:05.000Z", "m1", [use("Bash", {"command": "grep SECRET-COMMAND-TEXT -r .", "description": "Search for the widget builder"})]),
    u("2026-01-02T10:00:06.000Z", res),
    a("2026-01-02T10:00:07.000Z", "m2", [use("Read", {"file_path": f"{T}/repo/src/widget.js"})], out=20),
    a("2026-01-02T10:00:07.500Z", "m2", [{"type": "text", "text": "thinking aloud"}], out=20),
    u("2026-01-02T10:00:08.000Z", res),
    a("2026-01-02T10:00:09.000Z", "m3", [use("SubagentHandback", {"message": "It is built in src/widget.js. token: hunter2"})]),
], {"description": "Find the widget", "spawnDepth": 1, "toolUseId": "spawn1"})
write("fork", [
    a("2026-01-02T09:59:00.000Z", "p1", [use("Read", {"file_path": "parent-only.txt"}), use("Agent", {"prompt": "Check the fork brief", "description": "Fork check"}, "spawn2")], out=900),
    u("2026-01-02T10:00:00.000Z", res),
    u("2026-01-02T10:00:00.100Z", [{"type": "text", "text": "<fork-boilerplate>rules</fork-boilerplate>\n\nYour directive: Check the fork brief"}]),
    a("2026-01-02T10:00:02.000Z", "m1", [use("Grep", {"pattern": "widget"})]),
    a("2026-01-02T10:00:03.000Z", "m2", [{"type": "text", "text": "Fork result text"}]),
], {"description": "Fork check", "isFork": True, "toolUseId": "spawn2"})
write("wf", [
    u("2026-01-02T10:00:00.000Z", "[Workflow harness — user request] relayed:\n  the user's own words"),
    u("2026-01-02T10:00:00.100Z", "[Workflow harness — computed task] preamble. The computed task text follows:\n  Review the widget\n  for bugs"),
    a("2026-01-02T10:00:02.000Z", "m1", [{"type": "text", "text": "No bugs found"}]),
], {"description": "wf-review", "workflowPhase": "Review"})
write("priced", [
    u("2026-01-02T10:00:00.000Z", "Price me"),
    a("2026-01-02T10:00:01.000Z", "m1", [use("Read", {"file_path": "a"})], out=1000, model="claude-opus-5-5", input_tokens=2000, cache_read_input_tokens=100000, cache_creation_input_tokens=3000, cache_creation={"ephemeral_5m_input_tokens": 1000, "ephemeral_1h_input_tokens": 2000}),
    a("2026-01-02T10:00:01.500Z", "m1", [{"type": "text", "text": "same response, second block"}], out=1000, model="claude-opus-5-5", input_tokens=2000, cache_read_input_tokens=100000, cache_creation_input_tokens=3000),
    a("2026-01-02T10:00:02.000Z", "m2", [{"type": "text", "text": "fast"}], out=1000, model="claude-fable-5-2", speed="fast", inference_geo="us"),
    a("2026-01-02T10:00:03.000Z", "m3", [{"type": "text", "text": "long haiku"}], out=1000, model="claude-haiku-5-5-20260101", input_tokens=150000, server_tool_use={"web_search_requests": 2}),
    a("2026-01-02T10:00:04.000Z", "m4", [{"type": "text", "text": "done"}], out=1000, model="claude-haiku-5-5", input_tokens=1000),
], {"description": "Priced"})
write("long", [u("2026-01-02T10:00:00.000Z", "Do a lot")] + [a("2026-01-02T10:00:01.000Z", f"m{i}", [use("Read", {"file_path": f"file-{i}.txt"})], out=1) for i in range(200)], {})
PY

OUT="$(run SubagentStart plain)"; RC=$?
ok "on main: nothing is posted" '[ ! -f "$T/gh.out" ]'
ok "on main: exits 0 and prints nothing" '[ $RC -eq 0 ] && [ -z "$OUT" ]'

git -C "$T/repo" checkout -q -b issue-12-widget
OUT="$(run SubagentStart plain)"; RC=$?
ok "start: one comment goes to issue 12" 'grep -q "ARGS: issue comment 12 --body-file -" "$T/gh.out" && [ "$(grep -c "^ARGS" "$T/gh.out")" -eq 1 ]'
ok "start: the comment has the marker line and a started record" 'grep -q "^\*\*Sub-agent started: general-purpose\*\* (" "$T/gh.out" && [ "$(field "d[\"status\"], d[\"id\"], d[\"session\"]")" = "('"'"'started'"'"', '"'"'plain'"'"', '"'"'abcdef12'"'"')" ]'
ok "start: the hook prints nothing and exits 0" '[ $RC -eq 0 ] && [ -z "$OUT" ]'

reset; run SubagentStop plain >/dev/null
ok "stop: the comment has the marker line and the summary" 'grep -q "^\*\*Sub-agent finished: general-purpose\*\* (" "$T/gh.out" && grep -q "^Find the widget · 2 steps · " "$T/gh.out"'
ok "stop: the brief is the first message, not the system note" '[ "$(field "d[\"brief\"][:31]")" = "Find where the widget is built." ] && ! record | grep -q "hand back"'
ok "stop: steps carry the tool and its target, with paths made relative" '[ "$(field "[(s[\"tool\"], s[\"text\"]) for s in d[\"steps\"]]")" = "[('"'"'Bash'"'"', '"'"'Search for the widget builder'"'"'), ('"'"'Read'"'"', '"'"'src/widget.js'"'"')]" ]'
ok "stop: commands and tool output are never recorded" '! grep -q "SECRET-COMMAND-TEXT" "$T/gh.out" && ! grep -q "TOOL-OUTPUT-TEXT" "$T/gh.out"'
ok "stop: the result comes from the hand-back call, with secrets removed" '[ "$(field "d[\"result\"]")" = "It is built in src/widget.js. token: [removed]" ] && ! grep -q "hunter2" "$T/gh.out"'
ok "stop: times, model, depth and tokens are recorded" '[ "$(field "d[\"started\"], d[\"model\"], d[\"depth\"], d[\"out_tokens\"], d[\"finished\"][-1]")" = "('"'"'2026-01-02T10:00:00.000Z'"'"', '"'"'claude-test-1'"'"', 1, 40, '"'"'Z'"'"')" ]'
ok "stop: text in the brief cannot end or fake the hidden block" '[ "$(grep -c -- "-->" "$T/gh.out")" -eq 1 ] && [ "$(grep -c "<!-- work-timeline:subagent" "$T/gh.out")" -eq 1 ]'

reset; run SubagentStop plain "" "The last message from the hook" >/dev/null
ok "stop: the hook's own final message is preferred when present" '[ "$(field "d[\"result\"]")" = "The last message from the hook" ]'

reset; run SubagentStop fork >/dev/null
ok "fork: the brief is the spawning call's prompt and the parent's steps are left out" '[ "$(field "d[\"brief\"], [s[\"text\"] for s in d[\"steps\"]], d[\"result\"], d[\"out_tokens\"]")" = "('"'"'Check the fork brief'"'"', ['"'"'widget'"'"'], '"'"'Fork result text'"'"', 20)" ]'

reset; run SubagentStop wf >/dev/null
ok "workflow agent: the brief is the computed task, and the phase is kept" '[ "$(field "d[\"brief\"], d[\"phase\"], d[\"result\"]")" = "('"'"'Review the widget\nfor bugs'"'"', '"'"'Review'"'"', '"'"'No bugs found'"'"')" ] && ! grep -q "own words" "$T/gh.out"'

reset; run SubagentStop priced >/dev/null
# opus 5.5: (2000*4 + 1000*20 + 100000*4*0.05 + 1000*4*1.25 + 2000*4*2)/1e6 = 0.069 ; fable 5.2 fast, US-only: 1000*40*2*1.1/1e6 = 0.088
# haiku 5.5 over 100K: 5*(150000*0.10 + 1000*0.50)/1e6 + 2 searches*0.01 = 0.0975 ; haiku 5.5: (1000*0.10 + 1000*0.50)/1e6 = 0.0006
ok "cost: list prices with cache, fast mode, US-only, long-prompt and web-search rules; a response is counted once" '[ "$(field "d[\"cost\"], d[\"tokens\"], d[\"prices\"][:4]")" = "(0.2551, {'"'"'in'"'"': 153000, '"'"'out'"'"': 4000, '"'"'cache_read'"'"': 100000, '"'"'cache_write'"'"': 3000}, '"'"'2026'"'"')" ] && grep -q "· \$0.255$" "$T/gh.out"'
reset; run SubagentStop plain >/dev/null
ok "cost: a model with no known price is named, and no dollar figure is shown for it" '[ "$(field "d[\"cost\"], d[\"unpriced\"]")" = "(0.0, ['"'"'claude-test-1'"'"'])" ] && ! grep -q "^Find the widget.*\\$" "$T/gh.out"'

reset; run SubagentStop long >/dev/null
ok "a long run keeps 150 steps and counts the rest" '[ "$(field "len(d[\"steps\"]), d[\"steps_dropped\"]")" = "(150, 50)" ] && grep -q "^Do a lot\|200 steps" "$T/gh.out" && grep -q "… and 170 more" "$T/gh.out"'

reset; run SubagentStop missing >/dev/null
ok "a missing transcript still posts a finished record" '[ "$(field "d[\"status\"], \"steps\" in d")" = "('"'"'finished'"'"', False)" ]'

reset; echo "{\"hook_event_name\":\"SubagentStop\",\"agent_id\":\"helper\",\"cwd\":\"$T/repo\",\"session_id\":\"abcdef123456\",\"last_assistant_message\":\"A recap of the session\"}" | HOME="$T/home" PATH="$T/bin:$PATH" WORK_TIMELINE_SYNC=1 python3 "$HOOK"
ok "a stop event with no agent type and no transcript is not a sub-agent, and is not posted" '[ ! -f "$T/gh.out" ]'

git -C "$T/repo" worktree add -q "$T/wt" -b worktree-agent-x
reset; run SubagentStop plain "$T/wt" >/dev/null
ok "a sub-agent in its own worktree posts to the main checkout's issue, from the main checkout" 'grep -q "ARGS: issue comment 12 " "$T/gh.out" && grep -q "^CWD: $T/repo$" "$T/gh.out"'

reset; touch "$T/repo/.work-timeline-off"; run SubagentStop plain "$T/wt" >/dev/null; run SubagentStart plain >/dev/null
ok "the opt-out file stops recording, in a worktree too" '[ ! -f "$T/gh.out" ]'
rm "$T/repo/.work-timeline-off"

reset; OUT="$(echo "not json" | HOME="$T/home" PATH="$T/bin:$PATH" python3 "$HOOK")"; RC=$?
ok "bad input is logged, not shown, and the hook still exits 0" '[ $RC -eq 0 ] && [ -z "$OUT" ] && [ ! -f "$T/gh.out" ] && grep -q "hook failed" "$T/home/.work-timeline/hook.log"'

[ $FAILS -eq 0 ] || exit 1

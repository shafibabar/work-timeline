import test from "node:test";
import assert from "node:assert/strict";
import { classifyComment, parseEval, parseAgent, parseUsage, took, money, LABELS } from "../js/classify.js";
import { buildEntries, buildRuns, buildAgents, buildCosts, mergeAgents, PHASES, meanScore } from "../js/timeline.js";
import { buildTree, descendants, counts, isDone, applyIssue } from "../js/tree.js";
import { issue, items } from "./fixtures.mjs";

test("comment first lines map to the right label", () => {
  const cases = [
    ["**Rebuild finished (2026-11-27).** x", "Work record"], ["**Evals authored and frozen: `0b542e5`** by", "Work record"],
    ["**Run 1 diagnosis** (independent grader)", "Work record"], ["**Fix applied** (subagent)", "Work record"], ["**Fix applied (subagent; x).**", "Work record"],
    ["**Decision applied** (subagent)", "Work record"], ["**Eval changes after freeze (commit `a`).**", "Work record"], ["## Wave 3 check-in (26 Nov)", "Work record"],
    ["**Decision (product owner, 2026-11-27):** the four", "Decision"], ["**Decisions (product owner, 2026-11-27)**", "Decision"],
    ["**Approved (product owner, 2026-11-27):** yes", "Decision"], ["**Go (product owner, 2026-11-27):** start", "Decision"],
    ["**Eval run 4: PASS.** 3/3 cases", "Eval run"], ["**Eval run 3: INVALID** (limit)", "Eval run"],
    ["**Claude prompt** (2026-11-27 10:52)\n\n> hello", "Prompt"], ["**Interruption** (2026-11-27 10:53)", "Interruption"],
    ["**Sub-agent started: Explore** (2026-11-27 10:54)", "Sub-agent"], ["**Sub-agent finished: my-plugin:reviewer** (2026-11-27 10:55)", "Sub-agent"], ["**Sub-agent notes** for later", "Comment"], ["**Claude session usage** (to 2026-11-27 10:55 UTC)", "Usage"],
    ["PR #1504 merged into the integration branch", "Comment"], ["Carried from #1450", "Comment"],
  ];
  for (const [body, label] of cases) assert.equal(classifyComment(body).label, label, body);
  for (const [, label] of cases) assert.ok(LABELS[label]);
});

test("a hand-written eval comment is parsed from its text", () => {
  const ev = parseEval("**Eval run 1: FAIL** (suite unchanged). 1/3 cases, mean delta -0.22, $3.52, no errors. With / without: enterprise 1.00/1.00, standard 0.33/**1.00** (worse), lean 0.00/0.00. Independent grading next. Cumulative $7.08.");
  assert.deepEqual([ev.n, ev.verdict, ev.passed, ev.total, ev.delta, ev.cost], [1, "FAIL", 1, 3, -0.22, 3.52]);
  assert.deepEqual(ev.cases, [{ name: "enterprise", with: 1, without: 1 }, { name: "standard", with: 0.33, without: 1 }, { name: "lean", with: 0, without: 0 }]);
});

test("a prompt comment shows the quoted prompt and hides the marker", () => {
  const c = classifyComment("**Claude prompt** (2026-01-02 12:20)\n\n> fix the skill\n> not the graders\n\n<!-- work-timeline:prompt session=s1 -->");
  assert.equal(c.sum, "“fix the skill”");
  assert.equal(c.body, "fix the skill\nnot the graders");
});

test("entries are sorted, labelled and deduplicated", () => {
  const es = buildEntries(issue);
  assert.deepEqual(es.map(e => e.ts), es.map(e => e.ts).slice().sort());
  const count = l => es.filter(e => e.label === l).length;
  assert.equal(count("Created"), 1); assert.equal(es[0].sum, "Issue created as sub-issue of #10");
  assert.equal(count("Branch"), 1); assert.equal(count("PR"), 1);
  assert.equal(count("Commit"), 1, "the PR commit and its issue reference are one entry");
  assert.equal(count("Merge"), 1, "the merge commit is not shown twice");
  assert.equal(count("Eval run"), 3); assert.equal(count("Prompt"), 1); assert.equal(count("Interruption"), 1);
  assert.equal(count("Sub-agent"), 2, "a sub-agent's started and finished comments are one entry");
  assert.equal(count("Decision"), 1); assert.equal(count("Reference"), 1); assert.equal(count("Comment"), 1);
  assert.equal(count("Status"), 4); assert.equal(count("Review"), 1);
  assert.ok(es.every(e => LABELS[e.label]), "every label is a known label");
});

test("phases move forward through the issue's life", () => {
  const es = buildEntries(issue), phaseOf = sum => PHASES[es.find(e => e.sum.startsWith(sum)).ph];
  assert.equal(phaseOf("Issue created"), "Planning");
  assert.equal(phaseOf("Status set to Todo"), "Planning");
  assert.equal(phaseOf("issue-12-widget-rebuild"), "Build");
  assert.equal(phaseOf("Rebuild finished"), "Build");
  assert.equal(phaseOf("Evals authored"), "Evals");
  assert.equal(phaseOf("Run 3: PASS"), "Evals");
  assert.equal(phaseOf("#50 marked ready"), "Review");
  assert.equal(phaseOf("#50 merged"), "Merged");
  assert.equal(phaseOf("Issue closed"), "Merged");
  for (let i = 1; i < es.length; i++) assert.ok(es[i].ph >= es[i - 1].ph);
});

test("eval runs collect their milestones", () => {
  const { runs, frozen } = buildRuns(buildEntries(issue));
  assert.deepEqual(runs.map(r => [r.n, r.verdict]), [[1, "FAIL"], [2, "INCOMPLETE"], [3, "PASS"]]);
  assert.equal(frozen.length, 1);
  const [r1, r2, r3] = runs;
  assert.ok(r1.ms[0].text.startsWith("Evals authored"), "run 1 starts from the freeze");
  assert.deepEqual(r1.ms.slice(2).map(m => m.who), ["Claude", "You", "You", "Claude", "You"]);
  assert.equal(r2.end, null); assert.equal(r2.by, "shell");
  assert.equal(r3.skill, "widget"); assert.equal(r3.start, "2026-01-02T13:40:00Z");
  assert.equal(r3.ms[0].text, "Run started");
  assert.equal(r3.ms.length, 2, "nothing after hand-off to review is attached");
  assert.equal(meanScore(r1, "with").toFixed(2), "0.44"); assert.equal(meanScore(r2, "with"), null);
});

test("a sub-agent comment is parsed from its hidden block, and from its first line without one", () => {
  const ag = parseAgent('**Sub-agent finished: Explore** (x)\n\n<!-- work-timeline:subagent {"id":"a9","type":"Explore","status":"finished","started":"2026-01-02T10:00:00.500Z","finished":"2026-01-02T10:01:05Z","brief":"\\u003cb\\u003e --\\u003e","steps":[{"at":"2026-01-02T10:00:01.123Z","tool":"Read","text":"a.js"},null,"x"],"steps_dropped":2,"out_tokens":7} -->');
  assert.deepEqual([ag.id, ag.type, ag.status, ag.started, ag.brief, ag.stepsDropped, ag.outTokens], ["a9", "Explore", "finished", "2026-01-02T10:00:00Z", "<b> -->", 2, 7]);
  assert.deepEqual(ag.steps, [{ at: "2026-01-02T10:00:01Z", tool: "Read", text: "a.js" }]);
  const bare = parseAgent("**Sub-agent finished: reviewer** by hand <!-- work-timeline:subagent {broken -->");
  assert.deepEqual([bare.type, bare.status, bare.id, bare.steps.length], ["reviewer", "finished", "", 0]);
  assert.equal(parseAgent("**Fix applied** (subagent)"), null);
  assert.deepEqual([took(9), took(98), took(3725), took(null)], ["9 s", "1 min 38 s", "1 h 2 min", ""]);
});

test("sub-agents: start and finish merge into one entry at the start time", () => {
  const es = buildEntries(issue), subs = es.filter(e => e.label === "Sub-agent"), agents = buildAgents(es);
  assert.deepEqual(subs.map(e => [e.ts, e.sum]), [
    ["2026-01-02T11:10:02Z", "Explore finished · Find the widget tests · 5 steps · 1 min 38 s · $0.123"],
    ["2026-01-02T11:15:00Z", "general-purpose started, no end recorded"]]);
  assert.equal(PHASES[subs[0].ph], "Build");
  assert.deepEqual(agents.map(a => [a.key, a.done, a.secs, a.steps.length, a.stepsDropped]), [["12-a1", true, 98, 2, 3], ["12-a2", false, null, 0, 0]]);
  assert.equal(agents[0].result, "Two test files cover it. <script>alert(1)</script>");
  assert.equal(agents[0].brief, subs[0].body);
});

test("cost: main sessions, sub-agents and evals add up, and gaps are counted rather than hidden", () => {
  const es = buildEntries(issue), { runs } = buildRuns(es), agents = buildAgents(es), usage = es.filter(e => e.label === "Usage");
  assert.deepEqual(usage.map(e => [e.ts, e.sum]), [["2026-01-02T10:05:00Z", "Main session s1 · $4.20 · 40 responses"]], "a session's replaced comment is not counted twice, and the entry sits where the session began");
  assert.ok(usage[0].body.includes("claude-test-1: $4.20") && usage[0].body.includes("921,120 input tokens (900,000 read from cache, 21,000 written to it), 9,800 output tokens"));
  const c = buildCosts(es, runs, agents);
  assert.deepEqual([c.main, c.agents, c.evals, +c.total.toFixed(4), c.sessions], [4.2, 0.1234, 7.01, 11.3334, 1]);
  assert.deepEqual([c.missing, c.unpriced], [{ agents: 0, evals: 0 }, []]);
  const old = buildCosts([], [{ cost: null, verdict: "PASS" }, { cost: null, verdict: "INCOMPLETE" }], [{ done: true, cost: null, unpriced: [] }, { done: false, cost: null, unpriced: [] }, { done: true, cost: 1, unpriced: ["m-x"] }]);
  assert.deepEqual([old.total, old.sessions, old.missing, old.unpriced], [1, 0, { agents: 1, evals: 1 }, ["m-x"]]);
  assert.deepEqual([parseAgent("**Sub-agent finished: t**").cost, parseUsage("**Claude session usage** <!-- work-timeline:usage {bad -->").cost, parseUsage("nope")], [null, null, null]);
  assert.deepEqual([money(0), money(0.00061), money(0.0689), money(0.999), money(23.3191), money(1234.5)], ["$0.00", "$0.0006", "$0.069", "$1.00", "$23.32", "$1,234.50"]);
});

test("sub-agents: a resumed one keeps its first start and latest finish; a finish alone still shows", () => {
  const e = (ts, status, id, extra = {}) => ({ issue: 1, ts, label: "Sub-agent", sum: "", url: "u" + ts, kind: "subagent", agent: { ...parseAgent(`**Sub-agent ${status}: t**`), id, ...extra } });
  const out = mergeAgents([e("2026-01-02T10:00:00Z", "started", "r"), e("2026-01-02T10:05:00Z", "finished", "r", { result: "first" }), e("2026-01-02T10:06:00Z", "started", "r"),
    e("2026-01-02T10:09:00Z", "finished", "r", { result: "second" }), e("2026-01-02T11:00:00Z", "finished", "solo"), e("2026-01-02T12:00:00Z", "finished", ""), e("2026-01-02T12:30:00Z", "finished", "")]);
  assert.deepEqual(out.map(x => [x.ts, x.agent.result, x.agent.finished]), [["2026-01-02T10:00:00Z", "second", "2026-01-02T10:09:00Z"], ["2026-01-02T11:00:00Z", "", "2026-01-02T11:00:00Z"],
    ["2026-01-02T12:00:00Z", "", "2026-01-02T12:00:00Z"], ["2026-01-02T12:30:00Z", "", "2026-01-02T12:30:00Z"]]);
});

test("the tree nests sub-issues, attaches pull requests and skips drafts", () => {
  const t = buildTree(items);
  assert.deepEqual(t.roots, ["octo/demo#10", "octo/demo#20"]);
  assert.deepEqual(t.issues.get("octo/demo#10").children, ["octo/demo#11", "octo/demo#12"]);
  assert.deepEqual(descendants(t, "octo/demo#10"), ["octo/demo#10", "octo/demo#11", "octo/demo#12"]);
  assert.equal(t.issues.get("octo/demo#12").prs[0].n, 50, "by branch name");
  assert.equal(t.issues.get("octo/demo#11").prs[0].n, 51, "by closing reference");
  assert.deepEqual(t.fields.Campaign, ["Alpha", "Beta"]);
  assert.deepEqual(counts(t), { total: 4, by: { "In progress": 1, "Done": 1, "Todo": 1, "No status": 1 } });
  assert.ok(isDone(t.issues.get("octo/demo#12"))); assert.ok(!isDone(t.issues.get("octo/demo#20")));
});

test("refreshing one issue updates its title, state and status on the tree", () => {
  const t = buildTree(items), move = (createdAt, status, id) => ({ __typename: "ProjectV2ItemStatusChangedEvent", createdAt, status, project: { id } });
  const fresh = { title: "Gadget rebuild v2", state: "OPEN", closedAt: null, timelineItems: { nodes: [move("2026-01-03T10:00:00Z", "In Review", "P1"), move("2026-01-03T09:00:00Z", "In progress", "P1"), move("2026-01-03T11:00:00Z", "Shipped", "OTHER")] } };
  assert.equal(applyIssue(t, "octo/demo#11", fresh, "P1"), true);
  const i = t.issues.get("octo/demo#11");
  assert.deepEqual([i.title, i.status, i.fields.Status], ["Gadget rebuild v2", "In Review", "In Review"], "the latest move on this project wins; other projects are ignored");
  assert.equal(applyIssue(t, "octo/demo#11", fresh, "P1"), false, "nothing changed the second time");
  assert.equal(applyIssue(t, "octo/demo#20", { title: "Orphan", state: "CLOSED", closedAt: "2026-01-04T00:00:00Z", timelineItems: { nodes: [] } }, "P1"), true);
  assert.ok(isDone(t.issues.get("octo/demo#20")), "an issue closed with no status counts as done");
  assert.equal(applyIssue(t, "octo/demo#999", fresh, "P1"), false);
});

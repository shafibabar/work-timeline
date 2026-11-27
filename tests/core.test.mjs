import test from "node:test";
import assert from "node:assert/strict";
import { classifyComment, parseEval, LABELS } from "../js/classify.js";
import { buildEntries, buildRuns, PHASES, meanScore } from "../js/timeline.js";
import { buildTree, descendants, counts, isDone } from "../js/tree.js";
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

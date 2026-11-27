// Pure: turns one issue's GitHub data into sorted activity entries, assigns each a phase, and groups eval runs and sub-agents.
import { classifyComment, agentSummary, secsBetween } from "./classify.js";

export const PHASES = ["Planning", "Build", "Evals", "Review", "Merged"];
const login = a => (a && a.login) || "";
const short = oid => String(oid || "").slice(0, 7);

// A pull request belongs to an issue when it closes it or its branch is named issue-<n>-…; otherwise it only mentions it.
export function prBelongs(pr, n) {
  return new RegExp(`^issue-${n}-`).test(pr.headRefName || "") || ((pr.closingIssuesReferences || {}).nodes || []).some(i => i.number === n);
}

// issue: the GraphQL Issue node (see queries.js ISSUE_FIELDS). Returns entries sorted oldest first, each with a phase.
export function buildEntries(issue) {
  const n = issue.number, out = [], seenCommit = new Set(), mergedPrs = new Set();
  const add = (ts, label, sum, x = {}) => { if (ts) out.push({ issue: n, ts, label, sum, actor: x.actor || "", body: x.body || "", url: x.url || issue.url, kind: x.kind || "", eval: x.eval || null, agent: x.agent || null, usage: x.usage || null }); };

  add(issue.createdAt, "Created", issue.parent ? `Issue created as sub-issue of #${issue.parent.number}` : "Issue created", { actor: login(issue.author), body: issue.body || "" });
  for (const e of (issue.userContentEdits || {}).nodes || []) add(e.editedAt, "Issue edited", "Issue description edited", { actor: login(e.editor) });

  const nodes = (issue.timelineItems || {}).nodes || [];
  const prs = nodes.filter(t => t.__typename === "CrossReferencedEvent" && t.source && t.source.__typename === "PullRequest" && prBelongs(t.source, n)).map(t => t.source);
  for (const pr of prs) {
    const who = { actor: login(pr.author), url: pr.url };
    add(pr.createdAt, "Branch", `${pr.headRefName}, from ${pr.baseRefName}`, who);
    add(pr.createdAt, "PR", `#${pr.number} opened${pr.isDraft || ((pr.timelineItems || {}).nodes || []).length ? " as draft" : ""} → ${pr.baseRefName}`, { ...who, body: pr.title });
    for (const r of (pr.timelineItems || {}).nodes || []) add(r.createdAt, "Review", `#${pr.number} marked ready for review`, { actor: login(r.actor), url: pr.url });
    for (const r of (pr.reviews || {}).nodes || []) add(r.submittedAt, "Review", `#${pr.number} review: ${String(r.state || "").toLowerCase().replace(/_/g, " ")}`, { actor: login(r.author), url: pr.url });
    for (const c of (pr.commits || {}).nodes || []) {
      const k = c.commit; if (seenCommit.has(k.oid)) continue; seenCommit.add(k.oid);
      add(k.committedDate, "Commit", k.messageHeadline, { actor: login(k.author && k.author.user), url: k.url || pr.url, body: short(k.oid) });
    }
    if (pr.mergedAt) { mergedPrs.add(pr.number); add(pr.mergedAt, "Merge", `#${pr.number} merged into ${pr.baseRefName}`, who); }
    else if (pr.closedAt) add(pr.closedAt, "PR", `#${pr.number} closed without merging`, who);
  }

  for (const t of nodes) {
    const actor = login(t.actor || t.author);
    switch (t.__typename) {
      case "IssueComment": { const c = classifyComment(t.body); add(t.createdAt, c.label, c.sum, { actor, body: c.body, url: t.url, kind: c.kind, eval: c.eval, agent: c.agent, usage: c.usage }); break; }
      case "ClosedEvent": add(t.createdAt, "Closed/Reopened", "Issue closed", { actor }); break;
      case "ReopenedEvent": add(t.createdAt, "Closed/Reopened", "Issue reopened", { actor }); break;
      case "LabeledEvent": add(t.createdAt, "Label", `Label added: ${t.label.name}`, { actor }); break;
      case "UnlabeledEvent": add(t.createdAt, "Label", `Label removed: ${t.label.name}`, { actor }); break;
      case "RenamedTitleEvent": add(t.createdAt, "Issue edited", "Title changed", { actor, body: `${t.previousTitle}\n→ ${t.currentTitle}` }); break;
      case "AssignedEvent": add(t.createdAt, "Issue edited", "Assignee added", { actor }); break;
      case "ParentIssueAddedEvent": add(t.createdAt, "Sub-issue", `Added as sub-issue of #${t.parent.number}`, { actor, body: t.parent.title }); break;
      case "SubIssueAddedEvent": add(t.createdAt, "Sub-issue", `Sub-issue added: #${t.subIssue.number}`, { actor, body: t.subIssue.title }); break;
      case "SubIssueRemovedEvent": add(t.createdAt, "Sub-issue", `Sub-issue removed: #${t.subIssue.number}`, { actor, body: t.subIssue.title }); break;
      case "AddedToProjectV2Event": add(t.createdAt, "Status", "Added to the project", { actor }); break;
      case "ProjectV2ItemStatusChangedEvent": add(t.createdAt, "Status", t.previousStatus ? `${t.previousStatus} → ${t.status}` : `Status set to ${t.status}`, { actor, kind: `status:${t.status}` }); break;
      case "CrossReferencedEvent":
        if (t.source && t.source.number && !(t.source.__typename === "PullRequest" && prBelongs(t.source, n)))
          add(t.createdAt, "Reference", `Mentioned in ${t.source.__typename === "PullRequest" ? "PR " : ""}#${t.source.number}`, { actor, body: t.source.title, url: t.source.url });
        break;
      case "ReferencedEvent": {
        const k = t.commit; if (!k || seenCommit.has(k.oid)) break; seenCommit.add(k.oid);
        const merge = /^Merge pull request #(\d+)/.exec(k.messageHeadline || "");
        if (merge && mergedPrs.has(+merge[1])) break;           // already shown as the PR's merge
        add(t.createdAt, merge ? "Merge" : "Commit", k.messageHeadline, { actor, url: k.url, body: short(k.oid) });
        break;
      }
    }
  }
  const merged = mergeUsage(mergeAgents(out));
  merged.sort((a, b) => a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);
  return assignPhases(merged);
}

// A sub-agent posts a "started" comment and later a "finished" one. They become one entry, placed where the sub-agent started.
// A sub-agent that was killed never posts the second comment, so its entry stays as "started, no end recorded".
export function mergeAgents(entries) {
  const byId = new Map(), idOf = e => e.agent.id || `${e.url} ${e.ts}`;
  for (const e of entries) {
    if (!e.agent) continue;
    const g = byId.get(idOf(e)) || { start: null, end: null };
    if (e.agent.status === "finished") { if (!g.end || e.ts > g.end.ts) g.end = e; }       // a resumed sub-agent finishes again: keep the latest
    else if (!g.start || e.ts < g.start.ts) g.start = e;
    byId.set(idOf(e), g);
  }
  const keep = new Set();
  for (const [id, { start, end }] of byId) {
    const e = end || start, ag = { ...e.agent, id };
    ag.started = (end && end.agent.started) || (start && (start.agent.started || start.ts)) || e.ts;
    ag.finished = end ? end.agent.finished || end.ts : "";
    if (ag.finished && ag.finished < ag.started) ag.started = ag.finished;
    e.agent = ag; e.ts = ag.started; e.sum = agentSummary(ag); keep.add(e);
  }
  return entries.filter(e => !e.agent || keep.has(e));
}

// A session's usage comment is edited as the session goes on, so there is normally one per session. If the hook had to post a
// replacement, the one that reaches furthest wins. The entry sits where the session's work on the issue began.
export function mergeUsage(entries) {
  const best = new Map(), idOf = e => e.usage.session || `${e.url} ${e.ts}`;
  for (const e of entries) {
    if (!e.usage) continue;
    const b = best.get(idOf(e));
    if (!b || (e.usage.updated || e.ts) > (b.usage.updated || b.ts)) best.set(idOf(e), e);
  }
  for (const e of best.values()) if (e.usage.started) e.ts = e.usage.started;
  return entries.filter(e => !e.usage || best.get(idOf(e)) === e);
}

// What the work cost, in dollars at list prices: the main sessions, the sub-agents and the eval runs.
// `missing` counts the pieces that have no cost recorded; `unpriced` names models the hooks had no price for.
export function buildCosts(entries, runs, agents) {
  const sum = xs => xs.reduce((s, x) => s + (x || 0), 0), sessions = entries.filter(e => e.usage).map(e => e.usage);
  const c = { main: sum(sessions.map(u => u.cost)), agents: sum(agents.map(a => a.cost)), evals: sum(runs.map(r => r.cost)),
    sessions: sessions.length, missing: { agents: agents.filter(a => a.done && a.cost == null).length, evals: runs.filter(r => r.cost == null && r.verdict !== "INCOMPLETE").length },
    unpriced: [...new Set([...sessions, ...agents].flatMap(x => x.unpriced))].sort() };
  c.total = c.main + c.agents + c.evals;
  return c;
}

// entries (one or many issues, any order) -> sub-agents, oldest first
export function buildAgents(entries) {
  return entries.filter(e => e.agent).map(e => ({ ...e.agent, key: `${e.issue}-${e.agent.id}`, issue: e.issue, url: e.url, done: e.agent.status === "finished",
    secs: e.agent.status === "finished" ? secsBetween(e.agent.started, e.agent.finished) : null }))
    .sort((a, b) => a.started < b.started ? -1 : a.started > b.started ? 1 : 0);
}

// Phases only move forward. Each starts at the first entry that signals it.
export function assignPhases(entries) {
  let ph = 0;
  for (const e of entries) {
    const st = e.kind.startsWith("status:") ? e.kind.slice(7).toLowerCase() : "";
    if (ph < 1 && (["Branch", "PR", "Commit"].includes(e.label) || st === "in progress")) ph = 1;
    if (ph < 2 && (e.label === "Eval run" || e.kind === "frozen")) ph = 2;
    if (ph < 3 && (st === "in review" || (e.label === "Review" && /ready for review/.test(e.sum)))) ph = 3;
    if (ph < 4 && (e.label === "Merge" || (e.label === "Closed/Reopened" && e.sum === "Issue closed") || st === "done")) ph = 4;
    if (e.label === "Closed/Reopened" && e.sum === "Issue reopened") ph = Math.min(ph, 1);
    e.ph = ph;
  }
  return entries;
}

const WHO = { prompt: "You", interruption: "You", decision: "You", eval: "Runner" };
const STEP_KINDS = new Set(["frozen", "diagnosis", "fix", "grader-change", "decision", "prompt", "interruption"]);

// entries (one or many issues, any order) -> { runs: oldest first, frozen: [{issue, ts, text}] }
// A run collects what led to it and what followed it, up to the next run or the hand-off to review.
export function buildRuns(entries) {
  const runs = [], frozen = [], byIssue = new Map();
  for (const e of entries) { if (!byIssue.has(e.issue)) byIssue.set(e.issue, []); byIssue.get(e.issue).push(e); }
  for (const [issue, list] of byIssue) {
    list.sort((a, b) => a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);
    let cur = null, pending = [], open = false;
    for (const e of list) {
      const step = { ts: e.ts, who: WHO[e.kind] || "Claude", text: e.label === "Commit" ? `Commit: ${e.sum}` : e.label === "Prompt" ? `Prompt: ${e.sum}` : e.sum, body: e.label === "Commit" || e.kind === "prompt" ? "" : e.body, url: e.url };
      if (e.kind === "frozen") { frozen.push({ issue, ts: e.ts, text: e.sum }); open = true; }
      if (e.eval) {
        const ev = e.eval;
        const own = (ev.milestones || []).map(m => ({ ts: m.at, who: "Runner", text: m.text, body: m.detail || "", url: e.url }));
        cur = { id: `${issue}-${ev.n}`, issue, n: ev.n, verdict: ev.verdict, ts: e.ts, start: ev.started || null, end: ev.finished || (ev.verdict === "INCOMPLETE" ? null : e.ts),
          passed: ev.passed, total: ev.total, delta: ev.delta, cost: ev.cost, by: ev.by || "", skill: ev.skill || "", graders: ev.graders || "", cases: ev.cases || [], url: e.url,
          ms: [...pending, ...own, { ts: e.ts, who: "Runner", text: ev.verdict === "INCOMPLETE" ? "Run started. No result recorded yet." : `Result recorded: ${e.sum}`, body: e.body, url: e.url }] };
        runs.push(cur); pending = []; open = true;
      } else if (/^status:in review$/i.test(e.kind) || e.label === "Merge" || e.label === "Closed/Reopened") { cur = null; open = false; pending = []; }
      else if (open && (STEP_KINDS.has(e.kind) || e.label === "Commit")) (cur ? cur.ms : pending).push(step);
    }
  }
  runs.sort((a, b) => a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);
  return { runs, frozen };
}

export const meanScore = (run, key) => run.cases.length ? run.cases.reduce((s, c) => s + (c[key] || 0), 0) / run.cases.length : null;

// Pure: turns an issue comment into an activity label, a one-line summary, and (for eval runs and sub-agents) parsed results.
// The rules key on the bold first line of a comment. Add a row to RULES to teach the page a new convention.

// label -> [colour group, icon]
export const LABELS = {
  "Created": ["gh", "✚"], "Issue edited": ["gh", "✎"], "Status": ["gh", "⇄"], "Sub-issue": ["gh", "⤷"],
  "Label": ["gh", "#"], "Reference": ["gh", "↗"], "Closed/Reopened": ["gh", "✓"],
  "Comment": ["talk", "❝"], "Decision": ["talk", "⚑"], "Work record": ["talk", "≡"],
  "Prompt": ["claude", "❯"], "Interruption": ["claude", "‖"], "Sub-agent": ["claude", "⧉"], "Usage": ["claude", "$"],
  "Branch": ["code", "⑂"], "PR": ["code", "⇡"], "Commit": ["code", "●"], "Review": ["code", "◎"], "Merge": ["code", "⇥"],
  "Eval run": ["eval", "◆"],
};

// [label, first-line pattern, kind]
const RULES = [
  ["Prompt", /^\*\*Claude prompt\*\*/i, "prompt"],
  ["Interruption", /^\*\*Interruption\*\*/i, "interruption"],
  ["Decision", /^\*\*(Decisions?|Approved|Go)\s*\(/i, "decision"],
  ["Work record", /^\*\*Decision applied/i, "fix"],
  ["Work record", /^\*\*Evals authored/i, "frozen"],
  ["Work record", /^\*\*Run \d+ diagnosis/i, "diagnosis"],
  ["Work record", /^\*\*Fix applied/i, "fix"],
  ["Work record", /^\*\*Eval changes after freeze/i, "grader-change"],
  ["Work record", /^\*\*(Rebuild finished|Discovery|Synthesis)/i, "record"],
  ["Work record", /^#+\s.*check-in/i, "record"],
];

const EVAL = /^\*\*Eval run (\d+):\s*(PASS|FAIL|INVALID|INCOMPLETE|started)/i;
const STRUCT = /<!--\s*work-timeline:eval\s+([\s\S]*?)\s*-->/;
const AGENT = /^\*\*Sub-agent (started|finished):?\s*([^*]*)\*\*/i;
const STRUCT_AGENT = /<!--\s*work-timeline:subagent\s+([\s\S]*?)\s*-->/;
const USAGE = /^\*\*Claude session usage\*\*/i;
const STRUCT_USAGE = /<!--\s*work-timeline:usage\s+([\s\S]*?)\s*-->/;
const HIDDEN = /<!--[\s\S]*?-->/g;

export const plain = s => String(s || "").replace(/\*\*|__|`/g, "").replace(/^#+\s*/, "").trim();
const firstLine = body => String(body || "").trim().split(/\r?\n/)[0];
const clip = (s, n = 160) => s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
const num = s => parseFloat(String(s).replace("−", "-"));
const signed = d => (d >= 0 ? "+" : "−") + Math.abs(d).toFixed(2);

// Eval-run comment -> { n, verdict, passed, total, delta, cost, cases, started, finished, by, skill, freeze, graders, milestones }
export function parseEval(body) {
  const m = EVAL.exec(firstLine(body));
  if (!m) return null;
  const ev = { n: +m[1], verdict: m[2].toUpperCase() === "STARTED" ? "INCOMPLETE" : m[2].toUpperCase(), cases: [], milestones: [] };
  const text = String(body).replace(HIDDEN, "");
  let x;
  if ((x = /(\d+)\/(\d+) cases/.exec(text))) { ev.passed = +x[1]; ev.total = +x[2]; }
  if ((x = /mean delta\s+([+\-−]?\d+(?:\.\d+)?)/i.exec(text))) ev.delta = num(x[1]);
  if ((x = /\$(\d+(?:\.\d+)?)/.exec(text))) ev.cost = +x[1];
  const at = text.search(/with\s*\/\s*without:/i);
  if (at >= 0) {
    const seg = text.slice(at).split(/\.\s+[A-Z]/)[0];
    for (const c of seg.matchAll(/([A-Za-z][\w-]*)\s+\**(\d(?:\.\d+)?)\**\/\**(\d(?:\.\d+)?)/g)) {
      if (!/^with(out)?$/i.test(c[1])) ev.cases.push({ name: c[1], with: +c[2], without: +c[3] });
    }
  }
  const s = STRUCT.exec(String(body));
  if (s) {
    try {
      const j = JSON.parse(s[1]);
      for (const k of ["passed", "total", "delta", "cost", "started", "finished", "by", "skill", "freeze", "graders"]) if (j[k] != null) ev[k] = j[k];
      if (j.verdict) ev.verdict = String(j.verdict).toUpperCase();
      if (Array.isArray(j.cases)) ev.cases = j.cases;
      if (Array.isArray(j.milestones)) ev.milestones = j.milestones;
    } catch (e) { /* a malformed block falls back to the first line */ }
  }
  return ev;
}

export function evalSummary(ev) {
  if (ev.verdict === "INCOMPLETE") return `Run ${ev.n}: started, no result recorded`;
  return [`Run ${ev.n}: ${ev.verdict}`, ev.total != null ? `${ev.passed}/${ev.total} cases` : null,
    ev.delta != null ? `mean delta ${signed(ev.delta)}` : null, ev.cost != null ? `$${ev.cost.toFixed(2)}` : null].filter(Boolean).join(" · ");
}

// Dollars: two decimals from a dollar up, more below so that small sub-agents do not all read "$0.00".
export const money = v => "$" + (v >= 0.995 || v === 0 ? v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v >= 0.01 ? v.toFixed(3) : v.toFixed(4));
const TOKENS = ["in", "out", "cache_read", "cache_write"];
// The cost fields the hooks write: { cost, tokens, unpriced } -> cost is null when it was not recorded (older comments) .
function spend(j) {
  const tokens = Object.fromEntries(TOKENS.map(k => [k, j.tokens && Number.isFinite(+j.tokens[k]) ? +j.tokens[k] : 0]));
  return { cost: typeof j.cost === "number" && Number.isFinite(j.cost) ? j.cost : null, tokens, unpriced: Array.isArray(j.unpriced) ? j.unpriced.map(String) : [] };
}

// Main-session usage comment (written by hooks/log-usage.py) -> { session, cost, tokens, unpriced, responses, models: [{name, cost, tokens}], started, updated }
export function parseUsage(body) {
  if (!USAGE.test(firstLine(body))) return null;
  const u = { session: "", responses: 0, models: [], started: "", updated: "", ...spend({}) };
  const s = STRUCT_USAGE.exec(String(body));
  if (s) {
    try {
      const j = JSON.parse(s[1]);
      Object.assign(u, spend(j), { session: String(j.session || ""), responses: Number.isFinite(+j.responses) ? +j.responses : 0, started: whole(j.started), updated: whole(j.updated) });
      if (j.models && typeof j.models === "object") u.models = Object.entries(j.models).filter(([, m]) => m && typeof m === "object").map(([name, m]) => ({ name, ...spend({ cost: m.cost, tokens: m }) }));   // a model's token counts sit beside its cost
    } catch (e) { /* a malformed block leaves the cost unknown */ }
  }
  return u;
}
const count = n => n.toLocaleString("en-US");
export function usageSummary(u) {
  return [`Main session${u.session ? " " + u.session : ""}`, u.cost == null ? "cost not recorded" : money(u.cost), `${count(u.responses)} ${u.responses === 1 ? "response" : "responses"}`].join(" · ");
}
export const tokenLine = t => `${count(t.in + t.cache_read + t.cache_write)} input tokens (${count(t.cache_read)} read from cache, ${count(t.cache_write)} written to it), ${count(t.out)} output tokens`;

const whole = ts => String(ts || "").replace(/\.\d+Z$/, "Z");   // GitHub's times have no fractions of a second; match them
export const secsBetween = (a, b) => { const s = Math.round((new Date(b) - new Date(a)) / 1000); return Number.isFinite(s) && s >= 0 ? s : null; };
export function took(s) {
  if (s == null) return "";
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`;
}

// Sub-agent comment -> { id, type, status: "started" | "finished", description, model, started, finished, brief, steps, stepsDropped, result, outTokens, depth, phase }
// The first line gives the type and status; the hidden block (written by hooks/log-subagent.py) gives the rest.
export function parseAgent(body) {
  const m = AGENT.exec(firstLine(body));
  if (!m) return null;
  const ag = { id: "", type: m[2].trim() || "agent", status: m[1].toLowerCase(), description: "", model: "", started: "", finished: "", brief: "", steps: [], stepsDropped: 0, result: "", outTokens: 0, depth: 1, phase: "", ...spend({}) };
  const s = STRUCT_AGENT.exec(String(body));
  if (s) {
    try {
      const j = JSON.parse(s[1]);
      for (const k of ["id", "type", "description", "model", "brief", "result", "phase"]) if (j[k] != null) ag[k] = String(j[k]);
      for (const k of ["started", "finished"]) if (j[k] != null) ag[k] = whole(j[k]);
      for (const [k, from] of [["stepsDropped", "steps_dropped"], ["outTokens", "out_tokens"], ["depth", "depth"]]) if (Number.isFinite(+j[from])) ag[k] = +j[from];
      Object.assign(ag, spend(j));
      if (Array.isArray(j.steps)) ag.steps = j.steps.filter(x => x && typeof x === "object").map(x => ({ at: whole(x.at), tool: String(x.tool || "tool"), text: String(x.text || "") }));
    } catch (e) { /* a malformed block falls back to the first line */ }
  }
  return ag;
}

export function agentSummary(ag) {
  if (ag.status !== "finished") return `${ag.type} started, no end recorded`;
  const n = ag.steps.length + ag.stepsDropped;
  return [`${ag.type} finished`, ag.description, `${n} ${n === 1 ? "step" : "steps"}`, took(secsBetween(ag.started, ag.finished)), ag.cost != null && !ag.unpriced.length ? money(ag.cost) : ""].filter(Boolean).join(" · ");
}

// Comment body -> { label, kind, sum, body, eval?, agent?, usage? }
export function classifyComment(body) {
  const line = firstLine(body), shown = String(body || "").replace(HIDDEN, "").trim();
  const ev = parseEval(body);
  if (ev) return { label: "Eval run", kind: "eval", sum: evalSummary(ev), body: shown, eval: ev };
  const ag = parseAgent(body);
  if (ag) return { label: "Sub-agent", kind: "subagent", sum: clip(agentSummary(ag)), body: ag.brief, agent: ag };
  const us = parseUsage(body);
  if (us) return { label: "Usage", kind: "usage", sum: usageSummary(us), usage: us,
    body: [...us.models.map(m => `${m.name}: ${m.cost == null || us.unpriced.includes(m.name) ? "no known price" : money(m.cost)}\n${tokenLine(m.tokens)}`),
      "Priced at Anthropic's published API prices. Sub-agents and eval runs are counted separately."].join("\n\n") };
  for (const [label, re, kind] of RULES) {
    if (!re.test(line)) continue;
    if (kind === "prompt") {
      const quoted = shown.split(/\r?\n/).filter(l => l.startsWith(">")).map(l => l.replace(/^>\s?/, "")).join("\n").trim();
      return { label, kind, sum: clip(`“${quoted.split("\n")[0] || "(empty prompt)"}”`), body: quoted };
    }
    if (kind === "interruption") return { label, kind, sum: "Turn interrupted by user", body: "" };
    return { label, kind, sum: clip(plain(line)), body: shown };
  }
  return { label: "Comment", kind: "comment", sum: clip(plain(line) || "(empty comment)"), body: shown };
}

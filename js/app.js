// Wires the page together: token screen, project choice, issue tree, timeline, evals and sub-agents.
// All GitHub text is added to the page as text, never as HTML.
import { client, GitHubError } from "./github.js";
import * as Q from "./queries.js";
import { buildTree, descendants, counts, isDone, applyIssue } from "./tree.js";
import { buildEntries, buildRuns, buildAgents, buildCosts, PHASES, meanScore } from "./timeline.js";
import { LABELS, took, money, tokenLine } from "./classify.js";

const $ = id => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* nothing to remove */ } },
};
const S = { gql: null, projects: [], project: null, tree: null, sel: null, tab: "timeline", off: new Set(), open: new Set(), openRun: null, openAgent: null,
  cache: new Map(), issueAt: new Map(), fetchedAt: null, group: "", seq: 0, loading: "", error: "" };
const STALE_MS = 15 * 60 * 1000;
const WHO = { Runner: "eval", Claude: "talk", You: "claude" };
const PREFERRED = ["Campaign", "Work-Type", "Guild", "Priority"];

// ---------- small helpers ----------
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "on") for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === "style") for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
    else if (v === true) el.setAttribute(k, ""); else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}
const ext = (url, text) => /^https:\/\/github\.com\//.test(url || "") ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, text) : null;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = n => String(n).padStart(2, "0");
const fmtDay = ts => { const d = new Date(ts); return `${d.getDate()} ${MON[d.getMonth()]}`; };
const fmtDayY = ts => `${fmtDay(ts)} ${new Date(ts).getFullYear()}`;
const fmtTime = ts => new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const fmtStamp = ts => `${fmtDay(ts)}, ${fmtTime(ts)}`;
const localDate = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const mins = (a, b) => Math.round((new Date(b) - new Date(a)) / 60000);
function span(m) { if (m < 1) return "a moment"; if (m < 60) return `${m} min`; if (m < 1440) return `${Math.floor(m / 60)} h ${m % 60} min`; return `${Math.floor(m / 1440)} d ${Math.floor(m % 1440 / 60)} h`; }
const signed = d => (d >= 0 ? "+" : "−") + Math.abs(d).toFixed(2);
const tile = (v, l) => h("div", { class: "tile" }, h("b", {}, v), h("span", { class: "lbl" }, l));
function dotClass(i) { return isDone(i) ? "dot done" : /progress|review|test|planning|merge/i.test(i.status) ? "dot prog" : "dot"; }
function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3200); }
const issueOf = key => S.tree.issues.get(key);

// ---------- token screen ----------
function showGate(msg) {
  $("app").hidden = true; $("gate").hidden = false; $("gate-msg").textContent = msg || ""; $("token").value = ""; $("token").focus();
}
async function start(token) {
  S.gql = client(token);
  const { projects } = await Q.listProjects(S.gql);
  S.projects = projects.filter(p => !p.closed);
  if (!S.projects.length) throw new GitHubError("This token works, but it cannot see any GitHub Projects. Check that it has the “read:project” permission.", "auth");
  $("gate").hidden = true; $("app").hidden = false;
  $("project").replaceChildren(...S.projects.map(p => h("option", { value: p.id }, p.title)));
  const last = store.get("wt-project");
  $("project").value = S.projects.some(p => p.id === last) ? last : S.projects[0].id;
  await loadProject($("project").value);
}
function fail(e) {
  if (e instanceof GitHubError && e.kind === "auth") { store.del("wt-token"); showGate(e.message); return; }
  S.loading = ""; S.error = e.message || String(e); renderRight(); toast(S.error);
}

// ---------- loading the board ----------
async function loadProject(id) {
  S.project = S.projects.find(p => p.id === id); store.set("wt-project", id);
  S.tree = null; S.sel = null; S.cache.clear(); S.open = new Set(); S.error = "";
  let cached = null;
  try { cached = JSON.parse(store.get("wt-items-" + id) || "null"); } catch (e) { cached = null; }
  if (cached && Array.isArray(cached.nodes)) {
    useItems(cached.nodes, cached.at);
    if (Date.now() - cached.at > STALE_MS) refreshItems(); // quietly bring an old copy up to date
  } else await refreshItems();
}
async function refreshItems() {
  const seq = ++S.seq, id = S.project.id;
  try {
    const nodes = await Q.fetchItems(S.gql, id, (n, total) => { if (seq === S.seq) $("fetched").textContent = `Loading the board: ${n} of ${total}`; });
    if (seq !== S.seq) return;
    if (!store.set("wt-items-" + id, JSON.stringify({ at: Date.now(), nodes }))) store.del("wt-items-" + id);
    S.cache.clear(); useItems(nodes, Date.now());
  } catch (e) { if (seq === S.seq) { $("fetched").textContent = ""; fail(e); } }
}
function useItems(nodes, at) {
  S.tree = buildTree(nodes); S.fetchedAt = at;
  $("fetched").textContent = `Last fetched ${fmtStamp(at)}`;
  const c = counts(S.tree);
  $("counts").replaceChildren(h("span", {}, h("b", {}, c.total.toLocaleString("en-US")), " issues"),
    ...Object.entries(c.by).sort((a, b) => b[1] - a[1]).map(([k, v]) => h("span", {}, h("b", {}, v.toLocaleString("en-US")), " " + k)));
  buildFilters();
  const want = S.sel || store.get("wt-sel-" + S.project.id);
  const first = [...S.tree.issues.values()].find(i => /progress/i.test(i.status)) || S.tree.issues.get(S.tree.roots[0]);
  S.sel = S.tree.issues.has(want) ? want : first ? first.key : null;
  if (S.sel) reveal(S.sel);
  renderTree(); loadSelection();
}

// ---------- left: filters + tree ----------
function buildFilters() {
  const f = S.tree.fields, names = PREFERRED.filter(n => f[n]).slice(0, 3), keep = {};
  document.querySelectorAll("#filters select").forEach(s => { keep[s.id] = s.value; });
  const sel = (id, label, opts) => [h("label", { class: "lbl", for: id }, label), h("select", { id, on: { input: renderTree } }, opts)];
  S.group = f.Campaign ? "Campaign" : "";
  $("filters").replaceChildren(
    ...sel("f-Status", "Status", [h("option", { value: "open" }, "Open only"), h("option", { value: "all" }, "All"), ...(f.Status || []).map(v => h("option", {}, v))]),
    ...names.flatMap(n => sel("f-" + n, n.replace(/-/g, " "), [h("option", { value: "" }, "All"), ...f[n].map(v => h("option", {}, v))])));
  for (const [id, v] of Object.entries(keep)) { const s = $(id); if (s && [...s.options].some(o => o.value === v)) s.value = v; }
}
function matches(i) {
  const q = $("q-issues").value.trim().toLowerCase();
  if (q && !(`#${i.n} ${i.title}`.toLowerCase().includes(q))) return false;
  for (const s of document.querySelectorAll("#filters select")) {
    const name = s.id.slice(2), v = s.value;
    if (name === "Status") { if (v === "open" ? isDone(i) : v !== "all" && i.status !== v) return false; }
    else if (v && i.fields[name] !== v) return false;
  }
  return true;
}
function visibleSet() {
  const vis = new Set();
  const walk = key => { const i = issueOf(key); let any = matches(i); for (const c of i.children) if (walk(c)) any = true; if (any) vis.add(key); return any; };
  S.tree.roots.forEach(walk);
  return vis;
}
function reveal(key) {
  let i = issueOf(key);
  while (i && i.parentKey) { S.open.add(i.parentKey); i = issueOf(i.parentKey); }
  if (i && S.group) S.open.add("g:" + (i.fields[S.group] || "None"));
}
function toggle(k) { S.open.has(k) ? S.open.delete(k) : S.open.add(k); renderTree(); }
function renderTree() {
  if (!S.tree) return;
  const vis = visibleSet(), searching = !!$("q-issues").value.trim();
  const isOpen = k => searching || S.open.has(k);
  const node = key => {
    const i = issueOf(key), ch = i.children.filter(c => vis.has(c)), open = isOpen(key);
    return h("li", {},
      h("div", { class: "row" + (S.sel === key ? " on" : "") },
        ch.length ? h("button", { class: "tw", type: "button", "aria-label": open ? "Collapse" : "Expand", on: { click: () => toggle(key) } }, open ? "▾" : "▸") : h("span", { class: "tw" }),
        h("button", { class: "pick", type: "button", on: { click: () => select(key) } },
          h("i", { class: dotClass(i), title: i.status || i.state }), h("span", { class: "n" }, "#" + i.n), h("span", { class: "t" }, i.title))),
      ch.length && open ? h("ul", {}, ch.map(node)) : null);
  };
  const roots = S.tree.roots.filter(k => vis.has(k));
  let out;
  if (!roots.length) out = [h("li", { class: "note" }, "No issues match these filters.")];
  else if (!S.group) out = roots.map(node);
  else {
    const groups = new Map();
    for (const k of roots) { const g = issueOf(k).fields[S.group] || "None"; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(k); }
    out = [...groups.keys()].sort().map(g => { const open = isOpen("g:" + g), list = groups.get(g);
      return h("li", {}, h("div", { class: "camp" },
        h("button", { type: "button", "aria-label": open ? "Collapse" : "Expand", on: { click: () => toggle("g:" + g) } }, open ? "▾" : "▸"), g,
        h("span", { class: "lbl num" }, String(list.length))), open ? h("ul", {}, list.map(node)) : null); });
  }
  $("tree").replaceChildren(...out);
}

// ---------- right: loading the selected issue ----------
function select(key) { S.sel = key; S.tab = "timeline"; S.openRun = null; S.openAgent = null; store.set("wt-sel-" + S.project.id, key); reveal(key); renderTree(); loadSelection(); }
const scopeKeys = () => $("incl").checked ? descendants(S.tree, S.sel) : [S.sel];
async function loadSelection() {
  if (!S.sel) { renderRight(); return; }
  const seq = ++S.seq, missing = scopeKeys().filter(k => !S.cache.has(k));
  S.error = "";
  if (missing.length) {
    S.loading = missing.length === 1 ? "Loading activity from GitHub…" : `Loading activity for ${missing.length} issues…`; renderRight();
    try {
      const got = await Q.fetchIssues(S.gql, missing.map(k => ({ repo: issueOf(k).repo, n: issueOf(k).n })),
        (d, t) => { if (seq === S.seq && t > 1) { S.loading = `Loading activity: ${d} of ${t} issues`; const el = $("tl").firstChild; if (el) el.textContent = S.loading; } });
      let changed = false;
      got.forEach((issue, i) => { const entries = buildEntries(issue); for (const e of entries) e.key = missing[i]; S.cache.set(missing[i], entries); S.issueAt.set(missing[i], Date.now());
        if (applyIssue(S.tree, missing[i], issue, S.project.id)) changed = true; });
      if (changed && seq === S.seq) renderTree();
    } catch (e) { if (seq === S.seq) fail(e); return; }
    if (seq !== S.seq) return;
  }
  S.loading = ""; renderRight();
}
const scopeEntries = () => scopeKeys().flatMap(k => S.cache.get(k) || []);
// Fetches the selected issue (and its sub-issues, when included) again, leaving the rest of the board as it is.
function refreshIssue() {
  if (!S.sel || S.loading) return;
  for (const k of scopeKeys()) { S.cache.delete(k); S.issueAt.delete(k); }
  loadSelection();
}

// ---------- right: rendering ----------
function renderHead() {
  const i = issueOf(S.sel), pr = i.prs[0];
  $("ihead").replaceChildren(
    h("h2", {}, `#${i.n}  ${i.title}`),
    h("div", { class: "meta" },
      h("span", { class: "pill" + (dotClass(i) === "dot prog" ? " prog" : "") }, i.status || i.state.toLowerCase()),
      i.parentKey ? h("span", {}, "Parent ", h("button", { class: "link", type: "button", on: { click: () => select(i.parentKey) } }, "#" + issueOf(i.parentKey).n)) : null,
      pr ? h("span", {}, ext(pr.url, "PR #" + pr.n) || "PR #" + pr.n) : null,
      pr && pr.head ? h("span", {}, "Branch ", h("code", {}, pr.head)) : null,
      h("span", {}, PREFERRED.map(n => i.fields[n]).filter(Boolean).join(" · ")),
      ext(i.url, "Open on GitHub ↗")));
}
function renderSummary(entries, runs, agents, costs) {
  const i = issueOf(S.sel), days = Math.max(1, Math.ceil(mins(i.createdAt, i.closedAt || new Date().toISOString()) / 1440));
  const count = l => entries.filter(e => e.label === l).length;
  $("tiles").replaceChildren(tile(String(days), (days === 1 ? "day " : "days ") + (i.closedAt ? "to close" : "open")), tile(String(count("Prompt")), "prompts"),
    tile(String(count("Interruption")), "interruptions"), tile(String(agents.length), agents.length === 1 ? "sub-agent" : "sub-agents"), tile(String(runs.length), "eval runs"), tile(money(costs.total), "total cost"));
  const gaps = [!costs.sessions ? "no main-session usage is recorded" : "", costs.missing.agents ? `${costs.missing.agents} ${costs.missing.agents === 1 ? "sub-agent has" : "sub-agents have"} no cost recorded` : "",
    costs.missing.evals ? `${costs.missing.evals} ${costs.missing.evals === 1 ? "eval run has" : "eval runs have"} no cost recorded` : "", costs.unpriced.length ? `no known price for ${costs.unpriced.join(", ")}` : ""].filter(Boolean);
  $("costline").replaceChildren("Total cost ", h("b", {}, money(costs.total)), " = main session ", h("b", {}, money(costs.main)), " + sub-agents ", h("b", {}, money(costs.agents)), " + evals ", h("b", {}, money(costs.evals)),
    ". Main session and sub-agents are priced at Anthropic's published API prices; eval cost is as each run reported it.", gaps.length ? ` Not included: ${gaps.join("; ")}.` : "");
  const ks = i.children.map(issueOf);
  $("subprog").replaceChildren(...(ks.length ? [h("span", { class: "lbl" }, `Sub-issues · ${ks.filter(isDone).length} of ${ks.length} done`),
    ...ks.map(k => h("button", { type: "button", title: `${k.title} · ${k.status || k.state}`, on: { click: () => select(k.key) } }, h("i", { class: dotClass(k) }), "#" + k.n))] : []));
}
function renderChips() {
  $("chips").replaceChildren(...Object.entries(LABELS).map(([l, [g]]) =>
    h("button", { class: `chip g-${g}`, type: "button", "aria-pressed": String(!S.off.has(l)),
      on: { click: () => { S.off.has(l) ? S.off.delete(l) : S.off.add(l); renderChips(); renderTimeline(scopeEntries()); } } }, l)));
}
function renderTimeline(entries) {
  if (S.loading || S.error) { $("tl").replaceChildren(h("div", { class: "note" + (S.error ? " err" : "") }, S.error || S.loading)); return; }
  const keys = scopeKeys(), q = $("q-tl").value.trim().toLowerCase(), from = $("d-from").value, to = $("d-to").value;
  const firstOf = k => ((S.cache.get(k) || [])[0] || {}).ts || "";
  const rank = Object.fromEntries([...keys].sort((a, b) => firstOf(a) < firstOf(b) ? -1 : firstOf(a) > firstOf(b) ? 1 : 0).map((k, i) => [k, i]));
  const evs = entries.filter(e => !S.off.has(e.label) && (!q || `${e.label} ${e.sum} ${e.body}`.toLowerCase().includes(q))
    && (!from || localDate(e.ts) >= from) && (!to || localDate(e.ts) <= to));
  evs.sort((a, b) => rank[a.key] - rank[b.key] || (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  if ($("order").value === "new") evs.reverse();
  const groups = [];
  for (const e of evs) { const g = groups[groups.length - 1]; if (g && g.key === e.key && g.ph === e.ph) g.evs.push(e); else groups.push({ key: e.key, ph: e.ph, evs: [e] }); }
  let k = 0;
  const out = groups.map(g => {
    const ts = g.evs.map(e => e.ts).sort(), nruns = g.evs.filter(e => e.label === "Eval run").length;
    return h("section", { class: "phase" },
      h("div", { class: "phasehd" }, h("div", { class: "in" },
        h("h3", {}, PHASES[g.ph]),
        h("span", { class: "dur num" }, [keys.length > 1 ? "#" + issueOf(g.key).n : null, fmtDayY(ts[0]), span(mins(ts[0], ts[ts.length - 1])),
          `${g.evs.length} ${g.evs.length === 1 ? "entry" : "entries"}`, nruns ? `${nruns} ${nruns === 1 ? "run" : "runs"}` : null].filter(Boolean).join(" · ")))),
      h("ol", { class: "evs" }, g.evs.map(e => {
        const [grp, ico] = LABELS[e.label];
        const card = h("div", { class: `card g-${grp}`, tabindex: "0", on: { click: ev => { if (!ev.target.closest("button, a")) card.classList.toggle("pin"); } } },
          h("div", { class: "hd" }, h("span", { class: "ico", "aria-hidden": "true" }, ico), h("span", { class: "lab" }, e.label), h("span", { class: "time" }, fmtStamp(e.ts))),
          h("div", { class: "sum" }, e.sum),
          h("div", { class: "more" },
            h("div", { class: "sub" }, h("span", {}, "#" + e.issue), e.actor ? h("span", {}, e.actor) : null,
              e.eval ? h("button", { class: "link", type: "button", on: { click: () => { S.tab = "evals"; S.openRun = `${e.issue}-${e.eval.n}`; renderRight(); } } }, "Open this run") : null,
              e.agent ? h("button", { class: "link", type: "button", on: { click: () => { S.tab = "agents"; S.openAgent = `${e.issue}-${e.agent.id}`; renderRight(); } } }, "Open this sub-agent") : null,
              ext(e.url, "On GitHub ↗")),
            e.body && e.body !== e.sum && e.label !== "Eval run" ? h("div", { class: "body" }, e.body) : null));
        return h("li", { class: `ev g-${grp} ${k++ % 2 ? "R" : "L"}` }, h("div", { class: "slot" }, card), h("span", { class: "node" }));
      })));
  });
  $("tl").replaceChildren(...(out.length ? out : [h("div", { class: "note" }, entries.length ? "No activity matches these filters." : "No activity recorded for this issue.")]));
}
function renderEvals(runs, frozen) {
  const want = [...document.querySelectorAll(".vf")].filter(c => c.checked).map(c => c.value);
  const bucket = r => r.verdict === "PASS" || r.verdict === "FAIL" ? r.verdict : "OTHER";
  const nv = v => runs.filter(r => bucket(r) === v).length;
  $("evtiles").replaceChildren(tile(String(runs.length), runs.length === 1 ? "run" : "runs"), tile(String(nv("PASS")), "passed"), tile(String(nv("FAIL")), "failed"),
    tile(String(nv("OTHER")), "incomplete or invalid"), tile(money(runs.reduce((s, r) => s + (r.cost || 0), 0)), "total cost"));
  const many = new Set(runs.map(r => r.issue)).size > 1;
  const mark = r => r.verdict === "PASS" ? "✓ pass" : r.verdict === "FAIL" ? "✗ fail" : r.verdict === "INVALID" ? "◌ invalid" : "◌ incomplete";
  $("chartbox").replaceChildren(
    h("h3", {}, "Score per run, with the plugin and without"),
    h("div", { class: "cleg" }, h("span", {}, h("i", { class: "s1" }), "With plugin"), h("span", {}, h("i", { class: "s2" }), "Without plugin (baseline)"), h("span", {}, "Mean of the case scores, 0 to 1")),
    h("div", { class: "chart" },
      h("div", { class: "yax" }, h("span", { style: { bottom: "100%" } }, "1.0"), h("span", { style: { bottom: "50%" } }, "0.5"), h("span", { style: { bottom: "0" } }, "0")),
      h("div", { class: "plot" }, runs.map(r => { const w = meanScore(r, "with"), wo = meanScore(r, "without");
        return h("div", { class: "grp" },
          h("div", { class: "bars" }, w == null ? h("div", { class: "nores" }, "no scores") : [
            h("div", { class: "barv s1", style: { height: `${w * 100}%` }, title: `Run ${r.n}, with plugin: ${w.toFixed(2)}` }, h("span", {}, w.toFixed(2))),
            h("div", { class: "barv s2", style: { height: `${wo * 100}%` }, title: `Run ${r.n}, without plugin: ${wo.toFixed(2)}` }, h("span", {}, wo.toFixed(2)))]),
          h("div", {}, `${many ? "#" + r.issue + " · " : ""}Run ${r.n}`), h("span", { class: "verdict " + r.verdict }, mark(r))); }))));
  const cards = [...runs].reverse().filter(r => want.includes(bucket(r))).map((r, idx) => {
    const scored = r.cases.length > 0, day0 = localDate(r.ts);
    return h("details", { class: "run", open: S.openRun ? S.openRun === r.id : idx === 0 },
      h("summary", {}, h("b", {}, "Run " + r.n), h("span", { class: "verdict " + r.verdict }, r.verdict),
        r.skill ? h("span", {}, r.skill) : null, h("span", { class: "lbl" }, "#" + r.issue),
        h("span", { class: "lbl num" }, [r.start && r.end ? `${fmtStamp(r.start)} – ${fmtTime(r.end)} · ${span(mins(r.start, r.end))}` : fmtStamp(r.start || r.ts), `${r.ms.length} milestones`].join(" · "))),
      h("div", { class: "in" },
        h("div", { class: "facts num" },
          r.by ? h("span", {}, "Run by ", h("b", {}, r.by)) : null,
          r.total != null ? h("span", {}, h("b", {}, `${r.passed}/${r.total}`), " cases passed") : null,
          r.delta != null ? h("span", {}, "Mean delta ", h("b", {}, signed(r.delta))) : null,
          r.cost != null ? h("span", {}, "Cost ", h("b", {}, money(r.cost))) : null,
          r.graders ? h("span", {}, "Graders ", h("b", {}, r.graders)) : null,
          ext(r.url, "On GitHub ↗")),
        scored ? h("div", { class: "tw-scroll" }, h("table", {},
          h("thead", {}, h("tr", {}, h("th", {}, "Case"), h("th", { class: "r" }, "With plugin"), h("th", { class: "r" }, "Without"), h("th", { class: "r" }, "Delta"), h("th", {}, "Result"))),
          h("tbody", {}, r.cases.map(c => h("tr", {}, h("td", { class: "case" }, c.name), h("td", { class: "r" }, c.with.toFixed(2)), h("td", { class: "r" }, c.without.toFixed(2)),
            h("td", { class: "r" }, signed(c.with - c.without)), h("td", {}, c.pass == null ? "" : h("span", { class: "verdict " + (c.pass ? "PASS" : "FAIL") }, c.pass ? "✓ pass" : "✗ fail"))))))) : null,
        h("div", {}, h("div", { class: "sect" }, "How the run went"),
          h("ul", { class: "ms" }, r.ms.map(m => h("li", {}, h("span", { class: "time" }, localDate(m.ts) === day0 ? fmtTime(m.ts) : fmtStamp(m.ts)), h("span", { class: `who g-${WHO[m.who]}` }, m.who),
            h("div", {}, m.text, m.body && m.body !== m.text ? h("details", {}, h("summary", {}, "More detail"), h("div", { class: "body" }, m.body)) : null)))))));
  });
  const notes = frozen.map(f => h("div", { class: "frozen" }, `#${f.issue} · ${fmtStamp(f.ts)} · ${f.text}`));
  $("runs").replaceChildren(...(cards.length ? cards : [h("div", { class: "note" }, "No runs match these filters.")]), ...notes);
}
const toolName = t => t.startsWith("mcp__") ? t.split("__").pop() : t;   // a connector's tool: show its own name, keep the full one as a tooltip
function renderAgents(agents) {
  const types = [...new Set(agents.map(a => a.type))].sort(), pick = $("ag-type"), was = pick.value;
  pick.replaceChildren(h("option", { value: "" }, "All types"), ...types.map(t => h("option", {}, t)));
  pick.value = types.includes(was) ? was : "";
  const want = [...document.querySelectorAll(".af")].filter(c => c.checked).map(c => c.value);
  const done = agents.filter(a => a.done), n = a => a.steps.length + a.stepsDropped;
  $("agtiles").replaceChildren(tile(String(agents.length), agents.length === 1 ? "sub-agent" : "sub-agents"), tile(String(done.length), "finished"),
    tile(String(agents.length - done.length), "no end recorded"), tile(took(done.reduce((s, a) => s + (a.secs || 0), 0)) || "0 s", "total running time"),
    tile(String(agents.reduce((s, a) => s + n(a), 0)), "steps"), tile(money(agents.reduce((s, a) => s + (a.cost || 0), 0)), "total cost"));
  const shown = [...agents].reverse().filter(a => want.includes(a.done ? "done" : "open") && (!pick.value || a.type === pick.value));
  const cards = shown.map((a, idx) => {
    const day0 = localDate(a.started);
    return h("details", { class: "run agent", open: S.openAgent ? S.openAgent === a.key : idx === 0 },
      h("summary", {}, h("b", {}, a.type), h("span", { class: "verdict " + (a.done ? "DONE" : "OPEN") }, a.done ? "✓ finished" : "◌ no end recorded"),
        a.description ? h("span", {}, a.description) : null, h("span", { class: "lbl" }, "#" + a.issue),
        h("span", { class: "lbl num" }, [a.done ? `${fmtStamp(a.started)} – ${fmtTime(a.finished)} · ${took(a.secs)}` : `Started ${fmtStamp(a.started)}`, a.done ? `${n(a)} ${n(a) === 1 ? "step" : "steps"}` : null, a.cost != null && !a.unpriced.length ? money(a.cost) : null].filter(Boolean).join(" · "))),
      h("div", { class: "in" },
        h("div", { class: "facts num" },
          a.model ? h("span", {}, "Model ", h("b", {}, a.model)) : null,
          a.done ? h("span", {}, "Cost ", h("b", {}, a.cost == null ? "not recorded" : a.unpriced.length ? `no known price for ${a.unpriced.join(", ")}` : money(a.cost))) : null,
          a.cost != null ? h("span", { title: "Priced at Anthropic's published API prices" }, tokenLine(a.tokens)) : a.outTokens ? h("span", {}, "Output tokens ", h("b", {}, a.outTokens.toLocaleString("en-US"))) : null,
          a.phase ? h("span", {}, "Workflow phase ", h("b", {}, a.phase)) : null,
          a.depth > 1 ? h("span", {}, "Spawned by another sub-agent, depth ", h("b", {}, String(a.depth))) : null,
          ext(a.url, "On GitHub ↗")),
        !a.done ? h("div", { class: "frozen" }, "Only the start was recorded. The sub-agent may still be running, or it was stopped before it could finish. Its brief, steps and result are recorded when it finishes.") : [
          h("div", {}, h("div", { class: "sect" }, "Brief"), h("div", { class: "body" }, a.brief || "Not recorded.")),
          h("div", {}, h("div", { class: "sect" }, "Steps"),
            n(a) ? h("ul", { class: "ms steps" }, a.steps.map(s => h("li", {}, h("span", { class: "time" }, s.at ? (localDate(s.at) === day0 ? new Date(s.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" }) : fmtStamp(s.at)) : ""),
              h("span", { class: "who g-claude", title: s.tool }, toolName(s.tool)), h("div", { class: "txt" }, s.text)))) : h("div", { class: "frozen" }, "The sub-agent used no tools."),
            a.stepsDropped ? h("div", { class: "frozen" }, `${a.stepsDropped} later ${a.stepsDropped === 1 ? "step was" : "steps were"} not recorded, to keep the comment within GitHub's size limit.`) : null),
          h("div", {}, h("div", { class: "sect" }, "Result"), h("div", { class: "body" }, a.result || "Not recorded."))]));
  });
  $("agents").replaceChildren(...(cards.length ? cards : [h("div", { class: "note" }, "No sub-agents match these filters.")]));
}
function renderRight() {
  if (!S.tree || !S.sel) { $("ihead").replaceChildren(h("h2", {}, S.error || "Loading your project…")); $("tl").replaceChildren(); return; }
  const entries = scopeEntries(), { runs, frozen } = buildRuns(entries), agents = buildAgents(entries), n = runs.length, na = agents.length;
  if ((S.tab === "evals" && !n) || (S.tab === "agents" && !na)) S.tab = "timeline";
  const te = $("tab-evals"), tt = $("tab-timeline"), ta = $("tab-agents");
  te.disabled = !n; te.textContent = n ? `Evals (${n})` : "Evals";
  ta.disabled = !na; ta.textContent = na ? `Sub-agents (${na})` : "Sub-agents";
  $("tabnote").textContent = S.loading || (n && na) ? "" : `No ${[n ? "" : "eval runs", na ? "" : "sub-agents"].filter(Boolean).join(" or ")} recorded for this issue`;
  for (const [tab, name] of [[tt, "timeline"], [te, "evals"], [ta, "agents"]]) { tab.setAttribute("aria-selected", String(S.tab === name)); $("pane-" + name).hidden = S.tab !== name; }
  const at = scopeKeys().map(k => S.issueAt.get(k)).filter(Boolean);
  $("ifetched").textContent = S.loading || !at.length ? "" : `Activity fetched ${fmtTime(Math.min(...at))}`;
  $("refresh-issue").disabled = !!S.loading;
  renderHead(); renderSummary(entries, runs, agents, buildCosts(entries, runs, agents)); renderChips(); renderTimeline(entries); renderEvals(runs, frozen); renderAgents(agents);
}

// ---------- wiring ----------
const split = $("split"), left = $("left"), grip = $("grip");
function setWidth(px) { // the issue panel can be dragged from 200px up to half the screen
  const w = Math.round(Math.max(200, Math.min(px, split.getBoundingClientRect().width / 2)));
  split.style.setProperty("--lw", w + "px"); store.set("wt-lw", String(w));
}
function setCollapsed(on) { split.classList.toggle("collapsed", on); left.classList.toggle("collapsed", on); $("expand").hidden = !on; store.set("wt-collapsed", on ? "1" : ""); }
grip.addEventListener("pointerdown", e => { if (split.classList.contains("collapsed")) return; grip.setPointerCapture(e.pointerId); grip.classList.add("drag"); e.preventDefault(); });
grip.addEventListener("pointermove", e => { if (grip.classList.contains("drag")) setWidth(e.clientX - split.getBoundingClientRect().left); });
for (const ev of ["pointerup", "pointercancel"]) grip.addEventListener(ev, () => grip.classList.remove("drag"));
grip.addEventListener("keydown", e => { const d = e.key === "ArrowLeft" ? -24 : e.key === "ArrowRight" ? 24 : 0; if (d) { setWidth(left.getBoundingClientRect().width + d); e.preventDefault(); } });
$("collapse").addEventListener("click", () => setCollapsed(true));
$("expand").addEventListener("click", () => setCollapsed(false));
window.addEventListener("resize", () => { const w = split.style.getPropertyValue("--lw"); if (w) setWidth(parseInt(w, 10)); });

$("q-issues").addEventListener("input", renderTree);
for (const id of ["d-from", "d-to", "order", "q-tl"]) $(id).addEventListener("input", () => renderTimeline(scopeEntries()));
$("incl").addEventListener("input", loadSelection);
document.querySelectorAll(".vf").forEach(c => c.addEventListener("input", renderRight));
$("chips-all").addEventListener("click", () => { S.off.clear(); renderChips(); renderTimeline(scopeEntries()); });
$("chips-none").addEventListener("click", () => { S.off = new Set(Object.keys(LABELS)); renderChips(); renderTimeline(scopeEntries()); });
$("runs-open").addEventListener("click", () => document.querySelectorAll("#runs .run").forEach(d => { d.open = true; }));
$("runs-close").addEventListener("click", () => document.querySelectorAll("#runs .run").forEach(d => { d.open = false; }));
$("tab-timeline").addEventListener("click", () => { S.tab = "timeline"; renderRight(); });
$("tab-evals").addEventListener("click", () => { S.tab = "evals"; S.openRun = null; renderRight(); });
$("tab-agents").addEventListener("click", () => { S.tab = "agents"; S.openAgent = null; renderRight(); });
document.querySelectorAll(".af").forEach(c => c.addEventListener("input", renderRight));
$("ag-type").addEventListener("input", renderRight);
$("agents-open").addEventListener("click", () => document.querySelectorAll(".agent").forEach(d => { d.open = true; }));
$("agents-close").addEventListener("click", () => document.querySelectorAll(".agent").forEach(d => { d.open = false; }));
$("project").addEventListener("input", () => loadProject($("project").value).catch(fail));
$("refresh").addEventListener("click", () => { if (S.project) refreshItems(); });
$("refresh-issue").addEventListener("click", refreshIssue);
let armed = 0;
$("forget").addEventListener("click", () => {
  if (Date.now() - armed > 4000) { armed = Date.now(); $("forget").textContent = "Click again to confirm"; setTimeout(() => { $("forget").textContent = "Forget token"; }, 4000); return; }
  for (const p of S.projects) { store.del("wt-items-" + p.id); store.del("wt-sel-" + p.id); }
  store.del("wt-token"); store.del("wt-project"); S.gql = null; S.tree = null; S.cache.clear();
  showGate("The token and the saved copy of your board were removed from this browser.");
});
$("gate-form").addEventListener("submit", async e => {
  e.preventDefault();
  const token = $("token").value.trim(); if (!token) return;
  $("gate-go").disabled = true; $("gate-msg").textContent = "Checking the token with GitHub…";
  try { await start(token); store.set("wt-token", token); }
  catch (err) { showGate(err.message || String(err)); }
  finally { $("gate-go").disabled = false; }
});

if (store.get("wt-lw")) setWidth(+store.get("wt-lw"));
if (store.get("wt-collapsed")) setCollapsed(true);
const saved = store.get("wt-token");
if (saved) start(saved).catch(e => (e instanceof GitHubError && e.kind === "auth") ? (store.del("wt-token"), showGate(e.message)) : showGate(e.message || String(e)));
else showGate("");

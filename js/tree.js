// Pure: turns the project's items into an issue tree (parent -> sub-issues), with pull requests attached to their issue.
export const keyOf = (repo, n) => `${repo}#${n}`;

// nodes: ProjectV2 item nodes (see queries.js ITEMS). Returns { issues: Map<key, issue>, roots: [key], fields: {name: [values]} }
export function buildTree(nodes) {
  const issues = new Map(), prs = [], fieldVals = {};
  for (const node of nodes) {
    const c = node && node.content;
    if (!c || !c.number || !c.repository) continue;                 // draft items have no number
    const fields = {};
    for (const fv of (node.fieldValues || {}).nodes || []) if (fv && fv.field && fv.field.name && fv.name != null) fields[fv.field.name] = fv.name;
    const repo = c.repository.nameWithOwner;
    if (c.__typename === "Issue") {
      for (const [k, v] of Object.entries(fields)) (fieldVals[k] = fieldVals[k] || new Set()).add(v);
      issues.set(keyOf(repo, c.number), { key: keyOf(repo, c.number), repo, n: c.number, title: c.title, state: c.state, url: c.url, createdAt: c.createdAt, closedAt: c.closedAt,
        status: fields.Status || (c.state === "CLOSED" ? "Done" : ""), fields, parentKey: c.parent ? keyOf(c.parent.repository.nameWithOwner, c.parent.number) : null, children: [], prs: [] });
    } else if (c.__typename === "PullRequest") prs.push({ repo, n: c.number, title: c.title, url: c.url, state: c.state, head: c.headRefName || "", closes: ((c.closingIssuesReferences || {}).nodes || []).map(i => i.number) });
  }
  const roots = [];
  for (const i of issues.values()) {
    const p = i.parentKey && issues.get(i.parentKey);
    if (p) p.children.push(i.key); else { i.parentKey = null; roots.push(i.key); }
  }
  const byN = (a, b) => issues.get(a).n - issues.get(b).n;
  roots.sort(byN); for (const i of issues.values()) i.children.sort(byN);
  for (const pr of prs) {
    const m = /^issue-(\d+)-/.exec(pr.head);
    const owner = [...(m ? [+m[1]] : []), ...pr.closes].map(n => issues.get(keyOf(pr.repo, n))).find(Boolean);
    if (owner) owner.prs.push(pr);
  }
  return { issues, roots, fields: Object.fromEntries(Object.entries(fieldVals).map(([k, v]) => [k, [...v].sort()])) };
}

// Brings one issue on the tree up to date from its own freshly fetched data (see queries.js ISSUE), so refreshing a single issue
// also corrects its title, open/closed state and board status without fetching the whole board again. Returns true if anything changed.
export function applyIssue(tree, key, issue, projectId) {
  const i = tree.issues.get(key);
  if (!i || !issue) return false;
  const before = JSON.stringify([i.title, i.state, i.closedAt, i.status]);
  i.title = issue.title; i.state = issue.state; i.closedAt = issue.closedAt || null;
  const moves = ((issue.timelineItems || {}).nodes || []).filter(t => t && t.__typename === "ProjectV2ItemStatusChangedEvent" && t.status && (!t.project || !projectId || t.project.id === projectId));
  const last = moves.sort((a, b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0).pop();
  if (last) { i.status = last.status; i.fields.Status = last.status; }
  else if (!i.fields.Status) i.status = i.state === "CLOSED" ? "Done" : "";
  return before !== JSON.stringify([i.title, i.state, i.closedAt, i.status]);
}

export function descendants(tree, key) {
  const i = tree.issues.get(key);
  return i ? [key, ...i.children.flatMap(c => descendants(tree, c))] : [];
}

export function counts(tree) {
  const by = {};
  for (const i of tree.issues.values()) by[i.status || "No status"] = (by[i.status || "No status"] || 0) + 1;
  return { total: tree.issues.size, by };
}

// "Open" means anything that is not Done.
export const isDone = i => /^done$/i.test(i.status) || (!i.status && i.state === "CLOSED");

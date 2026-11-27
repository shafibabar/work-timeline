// The GraphQL queries, and the functions that page through them. Each takes the gql function from github.js.

const PROJECTS = `query { viewer { login projectsV2(first: 50, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { id title number url closed } } } }`;

const ITEMS = `query($id: ID!, $c: String) { node(id: $id) { ... on ProjectV2 { items(first: 100, after: $c) {
  totalCount pageInfo { hasNextPage endCursor }
  nodes {
    fieldValues(first: 30) { nodes { ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2SingleSelectField { name } } } } }
    content { __typename
      ... on Issue { number title state url createdAt closedAt repository { nameWithOwner } parent { number repository { nameWithOwner } } }
      ... on PullRequest { number title state url headRefName repository { nameWithOwner } closingIssuesReferences(first: 5) { nodes { number } } }
    }
  }
} } } }`;

const PR_FIELDS = `number title url isDraft state createdAt mergedAt closedAt headRefName baseRefName author { login }
  closingIssuesReferences(first: 10) { nodes { number } }
  commits(first: 100) { nodes { commit { oid messageHeadline committedDate url author { user { login } } } } }
  reviews(first: 20) { nodes { submittedAt state author { login } } }
  timelineItems(itemTypes: [READY_FOR_REVIEW_EVENT], first: 5) { nodes { ... on ReadyForReviewEvent { createdAt actor { login } } } }`;

const TIMELINE = `timelineItems(first: 100, after: $c) { pageInfo { hasNextPage endCursor } nodes { __typename
  ... on IssueComment { createdAt author { login } body url }
  ... on ClosedEvent { createdAt actor { login } }
  ... on ReopenedEvent { createdAt actor { login } }
  ... on LabeledEvent { createdAt actor { login } label { name } }
  ... on UnlabeledEvent { createdAt actor { login } label { name } }
  ... on RenamedTitleEvent { createdAt actor { login } previousTitle currentTitle }
  ... on AssignedEvent { createdAt actor { login } }
  ... on CrossReferencedEvent { createdAt actor { login } source { __typename ... on PullRequest { ${PR_FIELDS} } ... on Issue { number title url } } }
  ... on ReferencedEvent { createdAt actor { login } commit { oid messageHeadline url } }
  ... on SubIssueAddedEvent { createdAt actor { login } subIssue { number title } }
  ... on SubIssueRemovedEvent { createdAt actor { login } subIssue { number title } }
  ... on ParentIssueAddedEvent { createdAt actor { login } parent { number title } }
  ... on AddedToProjectV2Event { createdAt actor { login } }
  ... on ProjectV2ItemStatusChangedEvent { createdAt actor { login } previousStatus status project { id } }
} }`;

const ISSUE = `query($owner: String!, $name: String!, $n: Int!, $c: String) { repository(owner: $owner, name: $name) { issue(number: $n) {
  number title state url createdAt closedAt body author { login } parent { number }
  userContentEdits(first: 20) { nodes { editedAt editor { login } } }
  ${TIMELINE}
} } }`;

export async function listProjects(gql) {
  const d = await gql(PROJECTS);
  return { login: d.viewer.login, projects: d.viewer.projectsV2.nodes.filter(Boolean) };
}

// All items on a project board. onProgress(loaded, total) is called after each page.
export async function fetchItems(gql, projectId, onProgress = () => {}) {
  const out = []; let c = null;
  for (;;) {
    const d = await gql(ITEMS, { id: projectId, c });
    const items = d.node.items;
    out.push(...items.nodes.filter(Boolean));
    onProgress(out.length, items.totalCount);
    if (!items.pageInfo.hasNextPage) return out;
    c = items.pageInfo.endCursor;
  }
}

// One issue with its full activity (all timeline pages).
export async function fetchIssue(gql, repo, n) {
  const [owner, name] = repo.split("/");
  let issue = null, c = null;
  for (;;) {
    const d = await gql(ISSUE, { owner, name, n, c });
    const page = d.repository && d.repository.issue;
    if (!page) throw new Error(`Issue #${n} was not found in ${repo}.`);
    if (!issue) issue = page; else issue.timelineItems.nodes.push(...page.timelineItems.nodes);
    if (!page.timelineItems.pageInfo.hasNextPage) return issue;
    c = page.timelineItems.pageInfo.endCursor;
  }
}

// Several issues, a few at a time so a parent with many sub-issues loads quickly without flooding GitHub.
export async function fetchIssues(gql, refs, onProgress = () => {}, width = 6) {
  const out = new Array(refs.length); let next = 0, done = 0;
  async function worker() {
    while (next < refs.length) {
      const i = next++;
      out[i] = await fetchIssue(gql, refs[i].repo, refs[i].n);
      onProgress(++done, refs.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, refs.length) }, worker));
  return out;
}

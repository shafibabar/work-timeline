// Invented data in the same shape GitHub returns. No real project content.
const me = { login: "octo" };
const comment = (createdAt, body) => ({ __typename: "IssueComment", createdAt, author: me, body, url: "https://example.test/c" });
const status = (createdAt, previousStatus, s) => ({ __typename: "ProjectV2ItemStatusChangedEvent", createdAt, actor: me, previousStatus, status: s });

export const pr = {
  __typename: "PullRequest", number: 50, title: "Widget rebuild (#12)", url: "https://example.test/pr/50", isDraft: false, state: "MERGED",
  createdAt: "2026-01-02T10:01:00Z", mergedAt: "2026-01-02T15:00:00Z", closedAt: "2026-01-02T15:00:00Z",
  headRefName: "issue-12-widget-rebuild", baseRefName: "integration", author: me,
  closingIssuesReferences: { nodes: [] },
  commits: { nodes: [{ commit: { oid: "aaaaaaa1111", messageHeadline: "Rebuild widget", committedDate: "2026-01-02T11:00:00Z" } }] },
  reviews: { nodes: [] },
  timelineItems: { nodes: [{ createdAt: "2026-01-02T14:40:00Z", actor: me }] },
};

export const issue = {
  number: 12, title: "Widget rebuild", state: "CLOSED", url: "https://example.test/i/12", createdAt: "2026-01-02T09:00:00Z", closedAt: "2026-01-02T15:00:05Z",
  author: me, body: "Scope: rebuild the widget.", parent: { number: 10 },
  userContentEdits: { nodes: [] },
  timelineItems: { nodes: [
    { __typename: "LabeledEvent", createdAt: "2026-01-02T09:00:02Z", actor: me, label: { name: "skill" } },
    { __typename: "ParentIssueAddedEvent", createdAt: "2026-01-02T09:00:03Z", actor: me, parent: { number: 10, title: "Wave" } },
    status("2026-01-02T09:00:04Z", "", "Todo"),
    { __typename: "CrossReferencedEvent", createdAt: "2026-01-02T10:01:00Z", actor: me, source: pr },
    status("2026-01-02T10:01:05Z", "Todo", "In progress"),
    { __typename: "CrossReferencedEvent", createdAt: "2026-01-02T10:30:00Z", actor: me, source: { __typename: "Issue", number: 99, title: "Close-out", url: "https://example.test/i/99" } },
    { __typename: "ReferencedEvent", createdAt: "2026-01-02T11:00:10Z", actor: me, commit: { oid: "aaaaaaa1111", messageHeadline: "Rebuild widget" } },
    comment("2026-01-02T11:05:00Z", "**Rebuild finished (2026-01-02).** Three files."),
    comment("2026-01-02T11:10:00Z", "**Sub-agent started: Explore** (2026-01-02 11:10)\n\n<!-- work-timeline:subagent {\"id\":\"a1\",\"type\":\"Explore\",\"status\":\"started\",\"started\":\"2026-01-02T11:10:00Z\",\"session\":\"s1\"} -->"),
    comment("2026-01-02T11:12:00Z", "**Sub-agent finished: Explore** (2026-01-02 11:12)\n\nFind the widget tests · 2 steps · 1 min 38 s\n\n<details><summary>Brief, steps and result</summary>\n\n~~~~text\nBRIEF\nvisible copy\n~~~~\n\n</details>\n\n<!-- work-timeline:subagent " + JSON.stringify({ id: "a1", type: "Explore", session: "s1", status: "finished", description: "Find the widget tests", model: "claude-test-1", started: "2026-01-02T11:10:02.250Z",
      brief: "Find every test that covers the widget.", steps: [{ at: "2026-01-02T11:10:05.100Z", tool: "Grep", text: "widget" }, { at: "2026-01-02T11:11:00.000Z", tool: "mcp__files__read_file", text: "tests/widget.test.js" }],
      steps_dropped: 3, result: "Two test files cover it. <script>alert(1)</script>", out_tokens: 420, depth: 1, cost: 0.1234, tokens: { in: 1200, out: 420, cache_read: 50000, cache_write: 3000 }, unpriced: [], prices: "2026-01-01", finished: "2026-01-02T11:11:40Z" }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e") + " -->"),
    comment("2026-01-02T11:15:00Z", "**Sub-agent started: general-purpose** (2026-01-02 11:15)\n\n<!-- work-timeline:subagent {\"id\":\"a2\",\"type\":\"general-purpose\",\"status\":\"started\",\"started\":\"2026-01-02T11:15:00Z\"} -->"),
    comment("2026-01-02T11:20:00Z", "**Claude session usage** (to 2026-01-02 10:50 UTC)\n\n$4.20 at list prices · 40 responses · claude-test-1\n\n<!-- work-timeline:usage " + JSON.stringify({ session: "s1", started: "2026-01-02T10:05:00.000Z", updated: "2026-01-02T10:50:00.000Z",
      cost: 3.9, tokens: { in: 100, out: 9000, cache_read: 800000, cache_write: 20000 }, responses: 38, models: { "claude-test-1": { in: 100, out: 9000, cache_read: 800000, cache_write: 20000, cost: 3.9 } } }) + " -->"),
    comment("2026-01-02T11:21:00Z", "**Claude session usage** (to 2026-01-02 11:20 UTC)\n\n<!-- work-timeline:usage " + JSON.stringify({ session: "s1", started: "2026-01-02T10:05:00.000Z", updated: "2026-01-02T11:20:00.000Z",
      cost: 4.2, tokens: { in: 120, out: 9800, cache_read: 900000, cache_write: 21000 }, responses: 40, unpriced: [], models: { "claude-test-1": { in: 120, out: 9800, cache_read: 900000, cache_write: 21000, cost: 4.2 } } }) + " -->"),
    comment("2026-01-02T11:30:00Z", "**Evals authored and frozen: `abc1234`** by a separate subagent."),
    comment("2026-01-02T12:00:00Z", "**Eval run 1: FAIL** (suite unchanged). 1/3 cases, mean delta -0.22, $3.52, no errors. With / without: enterprise 1.00/1.00, standard 0.33/**1.00** (worse), lean 0.00/0.00. Independent grading next."),
    comment("2026-01-02T12:10:00Z", "**Run 1 diagnosis** (main session): the skill omits the timeout."),
    comment("2026-01-02T12:20:00Z", "**Claude prompt** (2026-01-02 12:20)\n\n> fix the skill, not the graders\n\n<!-- work-timeline:prompt session=s1 -->"),
    comment("2026-01-02T12:21:00Z", "**Interruption** (2026-01-02 12:21)\n\n<!-- work-timeline:interruption session=s1 -->"),
    comment("2026-01-02T12:30:00Z", "**Fix applied** (subagent): added the timeout rule."),
    comment("2026-01-02T12:40:00Z", "**Decision (product owner, 2026-01-02): option A** — one more run."),
    comment("2026-01-02T13:00:00Z", "**Eval run 2: started** (3 cases)\n\n<!-- work-timeline:eval {\"verdict\":\"INCOMPLETE\",\"started\":\"2026-01-02T13:00:00Z\",\"by\":\"shell\"} -->"),
    comment("2026-01-02T14:00:00Z", "**Eval run 3: PASS.** 3/3 cases, mean delta +0.56, $3.49\n\n<!-- work-timeline:eval {\"verdict\":\"PASS\",\"passed\":3,\"total\":3,\"delta\":0.56,\"cost\":3.49,\"started\":\"2026-01-02T13:40:00Z\",\"finished\":\"2026-01-02T14:00:00Z\",\"by\":\"subagent\",\"skill\":\"widget\",\"cases\":[{\"name\":\"lean\",\"with\":1,\"without\":0,\"pass\":true}],\"milestones\":[{\"at\":\"2026-01-02T13:40:00Z\",\"text\":\"Run started\"}]} -->"),
    comment("2026-01-02T14:05:00Z", "Just a note about nothing in particular."),
    status("2026-01-02T14:45:00Z", "In progress", "In Review"),
    { __typename: "ReferencedEvent", createdAt: "2026-01-02T15:00:01Z", actor: me, commit: { oid: "bbbbbbb2222", messageHeadline: "Merge pull request #50 from octo/issue-12-widget-rebuild" } },
    { __typename: "ClosedEvent", createdAt: "2026-01-02T15:00:05Z", actor: me },
    status("2026-01-02T15:00:08Z", "In Review", "Done"),
  ] },
};

const item = (content, fields) => ({ content, fieldValues: { nodes: Object.entries(fields).map(([k, v]) => ({ name: v, field: { name: k } })) } });
const repository = { nameWithOwner: "octo/demo" };
export const items = [
  item({ __typename: "Issue", number: 10, title: "Wave", state: "OPEN", url: "u10", createdAt: "2026-01-01T00:00:00Z", repository, parent: null }, { Status: "In progress", Campaign: "Alpha" }),
  item({ __typename: "Issue", number: 12, title: "Widget rebuild", state: "CLOSED", url: "u12", createdAt: "2026-01-02T09:00:00Z", repository, parent: { number: 10, repository } }, { Status: "Done", Campaign: "Alpha" }),
  item({ __typename: "Issue", number: 11, title: "Gadget rebuild", state: "OPEN", url: "u11", createdAt: "2026-01-02T09:00:00Z", repository, parent: { number: 10, repository } }, { Status: "Todo", Campaign: "Alpha" }),
  item({ __typename: "Issue", number: 20, title: "Orphan whose parent is off the board", state: "OPEN", url: "u20", createdAt: "2026-01-03T00:00:00Z", repository, parent: { number: 5, repository } }, { Campaign: "Beta" }),
  item({ __typename: "PullRequest", number: 50, title: "Widget rebuild (#12)", state: "MERGED", url: "p50", repository, headRefName: "issue-12-widget-rebuild", closingIssuesReferences: { nodes: [] } }, { Status: "Done" }),
  item({ __typename: "PullRequest", number: 51, title: "Closes gadget", state: "OPEN", url: "p51", repository, headRefName: "feature/x", closingIssuesReferences: { nodes: [{ number: 11 }] } }, {}),
  { content: { __typename: "DraftIssue", title: "A draft" }, fieldValues: { nodes: [] } },
];

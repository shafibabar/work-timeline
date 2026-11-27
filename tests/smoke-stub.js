// Loaded only by the smoke test: gives the page a pretend token and answers its GitHub requests with invented data.
import { issue, items } from "./fixtures.mjs";

localStorage.clear();
localStorage.setItem("wt-token", "smoke-test-token");
const onBoard = n => (items.find(i => i.content.__typename === "Issue" && i.content.number === n) || { content: {} }).content;
const bare = n => ({ number: n, title: onBoard(n).title || `Issue ${n}`, state: onBoard(n).state || "OPEN", url: `https://github.com/octo/demo/issues/${n}`, createdAt: "2026-01-01T08:00:00Z", closedAt: null, body: "",
  author: { login: "octo" }, parent: null, userContentEdits: { nodes: [] }, timelineItems: { pageInfo: { hasNextPage: false }, nodes: [] } });

window.fetch = async (url, init) => {
  if (url !== "https://api.github.com/graphql") throw new Error("unexpected request to " + url);
  const { query, variables } = JSON.parse(init.body);
  let data;
  if (query.includes("viewer")) data = { viewer: { login: "octo", projectsV2: { nodes: [{ id: "P1", title: "Demo Project", number: 1, url: "", closed: false }] } } };
  else if (query.includes("items(first")) data = { node: { items: { totalCount: items.length, pageInfo: { hasNextPage: false }, nodes: items } } };
  else data = { repository: { issue: variables.n === 12 ? { ...issue, timelineItems: { pageInfo: { hasNextPage: false }, nodes: issue.timelineItems.nodes } } : bare(variables.n) } };
  return { ok: true, status: 200, json: async () => ({ data }) };
};

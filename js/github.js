// The only place the page talks to the network: GitHub's GraphQL API, nothing else.
const ENDPOINT = "https://api.github.com/graphql";

export class GitHubError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; }   // kind: "auth" | "rate" | "network" | "query"
}

export function client(token, fetchImpl = fetch) {
  return async function gql(query, variables = {}) {
    let res;
    try {
      res = await fetchImpl(ENDPOINT, { method: "POST", headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) });
    } catch (e) { throw new GitHubError("Could not reach GitHub. Check your internet connection and try again.", "network"); }
    if (res.status === 401) throw new GitHubError("GitHub rejected the access token. It may be mistyped, expired or revoked.", "auth");
    if (res.status === 403 || res.status === 429) throw new GitHubError("GitHub is limiting requests for this token right now. Wait a few minutes and press Refresh.", "rate");
    if (!res.ok) throw new GitHubError(`GitHub returned an error (${res.status}). Try again in a moment.`, "network");
    const json = await res.json();
    if (json.errors && json.errors.length) {
      const scope = json.errors.find(e => e.type === "INSUFFICIENT_SCOPES");
      if (scope) throw new GitHubError("The access token is missing a permission. It needs the “repo” and “read:project” scopes.", "auth");
      if (!json.data) throw new GitHubError(json.errors[0].message, "query");
    }
    return json.data;
  };
}

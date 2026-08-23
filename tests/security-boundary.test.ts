import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

test("web session keeps credentials server-side and preserves rotated refresh tokens", async () => {
  const [workspace, webSession, disconnectRoute] = await Promise.all([
    readFile(new URL("components/pr-workspace.tsx", root), "utf8"),
    readFile(new URL("lib/server/github-session.ts", root), "utf8"),
    readFile(new URL("app/api/github/disconnect/route.ts", root), "utf8"),
  ]);

  // Reviews are bound to the exact comparison that was inspected: the diff
  // is only trusted for the selected pull request at its displayed head
  // revision, and the submitted review pins both SHAs.
  assert.match(
    workspace,
    /liveDiffState\.diff\.headSha === selectedPullRequest\?\.headSha/,
  );
  assert.match(workspace, /baseCommitId: displayedDiff\.baseSha/);
  assert.match(workspace, /commitId: displayedDiff\.headSha/);

  // A connected session must leave the restoring view before loading the inbox.
  const connectedBootstrap = workspace.slice(
    workspace.indexOf("if (status.connected)"),
    workspace.indexOf("if (!selectedPullRequest || usingDemo)"),
  );
  assert.ok(
    connectedBootstrap.indexOf('setLaunchView("workspace")') <
      connectedBootstrap.indexOf("loadLiveInbox("),
    "connected sessions must leave the restoring view before loading the inbox",
  );

  // A rotated refresh token must not delete a valid parallel session.
  const badRefreshBranch = webSession.slice(
    webSession.indexOf('"bad_refresh_token"'),
    webSession.indexOf("throw error;"),
  );
  assert.doesNotMatch(badRefreshBranch, /clearGitHubSession/);
  // The loser of a concurrent refresh race keeps serving its still-valid
  // access token instead of reporting the user as disconnected.
  assert.match(
    badRefreshBranch,
    /return expiresAt > Date\.now\(\) \? session : null;/,
  );

  // Only an explicit disconnect clears the session cookie.
  assert.match(disconnectRoute, /clearGitHubSession\(\)/);
});

test("session-backed routes answer a failed refresh with a structured error", async () => {
  const names = ["inbox", "diff", "review", "status"];
  const sources = await Promise.all(
    names.map((name) =>
      readFile(new URL(`app/api/github/${name}/route.ts`, root), "utf8"),
    ),
  );

  for (const [index, source] of sources.entries()) {
    // A transient token refresh failure must not escape as a bare 500, and
    // must never be reported as "not connected".
    assert.ok(
      source.indexOf("try {") < source.indexOf("await readGitHubSession()"),
      `${names[index]} must read the session inside its try block`,
    );
    assert.match(source, /return jsonError\(error\)/);
  }

  for (const name of ["diff", "review"]) {
    const route = sources[names.indexOf(name)];
    assert.match(route, /assertSameOrigin\(request\)/);
    assert.match(route, /parseJsonBody\(request,/);
    assert.match(route, /if \(!parsed\.ok\) return invalidRequest\(\);/);
  }
});

test("deployment logging and public origins keep sensitive routes private", async () => {
  const config = JSON.parse(
    await readFile(new URL("wrangler.jsonc", root), "utf8"),
  );

  assert.equal(config.workers_dev, false);
  assert.equal(config.observability.logs.invocation_logs, false);
  assert.equal(config.observability.traces.enabled, false);
  assert.deepEqual(
    config.ratelimits.map((entry: { name: string }) => entry.name).sort(),
    [
      "GITHUB_DIFF_RATE_LIMITER",
      "GITHUB_INBOX_RATE_LIMITER",
      "GITHUB_REVIEW_RATE_LIMITER",
    ],
  );
});

import assert from "node:assert/strict";
import test from "node:test";

async function render(
  path = "/",
  accept = "text/html",
  origin = "http://localhost",
  bindings = {},
  requestHeaders = {},
) {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request(`${origin}${path}`, {
      headers: { accept, ...requestHeaders },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
      ...bindings,
    },
    {
      passThroughOnException() {},
      waitUntil() {},
    },
  );
}

test("server-renders a neutral session check before auth state is known", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>Hype PRs — the pull request pulse<\/title>/i);
  assert.match(html, /name="color-scheme" content="light dark"/i);
  assert.match(html, /src="\/theme-init\.js"/i);
  assert.match(html, /Checking your GitHub connection/);
  assert.doesNotMatch(html, /Welcome to Hype/);
  assert.doesNotMatch(html, /Continue with GitHub/);
  assert.doesNotMatch(html, /Explore preview/);
  assert.doesNotMatch(html, /Needs attention/);
  assert.doesNotMatch(html, /Your site is taking shape|react-loading-skeleton/);
});

test("GitHub connection status is never cached", async () => {
  const response = await render("/api/github/status", "application/json");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
});

test("web distribution exposes Pierre's full license and notices", async () => {
  const [licenseResponse, noticesResponse] = await Promise.all([
    render("/licenses/pierre-diffs", "text/plain"),
    render("/licenses/notices", "text/plain"),
  ]);
  assert.equal(licenseResponse.status, 200);
  assert.equal(noticesResponse.status, 200);

  const [license, notices] = await Promise.all([
    licenseResponse.text(),
    noticesResponse.text(),
  ]);
  assert.match(license, /Apache License\s+Version 2\.0, January 2004/);
  assert.match(license, /Copyright 2025 Pierre Computer Company/);
  assert.match(notices, /@pierre\/diffs/);
});

test("production responses carry the web security baseline", async () => {
  const response = await render("/", "text/html", "https://hype-prs.com");
  assert.match(
    response.headers.get("content-security-policy") ?? "",
    /frame-ancestors 'none'/,
  );
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(
    response.headers.get("strict-transport-security"),
    "max-age=31536000",
  );
  assert.equal(response.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.equal(
    response.headers.get("cross-origin-resource-policy"),
    "same-origin",
  );
  assert.match(
    response.headers.get("permissions-policy") ?? "",
    /camera=\(\)/,
  );
});

test("production HTTP requests redirect to HTTPS", async () => {
  const response = await render(
    "/api/github/status?source=audit",
    "application/json",
    "http://hype-prs.com",
  );

  assert.equal(response.status, 308);
  assert.equal(
    response.headers.get("location"),
    "https://hype-prs.com/api/github/status?source=audit",
  );
});

test("expensive GitHub routes enforce the configured rate limit", async () => {
  const response = await render(
    "/api/github/inbox",
    "application/json",
    "https://hype-prs.com",
    {
      GITHUB_INBOX_RATE_LIMITER: {
        limit: async () => ({ success: false }),
      },
    },
    { cookie: "hype_github_session=sealed" },
  );

  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "60");
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
});

test("unauthenticated requests do not consume a connected user's quota", async () => {
  let calls = 0;
  const response = await render(
    "/api/github/inbox",
    "application/json",
    "https://hype-prs.com",
    {
      GITHUB_INBOX_RATE_LIMITER: {
        limit: async () => {
          calls += 1;
          return { success: false };
        },
      },
    },
  );

  assert.equal(response.status, 401);
  assert.equal(calls, 0);
});

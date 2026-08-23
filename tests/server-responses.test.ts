import assert from "node:assert/strict";
import test from "node:test";
import { parseJsonBody } from "../lib/server/responses";

test("parseJsonBody parses a bounded JSON request", async () => {
  const parsed = await parseJsonBody(
    new Request("https://app.example/api", {
      body: JSON.stringify({ owner: "acme" }),
      method: "POST",
    }),
    1024,
  );

  assert.deepEqual(parsed, { ok: true, value: { owner: "acme" } });
});

test("parseJsonBody rejects malformed and oversized bodies", async () => {
  const malformed = await parseJsonBody(
    new Request("https://app.example/api", { body: "{", method: "POST" }),
    1024,
  );
  const oversized = await parseJsonBody(
    new Request("https://app.example/api", {
      body: JSON.stringify({ value: "x".repeat(128) }),
      method: "POST",
    }),
    32,
  );

  assert.deepEqual(malformed, { ok: false });
  assert.deepEqual(oversized, { ok: false });
});

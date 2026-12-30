import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { EBoekhoudenClient, EBoekhoudenError, UnknownOutcomeError, retryDelayMs } from "../dist/client.js";

const realFetch = globalThis.fetch;
let requests;

beforeEach(() => {
  requests = [];
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (status, body, headers) => new Response(JSON.stringify(body), { status, headers });
const session = () => json(200, { token: "session", expiresIn: 3600 });
const timeout = () => {
  throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
};

/** Answers logins with `logins` and other calls with `answers`, in order; the last one repeats. */
function fakeApi(answers, logins = [session]) {
  let login = 0;
  let call = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const isLogin = url.pathname === "/v1/session";
    requests.push({ url, isLogin, ...init });
    return isLogin ? logins[Math.min(login++, logins.length - 1)]() : answers[Math.min(call++, answers.length - 1)]();
  };
  return new EBoekhoudenClient("fake-token", "test");
}

const calls = () => requests.filter((r) => !r.isLogin);
const logins = () => requests.filter((r) => r.isLogin);

test("retryDelayMs reads seconds and dates, and otherwise backs off", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(retryDelayMs("5", 0), 5000);
  assert.equal(retryDelayMs("Thu, 01 Jan 2026 00:00:10 GMT", 0, now), 10_000);
  assert.equal(retryDelayMs("Wed, 31 Dec 2025 23:59:00 GMT", 0, now), 0);
  assert.deepEqual([0, 1, 2].map((n) => retryDelayMs(null, n)), [1000, 2000, 4000]);
  assert.equal(retryDelayMs("nonsense", 1), 2000);
});

test("logs in once and only talks to e-Boekhouden, without following redirects", async () => {
  const client = fakeApi([() => json(200, { items: ["Café €"] })]);
  const [first] = await Promise.all([
    client.request("GET", "/v1/ledger", { query: { limit: 5, code: undefined, category: "" } }),
    client.request("GET", "/v1/unit"),
  ]);
  assert.deepEqual(first, { items: ["Café €"] });
  assert.equal(logins().length, 1);
  assert.deepEqual(JSON.parse(logins()[0].body), { accessToken: "fake-token", source: "test" });
  assert.equal(calls()[0].url.search, "?limit=5");
  for (const r of requests) {
    assert.equal(r.url.origin, "https://api.e-boekhouden.nl");
    assert.equal(r.redirect, "error");
    assert.ok(r.signal instanceof AbortSignal);
  }
  for (const r of calls()) assert.equal(r.headers.Authorization, "Bearer session");
});

test("logs in again when the session has expired", async () => {
  const client = fakeApi([() => json(401, {}), () => json(200, { ok: true })]);
  assert.deepEqual(await client.request("GET", "/v1/ledger"), { ok: true });
  assert.equal(logins().length, 2);
});

test("waits and retries on the rate limit", async () => {
  const client = fakeApi([() => json(429, {}, { "Retry-After": "0" }), () => json(200, { ok: true })]);
  assert.deepEqual(await client.request("GET", "/v1/ledger"), { ok: true });
  assert.equal(calls().length, 2);
});

test("gives up after 3 retries", async () => {
  const client = fakeApi([() => json(429, { code: "API_001" }, { "Retry-After": "0" })]);
  await assert.rejects(client.request("GET", "/v1/ledger"), (err) => {
    assert.ok(err instanceof EBoekhoudenError);
    assert.equal(err.status, 429);
    assert.match(err.message, /API_001.*gave up waiting/);
    return true;
  });
  assert.equal(calls().length, 4);
});

test("does not wait when the rate limit asks for more than a minute", async () => {
  const client = fakeApi([() => json(429, {}, { "Retry-After": "61" })]);
  await assert.rejects(client.request("GET", "/v1/ledger"), /wait 61 seconds/);
  assert.equal(calls().length, 1);
});

test("refuses responses over 10 MiB, with or without a content-length", async () => {
  const big = "x".repeat(10 * 1024 * 1024 + 1);
  await assert.rejects(fakeApi([() => new Response(big)]).request("GET", "/v1/ledger"), /exceeded/);
  const announced = () => new Response("x", { headers: { "content-length": String(big.length) } });
  await assert.rejects(fakeApi([announced]).request("GET", "/v1/ledger"), /exceeded/);
});

test("shows e-Boekhouden's own error message", async () => {
  const client = fakeApi([() => json(400, { code: "FACT_019", title: "Invoice items are missing." })]);
  await assert.rejects(client.request("POST", "/v1/invoice", { body: {} }), (err) => {
    assert.ok(err instanceof EBoekhoudenError);
    assert.match(err.message, /400: FACT_019 \| Invoice items are missing\./);
    return true;
  });
});

const brokenAnswer = () =>
  new Response(new ReadableStream({ start: (c) => c.error(new Error("connection lost")) }), { status: 201 });

for (const [name, answer] of [
  ["times out", timeout],
  ["is answered only partly", brokenAnswer],
]) {
  test(`warns that a write may have been saved when it ${name}, and does not repeat it`, async () => {
    const client = fakeApi([answer]);
    await assert.rejects(client.request("POST", "/v1/invoice", { body: {} }), (err) => {
      assert.ok(err instanceof UnknownOutcomeError);
      assert.match(err.message, /MAY HAVE BEEN SAVED/);
      return true;
    });
    assert.equal(calls().length, 1);
  });
}

for (const [name, method, answers, loginAnswers] of [
  ["a read times out", "GET", [timeout], [session]],
  ["the login before a write times out", "POST", [() => json(201, {})], [timeout]],
  ["a write is refused and the new login times out", "POST", [() => json(401, {})], [session, timeout]],
]) {
  test(`does not warn about saved changes when ${name}`, async () => {
    const client = fakeApi(answers, loginAnswers);
    await assert.rejects(client.request(method, "/v1/invoice"), (err) => {
      assert.ok(!(err instanceof UnknownOutcomeError));
      assert.equal(err.name, "TimeoutError");
      return true;
    });
  });
}

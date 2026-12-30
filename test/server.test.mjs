// Starts the real server as an AI app would, with the API replaced by helpers/fake-api.mjs.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SERVER = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const FAKE_API = new URL("./helpers/fake-api.mjs", import.meta.url).href;
const WRITE = { EBOEKHOUDEN_ALLOW_WRITE: "true" };
const EMAIL = { ...WRITE, EBOEKHOUDEN_ALLOW_EMAIL: "true" };

const invoice = {
  relationId: 1,
  templateId: 2,
  termOfPayment: 14,
  items: [{ description: "Training", pricePerUnit: 100, vatCode: "HOOG_VERK_21", ledgerId: 3 }],
};
const email = { fromEmail: "me@example.com", subject: "Invoice", body: "Hello" };

async function withServer(env, run) {
  const dir = mkdtempSync(join(tmpdir(), "eboekhouden-test-"));
  const log = join(dir, "requests.log");
  writeFileSync(log, "");
  const client = new Client({ name: "test", version: "1.0.0" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["--import", FAKE_API, SERVER],
        env: { EBOEKHOUDEN_API_TOKEN: "fake-token", FAKE_API_LOG: log, ...env },
        stderr: "ignore",
      }),
    );
    await run({
      tools: async () => (await client.listTools()).tools,
      call: async (name, args = {}) => {
        const res = await client.callTool({ name, arguments: args });
        return { isError: res.isError === true, text: res.content[0].text };
      },
      // Everything sent to the API, apart from logging in.
      sent: () =>
        readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .filter((r) => r.path !== "/v1/session"),
    });
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("is read-only by default", () =>
  withServer({}, async ({ tools, call, sent }) => {
    const list = await tools();
    assert.equal(list.length, 20);
    assert.ok(list.every((t) => t.annotations.readOnlyHint === true));
    assert.ok((await call("create_invoice", invoice)).isError);
    assert.deepEqual(sent(), []);
  }));

test("email alone does not turn on writing", () =>
  withServer({ EBOEKHOUDEN_ALLOW_EMAIL: "true" }, async ({ tools }) => {
    assert.equal((await tools()).length, 20);
  }));

test("write mode adds four tools and marks the risky ones", () =>
  withServer(WRITE, async ({ tools }) => {
    const list = await tools();
    assert.equal(list.length, 24);
    const write = list.filter((t) => !t.annotations.readOnlyHint);
    assert.deepEqual(Object.fromEntries(write.map((t) => [t.name, t.annotations.destructiveHint])), {
      create_relation: false,
      update_relation: true,
      create_invoice: true,
      create_mutation: true,
    });
  }));

test("turns search arguments into API filters", () =>
  withServer({}, async ({ call, sent }) => {
    await call("list_relations", { name: "%jansen%", city: "Utrecht" });
    await call("list_invoices", { dateFrom: "2026-01-01", dateTo: "2026-12-31" });
    await call("list_invoices", { dateFrom: "2026-01-01" });
    await call("list_invoices", { dateTo: "2026-12-31" });
    assert.deepEqual(
      sent().map((r) => r.query),
      [
        { "name[like]": "%jansen%", city: "Utrecht" },
        { "date[range]": "2026-01-01,2026-12-31" },
        { "date[gte]": "2026-01-01" },
        { "date[lte]": "2026-12-31" },
      ],
    );
  }));

test("creates and books an invoice without emailing it", () =>
  withServer(WRITE, async ({ call, sent }) => {
    const res = await call("create_invoice", { ...invoice, date: "2026-05-01", bookAsMutation: { ledgerId: 4 } });
    assert.equal(res.isError, false, res.text);
    assert.equal(sent().length, 1);
    assert.equal(sent()[0].method, "POST");
    assert.equal(sent()[0].path, "/v1/invoice");
    assert.deepEqual(sent()[0].body, { ...invoice, date: "2026-05-01", mutation: { ledgerId: 4 } });
  }));

test("dates an invoice today in local time, also just after midnight", () =>
  withServer({ ...WRITE, TZ: "Europe/Amsterdam", FAKE_NOW: "2026-12-31T23:30:00Z" }, async ({ call, sent }) => {
    await call("create_invoice", invoice);
    assert.equal(sent()[0].body.date, "2027-01-01");
  }));

test("refuses to email when emailing is off, and creates nothing", () =>
  withServer(WRITE, async ({ call, sent }) => {
    const res = await call("create_invoice", { ...invoice, sendEmail: email });
    assert.ok(res.isError);
    assert.match(res.text, /no invoice was created/);
    assert.deepEqual(sent(), []);
  }));

test("emails an invoice when emailing is on, but not from an invalid address", () =>
  withServer(EMAIL, async ({ call, sent }) => {
    assert.ok((await call("create_invoice", { ...invoice, sendEmail: { ...email, fromEmail: "nope" } })).isError);
    assert.deepEqual(sent(), []);
    assert.equal((await call("create_invoice", { ...invoice, sendEmail: email })).isError, false);
    assert.deepEqual(sent()[0].body.email, email);
  }));

test("updates only the given fields of a relation", () =>
  withServer(WRITE, async ({ call, sent }) => {
    await call("update_relation", { id: 7, city: "Utrecht" });
    assert.equal(sent()[0].method, "PATCH");
    assert.equal(sent()[0].path, "/v1/relation/7");
    assert.deepEqual(sent()[0].body, { city: "Utrecht" });
  }));

test("passes API errors and the may-have-been-saved warning on to the assistant", async () => {
  await withServer({ ...WRITE, FAKE_API_SCENARIO: "refused" }, async ({ call }) => {
    const res = await call("create_invoice", invoice);
    assert.ok(res.isError);
    assert.match(res.text, /FACT_019/);
    assert.doesNotMatch(res.text, /MAY HAVE BEEN SAVED/);
  });
  await withServer({ ...WRITE, FAKE_API_SCENARIO: "timeout" }, async ({ call, sent }) => {
    const res = await call("create_invoice", invoice);
    assert.ok(res.isError);
    assert.match(res.text, /MAY HAVE BEEN SAVED/);
    assert.equal(sent().length, 1);
  });
});

// Loaded into the server process with --import. Replaces fetch completely, so no test ever reaches
// the real e-Boekhouden API. Every request is written to FAKE_API_LOG for the test to check.
import { appendFileSync } from "node:fs";

const scenario = process.env.FAKE_API_SCENARIO ?? "";
const json = (status, body) => new Response(JSON.stringify(body), { status });

if (process.env.FAKE_NOW) {
  const RealDate = Date;
  const now = RealDate.parse(process.env.FAKE_NOW);
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  };
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  const isSession = url.pathname === "/v1/session";
  appendFileSync(
    process.env.FAKE_API_LOG,
    JSON.stringify({
      method: init.method,
      host: url.host,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: init.body ? JSON.parse(init.body) : undefined,
    }) + "\n",
  );

  if (isSession) {
    return init.method === "DELETE" ? new Response(null, { status: 204 }) : json(200, { token: "session", expiresIn: 3600 });
  }
  if (scenario === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  if (scenario === "refused") return json(400, { code: "FACT_019", title: "Invoice items are missing." });
  if (init.method === "GET") return json(200, { items: [], count: 0 });
  return json(201, { id: 1 });
};

#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { EBoekhoudenClient, type Query } from "./client.js";

const apiToken = process.env.EBOEKHOUDEN_API_TOKEN;
if (!apiToken) {
  console.error(
    "EBOEKHOUDEN_API_TOKEN is not set. Create one in e-Boekhouden under Beheer > Inrichting > Koppelingen > e-Boekhouden API (not 'API/SOAP (oud)') and pass it as an environment variable.",
  );
  process.exit(1);
}
const allowWrite = /^(1|true|yes)$/i.test(process.env.EBOEKHOUDEN_ALLOW_WRITE ?? "");
const allowEmail = allowWrite && /^(1|true|yes)$/i.test(process.env.EBOEKHOUDEN_ALLOW_EMAIL ?? "");
const client = new EBoekhoudenClient(apiToken, process.env.EBOEKHOUDEN_SOURCE ?? "eboekh_mcp");

const server = new McpServer({ name: "eboekhouden", version: "0.1.0" });

// ---------- helpers ----------

const READ = { readOnlyHint: true, openWorldHint: true } as const;
const WRITE_ADDITIVE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
const WRITE_DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const;

function localToday(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const id = z.number().int().positive();

const paging = {
  limit: z.number().int().min(1).max(2000).optional().describe("Max items to return (1–2000, default 100)."),
  offset: z.number().int().min(0).optional().describe("Number of items to skip, for paging."),
};

const textHint = "Exact match, or use % (any characters) and ? (one character) as wildcards, e.g. %jansen%.";

/** String filter: exact match, or [like] when the value contains a wildcard. */
function text(q: Query, key: string, value?: string) {
  if (value === undefined || value === "") return;
  if (/[%?]/.test(value)) q[`${key}[like]`] = value;
  else q[key] = value;
}

/** Date filter: the API allows one filter per parameter, so from+to becomes [range]. */
function dateRange(q: Query, key: string, from?: string, to?: string) {
  if (from && to) q[`${key}[range]`] = `${from},${to}`;
  else if (from) q[`${key}[gte]`] = from;
  else if (to) q[`${key}[lte]`] = to;
}

function result(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

type Handler<A> = (args: A) => Promise<unknown>;
function wrap<A>(fn: Handler<A>) {
  return async (args: A) => {
    try {
      return result(await fn(args));
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }] };
    }
  };
}

const get = (path: string, query?: Query) => client.request("GET", path, { query });

// ---------- reference data ----------

const VAT_CODES_NL = {
  sales: {
    HOOG_VERK_21: "21% VAT",
    LAAG_VERK_9: "9% VAT",
    VERL_VERK: "Reverse charge 21%",
    VERL_VERK_L9: "Reverse charge 9%",
    BU_EU_VERK: "Delivery outside the EU 0%",
    BI_EU_VERK_D: "Services within the EU 0%",
    AFST_VERK: "Distance selling within the EU 0%",
    AFW_VERK: "Divergent (give vatAmount yourself)",
  },
  purchases: {
    HOOG_INK_21: "21% VAT",
    LAAG_INK_9: "9% VAT",
    VERL_INK: "Reverse charge 21%",
    VERL_INK_L9: "Reverse charge 9%",
    BU_EU_INK: "Delivery/services outside the EU 0%",
    BI_EU_INK: "Delivery/services within the EU 0%",
    BI_EU_VERK: "Delivery within the EU 0%",
    AFW: "Divergent (give vatAmount yourself)",
  },
  none: { GEEN: "No VAT" },
  note: "NL codes only. Belgian administrations use BE_* codes (see https://api.e-boekhouden.nl/scalar/).",
};

const MUTATION_TYPES = {
  1: "Invoice received (purchase invoice)",
  2: "Invoice sent (sales invoice)",
  3: "Invoice payment received",
  4: "Invoice payment sent",
  5: "Money received",
  6: "Money sent",
  7: "General journal entry (memoriaal)",
};

server.registerTool(
  "list_vat_codes",
  {
    title: "List VAT codes",
    description: "List the Dutch VAT codes (BTW-codes) the API accepts on invoice items and mutation rows, plus the mutation type numbers.",
    annotations: { ...READ, openWorldHint: false },
  },
  wrap(async () => ({ vatCodes: VAT_CODES_NL, mutationTypes: MUTATION_TYPES })),
);

// ---------- administration ----------

server.registerTool(
  "get_administrations",
  {
    title: "Get administrations",
    description: "Get the administration (company) this API token belongs to, plus any linked administrations. e-Boekhouden only allows this for accountant accounts; other accounts get error EP_001.",
    annotations: READ,
  },
  wrap(async () => ({
    administration: await get("/v1/administration"),
    linked: await get("/v1/administration/linked").catch((e: Error) => ({ error: e.message })),
  })),
);

// ---------- ledgers ----------

server.registerTool(
  "list_ledgers",
  {
    title: "List ledger accounts",
    description: "List ledger accounts (grootboekrekeningen) with their IDs, codes, descriptions and categories. Ledger IDs are needed to create invoices and mutations.",
    inputSchema: {
      code: z.string().optional().describe(`Ledger code. ${textHint}`),
      category: z.string().optional().describe("Ledger category, e.g. BAL (balance), VW (profit & loss), FIN (bank/cash), DEB, CRED."),
      ...paging,
    },
    annotations: READ,
  },
  wrap(async (a) => {
    const q: Query = { limit: a.limit, offset: a.offset };
    text(q, "code", a.code);
    text(q, "category", a.category);
    return get("/v1/ledger", q);
  }),
);

server.registerTool(
  "get_ledger",
  { title: "Get ledger account", description: "Get one ledger account by ID.", inputSchema: { id }, annotations: READ },
  wrap(async (a) => get(`/v1/ledger/${a.id}`)),
);

const balanceParams = {
  from: date.optional().describe("Start date (YYYY-MM-DD). When given, the result is the change over the period instead of the balance."),
  to: date.optional().describe("Balance at this date, inclusive (YYYY-MM-DD)."),
  costCenterId: id.optional().describe("Only count mutations on this cost center."),
};

server.registerTool(
  "get_ledger_balances",
  {
    title: "Get all ledger balances",
    description: "Get the balance of every ledger account (a trial balance / proefbalans). Give from+to for the movement over a period, e.g. a profit & loss for a year.",
    inputSchema: balanceParams,
    annotations: READ,
  },
  wrap(async (a) => get("/v1/ledger/balances", { from: a.from, to: a.to, costCenterId: a.costCenterId })),
);

server.registerTool(
  "get_ledger_balance",
  {
    title: "Get one ledger balance",
    description: "Get the balance of one ledger account, optionally for a period or cost center.",
    inputSchema: { id, ...balanceParams },
    annotations: READ,
  },
  wrap(async (a) => get(`/v1/ledger/${a.id}/balance`, { from: a.from, to: a.to, costCenterId: a.costCenterId })),
);

// ---------- relations ----------

server.registerTool(
  "list_relations",
  {
    title: "Search relations",
    description: "Search relations (customers and suppliers, 'relaties'). Returns their IDs, needed for invoices and mutations.",
    inputSchema: {
      name: z.string().optional().describe(`Company or person name. ${textHint}`),
      code: z.string().optional().describe(`Relation code. ${textHint}`),
      email: z.string().optional().describe(`Email address. ${textHint}`),
      contact: z.string().optional().describe(`Contact person. ${textHint}`),
      city: z.string().optional().describe(`City. ${textHint}`),
      type: z.enum(["B", "P"]).optional().describe("B = business, P = private person."),
      ...paging,
    },
    annotations: READ,
  },
  wrap(async (a) => {
    const q: Query = { limit: a.limit, offset: a.offset, type: a.type };
    text(q, "name", a.name);
    text(q, "code", a.code);
    text(q, "email", a.email);
    text(q, "contact", a.contact);
    text(q, "city", a.city);
    return get("/v1/relation", q);
  }),
);

server.registerTool(
  "get_relation",
  { title: "Get relation", description: "Get all details of one relation by ID.", inputSchema: { id }, annotations: READ },
  wrap(async (a) => get(`/v1/relation/${a.id}`)),
);

// ---------- invoices ----------

server.registerTool(
  "list_invoices",
  {
    title: "Search invoices",
    description: "Search sales invoices made in e-Boekhouden's invoicing module, with totals and a PDF link.",
    inputSchema: {
      invoiceNumber: z.string().optional().describe(`Invoice number. ${textHint}`),
      relationId: id.optional().describe("Only invoices for this relation."),
      dateFrom: date.optional().describe("Invoice date on or after (YYYY-MM-DD)."),
      dateTo: date.optional().describe("Invoice date on or before (YYYY-MM-DD)."),
      ...paging,
    },
    annotations: READ,
  },
  wrap(async (a) => {
    const q: Query = { limit: a.limit, offset: a.offset, relationId: a.relationId };
    text(q, "invoiceNumber", a.invoiceNumber);
    dateRange(q, "date", a.dateFrom, a.dateTo);
    return get("/v1/invoice", q);
  }),
);

server.registerTool(
  "get_invoice",
  { title: "Get invoice", description: "Get one invoice by ID, including its lines.", inputSchema: { id }, annotations: READ },
  wrap(async (a) => get(`/v1/invoice/${a.id}`)),
);

server.registerTool(
  "list_outstanding_invoices",
  {
    title: "List outstanding invoices",
    description: "List unpaid or partly paid invoices: debtors (customers who owe you) or creditors (suppliers you owe).",
    inputSchema: {
      credDeb: z.enum(["D", "C"]).describe("D = debtors (receivables), C = creditors (payables)."),
      invoiceNumber: z.string().optional().describe(`Invoice number. ${textHint}`),
      ...paging,
    },
    annotations: READ,
  },
  wrap(async (a) => {
    const q: Query = { limit: a.limit, offset: a.offset, credDeb: a.credDeb };
    text(q, "invoiceNumber", a.invoiceNumber);
    return get("/v1/mutation/invoice/outstanding", q);
  }),
);

server.registerTool(
  "list_invoice_templates",
  {
    title: "List invoice templates",
    description: "List invoice layouts (factuursjablonen). A templateId is required to create an invoice.",
    inputSchema: { ...paging },
    annotations: READ,
  },
  wrap(async (a) => get("/v1/invoicetemplate", { limit: a.limit, offset: a.offset })),
);

server.registerTool(
  "list_email_templates",
  { title: "List email templates", description: "List email templates for sending invoices.", inputSchema: { ...paging }, annotations: READ },
  wrap(async (a) => get("/v1/emailtemplate", { limit: a.limit, offset: a.offset })),
);

// ---------- mutations ----------

server.registerTool(
  "list_mutations",
  {
    title: "Search mutations",
    description:
      "Search bookkeeping entries (mutaties). Types: 1 invoice received, 2 invoice sent, 3 payment received, 4 payment sent, 5 money received, 6 money sent, 7 journal entry.",
    inputSchema: {
      type: z.number().int().min(1).max(7).optional().describe("Mutation type, 1–7."),
      description: z.string().optional().describe(`Description. ${textHint}`),
      invoiceNumber: z.string().optional().describe(`Invoice number. ${textHint}`),
      dateFrom: date.optional().describe("Date on or after (YYYY-MM-DD)."),
      dateTo: date.optional().describe("Date on or before (YYYY-MM-DD)."),
      ...paging,
    },
    annotations: READ,
  },
  wrap(async (a) => {
    const q: Query = { limit: a.limit, offset: a.offset, type: a.type };
    text(q, "description", a.description);
    text(q, "invoiceNumber", a.invoiceNumber);
    dateRange(q, "date", a.dateFrom, a.dateTo);
    return get("/v1/mutation", q);
  }),
);

server.registerTool(
  "get_mutation",
  { title: "Get mutation", description: "Get one mutation by its number, including all rows.", inputSchema: { id }, annotations: READ },
  wrap(async (a) => get(`/v1/mutation/${a.id}`)),
);

// ---------- products, cost centers, units ----------

server.registerTool(
  "list_products",
  {
    title: "List products",
    description: "List products/articles that can be used as invoice lines.",
    inputSchema: {
      code: z.string().optional().describe(`Product code. ${textHint}`),
      groupCode: z.string().optional().describe(`Product group code. ${textHint}`),
      ...paging,
    },
    annotations: READ,
  },
  wrap(async (a) => {
    const q: Query = { limit: a.limit, offset: a.offset };
    text(q, "code", a.code);
    text(q, "groupCode", a.groupCode);
    return get("/v1/product", q);
  }),
);

server.registerTool(
  "get_product",
  { title: "Get product", description: "Get one product by ID.", inputSchema: { id }, annotations: READ },
  wrap(async (a) => get(`/v1/product/${a.id}`)),
);

server.registerTool(
  "list_product_groups",
  { title: "List product groups", description: "List product groups.", annotations: READ },
  wrap(async () => get("/v1/product/groups")),
);

server.registerTool(
  "list_cost_centers",
  {
    title: "List cost centers",
    description: "List cost centers (kostenplaatsen).",
    inputSchema: {
      description: z.string().optional().describe(`Description. ${textHint}`),
      parentId: id.optional().describe("Only children of this cost center."),
      ...paging,
    },
    annotations: READ,
  },
  wrap(async (a) => {
    const q: Query = { limit: a.limit, offset: a.offset, parentId: a.parentId };
    text(q, "description", a.description);
    return get("/v1/costcenter", q);
  }),
);

server.registerTool(
  "list_units",
  { title: "List units", description: "List units (eenheden) for invoice lines.", inputSchema: { ...paging }, annotations: READ },
  wrap(async (a) => get("/v1/unit", { limit: a.limit, offset: a.offset })),
);

// ---------- write tools (only with EBOEKHOUDEN_ALLOW_WRITE=true) ----------

if (allowWrite) {
  const vatCode = z.string().describe("VAT code, e.g. HOOG_VERK_21 (sales 21%), HOOG_INK_21 (purchase 21%), GEEN. See list_vat_codes.");

  const relationFields = {
    type: z.enum(["B", "P"]).optional().describe("B = business (default), P = private person."),
    code: z.string().optional().describe("Relation code; generated when empty."),
    name: z.string().optional().describe("Company or person name."),
    contact: z.string().optional(),
    salutation: z.string().optional(),
    address: z.string().optional(),
    postalCode: z.string().optional(),
    city: z.string().optional(),
    country: z.string().optional().describe("Country code, e.g. NL."),
    phoneNumber: z.string().optional(),
    mobilePhoneNumber: z.string().optional(),
    emailAddress: z.string().optional(),
    emailAddressInvoice: z.string().optional().describe("Address invoices are sent to."),
    website: z.string().optional(),
    vatNumber: z.string().optional(),
    companyRegistrationNumber: z.string().optional().describe("KvK number."),
    iban: z.string().optional(),
    bic: z.string().optional(),
    termOfPayment: z.number().int().optional().describe("Payment term in days."),
    note: z.string().optional(),
    inactive: z.boolean().optional(),
  };

  server.registerTool(
    "create_relation",
    {
      title: "Create relation",
      description: "Create a new customer or supplier. Search with list_relations first to avoid duplicates.",
      inputSchema: { ...relationFields, name: z.string().describe("Company or person name.") },
      annotations: WRITE_ADDITIVE,
    },
    wrap(async (a) => client.request("POST", "/v1/relation", { body: a })),
  );

  server.registerTool(
    "update_relation",
    {
      title: "Update relation",
      description: "Change fields of an existing relation. Only the fields you give are changed.",
      inputSchema: { id, ...relationFields },
      annotations: { ...WRITE_DESTRUCTIVE, idempotentHint: true },
    },
    wrap(async ({ id: relId, ...fields }) => client.request("PATCH", `/v1/relation/${relId}`, { body: fields })),
  );

  const sendEmailSchema = z
    .object({
      fromEmail: z.email(),
      fromName: z.string().optional(),
      subject: z.string(),
      body: z.string().describe("HTML allowed."),
      attachUbl: z.boolean().optional(),
    })
    .optional()
    .describe("Emails the invoice to the relation right away. Omit to only create it.");

  server.registerTool(
    "create_invoice",
    {
      title: "Create invoice",
      description:
        "Create a sales invoice in the invoicing module. Needs a relationId (list_relations), templateId (list_invoice_templates) and a revenue ledgerId per line (list_ledgers, category VW). " +
        "Set bookAsMutation to also book it in the administration. " +
        (allowEmail
          ? "If sendEmail is given, the invoice is emailed to the customer IMMEDIATELY — only do that when the user explicitly asked to send it."
          : "Emailing invoices is disabled unless EBOEKHOUDEN_ALLOW_EMAIL=true is also set."),
      inputSchema: {
        relationId: id,
        templateId: id.describe("Invoice template ID."),
        termOfPayment: z.number().int().min(0).describe("Payment term in days, e.g. 14 or 30."),
        date: date.optional().describe("Invoice date (YYYY-MM-DD); defaults to today."),
        invoiceNumber: z.string().optional().describe("Must end with a number. Leave empty to get the next number."),
        inExVat: z.enum(["EX", "IN"]).optional().describe("Whether pricePerUnit excludes (EX, default) or includes (IN) VAT."),
        reference: z.string().optional(),
        text: z.string().optional().describe("Free text on the invoice."),
        items: z
          .array(
            z.object({
              description: z.string(),
              quantity: z.number().optional().describe("Defaults to 1."),
              pricePerUnit: z.number().optional(),
              vatCode,
              ledgerId: id.describe("Revenue ledger (category VW or BAL)."),
              productId: id.optional(),
              unitId: id.optional(),
              costCenterId: id.optional(),
              discountPercentage: z.number().optional(),
              discountAmount: z.number().optional(),
            }),
          )
          .min(1),
        bookAsMutation: z
          .object({
            ledgerId: id.describe("Debtors ledger the invoice is booked against."),
            description: z.string().optional(),
            paymentReference: z.string().optional(),
          })
          .optional()
          .describe("Also process the invoice as a mutation in the administration."),
        // When emailing is off, keep the field so a request to email is refused instead of silently dropped.
        sendEmail: allowEmail
          ? sendEmailSchema
          : z.unknown().optional().describe("Disabled in this setup. Do not use: the call is refused and no invoice is created."),
        emailTemplateId: id.optional(),
        print: z.boolean().optional(),
      },
      annotations: WRITE_DESTRUCTIVE,
    },
    wrap(async (args) => {
      const { bookAsMutation, sendEmail, date: d, ...rest } = args;
      if (sendEmail != null && !allowEmail) {
        throw new Error(
          "Emailing invoices is turned off, so no invoice was created. Leave out sendEmail to create it without emailing, " +
            "or set EBOEKHOUDEN_ALLOW_EMAIL=true and restart the server.",
        );
      }
      return client.request("POST", "/v1/invoice", {
        body: {
          ...rest,
          date: d ?? localToday(),
          ...(bookAsMutation ? { mutation: bookAsMutation } : {}),
          ...(sendEmail ? { email: sendEmail } : {}),
        },
      });
    }),
  );

  server.registerTool(
    "create_mutation",
    {
      title: "Create mutation",
      description:
        "Book an entry (mutatie) in the administration. Types: 1 invoice received, 2 invoice sent, 3 payment received, 4 payment sent, 5 money received, 6 money sent, 7 journal entry. " +
        "ledgerId is the main account: the creditors/debtors ledger for 1–2, the bank/cash ledger for 3–6. Each row holds an amount, VAT code and (for types 1, 2, 5, 6, 7) a ledgerId. " +
        "Payment rows (types 3, 4) need the invoiceNumber being paid. Booked entries affect the books, so confirm details with the user first.",
      inputSchema: {
        type: z.number().int().min(1).max(7),
        date,
        ledgerId: id,
        relationId: id.optional().describe("Required for invoice types 1 and 2."),
        invoiceNumber: z.string().optional(),
        description: z.string().optional(),
        termOfPayment: z.number().int().optional(),
        paymentReference: z.string().optional(),
        inExVat: z.enum(["EX", "IN"]).optional().describe("Whether row amounts exclude (EX) or include (IN) VAT."),
        rows: z
          .array(
            z.object({
              amount: z.number(),
              vatCode,
              ledgerId: id.optional(),
              vatAmount: z.number().optional().describe("Only with vatCode AFW or AFW_VERK."),
              description: z.string().optional(),
              invoiceNumber: z.string().optional(),
              relationId: id.optional(),
              costCenterId: id.optional(),
            }),
          )
          .min(1),
      },
      annotations: WRITE_DESTRUCTIVE,
    },
    wrap(async (a) => client.request("POST", "/v1/mutation", { body: { ...a, type: String(a.type) } })),
  );
}

// ---------- start ----------

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  const mode = allowEmail ? "read + write + email" : allowWrite ? "read + write" : "read-only";
  console.error(`e-Boekhouden MCP server running (${mode}).`);
}

const shutdown = async () => {
  await client.endSession();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdin.on("end", shutdown);

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

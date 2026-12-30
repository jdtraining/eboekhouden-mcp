# e-Boekhouden MCP server

**🇳🇱 [Nederlandse versie](README.nl.md)** · 🇬🇧 English

Connect an AI assistant such as Claude or GitHub Copilot to your [e-Boekhouden.nl](https://www.e-boekhouden.nl) administration. Ask questions about your bookkeeping in plain language, and (if you allow it) let the assistant create invoices, customers and bookings for you.

It uses e-Boekhouden's official REST API and runs on your own computer, with your own API token.

> **Unofficial.** This project is not made by, affiliated with or endorsed by e-Boekhouden.nl. "e-Boekhouden" is a trademark of its owner.

## What can you do with it?

Some examples of what you can ask once it's connected:

- "Which invoices are still unpaid, and by whom?"
- "What was my revenue per month this year?"
- "Show the balance of ledger 1300 Debiteuren on 31 December."
- "Create an invoice for Jansen BV: 2 days of training at €575, 21% VAT, same as last month."
- "Book this purchase invoice of €121 incl. VAT on ledger 4500."

The assistant looks up the right customer, ledger accounts, VAT codes and templates itself, using the tools listed [below](#tools).

## Requirements

- An **e-Boekhouden.nl** subscription.
- **Node.js 18 or newer** ([download](https://nodejs.org)). Check with `node -v`.
- An AI app that supports MCP servers, for example **Claude Desktop**, **Claude Code** or **GitHub Copilot in VS Code**.

## Installation

### 1. Create an API token in e-Boekhouden

1. Log in to e-Boekhouden and go to **Beheer > Inrichting > Koppelingen**.
2. Choose **e-Boekhouden API**. Not *API/SOAP (oud)*: that is the old API, which this server doesn't use.
3. Click **Verder**, then **Toevoegen**.
4. Copy the token and keep it somewhere safe, such as a password manager. **It is shown only once.**

Treat the token like a password: anyone who has it can read and change your bookkeeping.

### 2. Download and build the server

```powershell
git clone https://github.com/jdtraining/eboekhouden-mcp.git
cd eboekhouden-mcp
npm ci --ignore-scripts
npm run build
```

`npm ci --ignore-scripts` installs the exact locked dependencies from `package-lock.json` without running install scripts, and `npm run build` compiles the server. Without git, use **Code > Download ZIP** on GitHub, unpack it, and run those commands in that folder.

You need the full path to `dist/index.js` in the next step, for example `C:\Users\you\eboekhouden-mcp\dist\index.js`. To print it:

```powershell
(Resolve-Path dist\index.js).Path
```

On macOS or Linux: `realpath dist/index.js`.

### 3. Connect it to your AI app

Replace `your-token` with your API token and the path with your own path. Start with `EBOEKHOUDEN_ALLOW_WRITE` set to `false` (read-only); see [Write mode](#write-mode) for turning it on.

<details open>
<summary><b>Claude Desktop</b></summary>

Open **Settings > Developer > Edit Config**, or open the file directly:

- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`

Add the server (keep anything else that is already in the file):

```json
{
  "mcpServers": {
    "eboekhouden": {
      "command": "node",
      "args": ["C:\\Users\\you\\eboekhouden-mcp\\dist\\index.js"],
      "env": {
        "EBOEKHOUDEN_API_TOKEN": "your-token",
        "EBOEKHOUDEN_ALLOW_WRITE": "false"
      }
    }
  }
}
```

In JSON, write every backslash in a Windows path twice (`\\`). Quit Claude Desktop completely and start it again.

</details>

<details>
<summary><b>Claude Code</b></summary>

```powershell
claude mcp add eboekhouden --scope user -e EBOEKHOUDEN_ALLOW_WRITE=false -- node "C:\Users\you\eboekhouden-mcp\dist\index.js"
```

Then add `EBOEKHOUDEN_API_TOKEN` to the `eboekhouden` entry in `~/.claude.json` (instead of passing `-e EBOEKHOUDEN_API_TOKEN=...` on the command line, which would save your token in shell history). On macOS/Linux, restrict permissions with `chmod 600 ~/.claude.json`.

Start a new session. `/mcp` shows whether the server is connected.

</details>

<details>
<summary><b>GitHub Copilot in VS Code</b></summary>

Run **MCP: Open User Configuration** from the Command Palette (or create `.vscode/mcp.json` in a project), and add:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "eboekhouden-token",
      "description": "e-Boekhouden API token",
      "password": true
    }
  ],
  "servers": {
    "eboekhouden": {
      "type": "stdio",
      "command": "node",
      "args": ["C:\\Users\\you\\eboekhouden-mcp\\dist\\index.js"],
      "env": {
        "EBOEKHOUDEN_API_TOKEN": "${input:eboekhouden-token}",
        "EBOEKHOUDEN_ALLOW_WRITE": "false"
      }
    }
  }
}
```

VS Code asks for the token the first time and stores it securely, so it isn't in the file. Use Copilot Chat in **Agent** mode.

</details>

<details>
<summary><b>Other MCP apps</b></summary>

Any app that can start a local (stdio) MCP server works. Give it:

- command: `node`
- argument: the full path to `dist/index.js`
- environment variables: see [Settings](#settings)

Microsoft 365 Copilot and Copilot Studio only accept remote (HTTPS) MCP servers, so they can't use this server as it is.

</details>

### 4. Try it

Ask your assistant: *"Show my ledger accounts in e-Boekhouden."* If you get a list, everything works.

## Write mode

By default the server is **read-only**: it can look things up but can't change anything. With `EBOEKHOUDEN_ALLOW_WRITE` set to `true`, it also offers tools to create customers, invoices and bookings. These go **straight into your real bookkeeping**.

Tips for working safely:

- Start read-only and turn on write mode only once you trust how it works.
- Let the assistant show you each invoice or booking before it creates it. Claude and Copilot ask for your approval before every write tool call, unless you've allowed it permanently.
- `create_invoice` can only email invoices when **both** `EBOEKHOUDEN_ALLOW_WRITE=true` and `EBOEKHOUDEN_ALLOW_EMAIL=true` are set. When enabled, `sendEmail` mails the invoice to your customer **immediately**. Ask for it only when you mean to send.
- Check what was created in e-Boekhouden itself. You remain responsible for your bookkeeping.

After changing a setting, restart the server: restart your app, or reconnect the server.

## Tools

**Read (always available)**

| Tool | What it does |
|---|---|
| `list_ledgers`, `get_ledger` | Ledger accounts (grootboekrekeningen) |
| `get_ledger_balances`, `get_ledger_balance` | Balances or movements over a period (trial balance, P&L) |
| `list_relations`, `get_relation` | Customers and suppliers |
| `list_invoices`, `get_invoice` | Sales invoices, with PDF link |
| `list_outstanding_invoices` | Open receivables (debtors) or payables (creditors) |
| `list_mutations`, `get_mutation` | Bookkeeping entries |
| `list_products`, `get_product`, `list_product_groups` | Products and product groups |
| `list_cost_centers`, `list_units` | Cost centers and units |
| `list_invoice_templates`, `list_email_templates` | Invoice and email templates |
| `list_vat_codes` | VAT codes and mutation types (built-in reference) |
| `get_administrations` | Your administration and linked ones (**accountant accounts only**) |

**Write (only with `EBOEKHOUDEN_ALLOW_WRITE=true`)**

| Tool | What it does |
|---|---|
| `create_relation`, `update_relation` | Add or change a customer or supplier |
| `create_invoice` | Create a sales invoice; optionally book it and/or email it |
| `create_mutation` | Book an entry (purchase invoice, payment, journal entry, …) |

Text filters accept the wildcards `%` (any characters) and `?` (one character), for example `%jansen%`. Dates use `YYYY-MM-DD`.

## Settings

| Environment variable | Default | Meaning |
|---|---|---|
| `EBOEKHOUDEN_API_TOKEN` | (required) | Your e-Boekhouden API token |
| `EBOEKHOUDEN_ALLOW_WRITE` | `false` | `true` adds the tools that create and change data |
| `EBOEKHOUDEN_ALLOW_EMAIL` | `false` | `true` (with `EBOEKHOUDEN_ALLOW_WRITE=true`) enables the `sendEmail` option on `create_invoice` to email invoices directly to customers |
| `EBOEKHOUDEN_SOURCE` | `eboekh_mcp` | Name this integration reports to e-Boekhouden; helps their support recognise it. At most 10 characters: letters, digits, underscores and spaces |

## Privacy and security

- The server runs on your computer and talks only to `https://api.e-boekhouden.nl` (HTTP redirects are rejected). It has no server, tracking or analytics of its own.
- **What the assistant reads is sent to your AI provider** (for example Anthropic or GitHub/Microsoft), because that's how the assistant can answer you. Check that this fits your privacy obligations, especially for customer data.
- Your token is stored in your app's configuration file. Don't share that file, restrict its permissions (`chmod 600` on macOS/Linux), and don't put your token in a repository or shell history. If a token leaks, delete it in e-Boekhouden and create a new one.
- **`EBOEKHOUDEN_ALLOW_WRITE=false` is enforced only by this MCP server.** The e-Boekhouden API token itself always has full read and write permissions (and linked-administration access for accountant accounts). If your AI client also has file-read or shell tools, ensure the config file holding your token is not exposed to untrusted prompts.

## Troubleshooting

| Problem | Solution |
|---|---|
| The tools don't show up | Check the path to `dist/index.js`, check that `node -v` works in a new terminal, and restart your app completely. |
| `EBOEKHOUDEN_API_TOKEN is not set` | The token is missing in the `env` section of your configuration. |
| Error 401 or an invalid token | The token is wrong or was deleted. Create a new one (step 1). Make sure it's a token for *e-Boekhouden API*, not *API/SOAP (oud)*. |
| `EP_001 ... only available to accountants` | `get_administrations` only works for accountant accounts. The other tools work normally. |
| Write tools are missing | Set `EBOEKHOUDEN_ALLOW_WRITE` to `true` and restart the server. |
| `API_001` / rate limit | e-Boekhouden limits the number of requests. The server waits and retries automatically, up to 3 times. If you still get the error, wait a moment and try again. |

## Development

```powershell
npm install        # install and build
npm run build      # build again after changes in src/
npm test           # build and run the tests (no token needed, nothing is sent to e-Boekhouden)
npm run inspect    # test the tools in the MCP Inspector (set EBOEKHOUDEN_API_TOKEN first)
```

The code is in `src/`: `client.ts` handles the API connection (session, retries) and `index.ts` defines the tools. e-Boekhouden's API documentation is at [api.e-boekhouden.nl/scalar](https://api.e-boekhouden.nl/scalar/).

Issues and pull requests are welcome.

## License

[MIT](LICENSE). This software comes without any warranty; check the results in your bookkeeping yourself.

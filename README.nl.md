# e-Boekhouden MCP-server

🇳🇱 Nederlands · **🇬🇧 [English version](README.md)**

Koppel een AI-assistent zoals Claude of GitHub Copilot aan je [e-Boekhouden.nl](https://www.e-boekhouden.nl)-administratie. Stel in gewone taal vragen over je boekhouding en laat de assistent, als je dat toestaat, facturen, relaties en boekingen voor je aanmaken.

De server gebruikt de officiële REST API van e-Boekhouden en draait op je eigen computer, met je eigen API-token.

> **Onofficieel.** Dit project is niet gemaakt door, verbonden aan of goedgekeurd door e-Boekhouden.nl. "e-Boekhouden" is een merk van de eigenaar.

## Wat kun je ermee?

Een paar voorbeelden van vragen die je kunt stellen als de koppeling werkt:

- "Welke facturen staan nog open, en bij wie?"
- "Wat was mijn omzet per maand dit jaar?"
- "Wat is het saldo van grootboekrekening 1300 Debiteuren op 31 december?"
- "Maak een factuur voor Jansen BV: 2 dagen training à € 575, 21% btw, net als vorige maand."
- "Boek deze inkoopfactuur van € 121 incl. btw op grootboekrekening 4500."

De assistent zoekt zelf de juiste relatie, grootboekrekeningen, btw-codes en factuursjablonen op, met de tools die [hieronder](#tools) staan.

## Wat heb je nodig?

- Een abonnement op **e-Boekhouden.nl**.
- **Node.js 18 of nieuwer** ([downloaden](https://nodejs.org)). Controleer met `node -v`.
- Een AI-app die MCP-servers ondersteunt, bijvoorbeeld **Claude Desktop**, **Claude Code** of **GitHub Copilot in VS Code**.

## Installatie

### 1. Maak een API-token aan in e-Boekhouden

1. Log in bij e-Boekhouden en ga naar **Beheer > Inrichting > Koppelingen**.
2. Kies **e-Boekhouden API**. Niet *API/SOAP (oud)*: dat is de oude API, die deze server niet gebruikt.
3. Klik op **Verder** en daarna op **Toevoegen**.
4. Kopieer het token en bewaar het op een veilige plek, zoals een wachtwoordmanager. **Je ziet het maar één keer.**

Behandel het token als een wachtwoord: wie het heeft, kan je boekhouding lezen en wijzigen.

### 2. Download en bouw de server

```powershell
git clone https://github.com/jdtraining/eboekhouden-mcp.git
cd eboekhouden-mcp
npm ci --ignore-scripts
npm run build
```

`npm ci --ignore-scripts` installeert exact de vastgelegde versies uit `package-lock.json` zonder install-scripts uit te voeren, en `npm run build` bouwt de server. Heb je geen git, kies dan op GitHub **Code > Download ZIP**, pak het bestand uit en voer die commando's uit in die map.

In de volgende stap heb je het volledige pad naar `dist/index.js` nodig, bijvoorbeeld `C:\Users\jij\eboekhouden-mcp\dist\index.js`. Zo zie je het:

```powershell
(Resolve-Path dist\index.js).Path
```

Op macOS of Linux: `realpath dist/index.js`.

### 3. Koppel de server aan je AI-app

Vervang `jouw-token` door je API-token en het pad door je eigen pad. Begin met `EBOEKHOUDEN_ALLOW_WRITE` op `false` (alleen lezen); hoe je schrijven aanzet, staat bij [Schrijfmodus](#schrijfmodus).

<details open>
<summary><b>Claude Desktop</b></summary>

Open **Instellingen > Ontwikkelaar > Configuratie bewerken** (Settings > Developer > Edit Config), of open het bestand rechtstreeks:

- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`

Voeg de server toe (laat staan wat al in het bestand staat):

```json
{
  "mcpServers": {
    "eboekhouden": {
      "command": "node",
      "args": ["C:\\Users\\jij\\eboekhouden-mcp\\dist\\index.js"],
      "env": {
        "EBOEKHOUDEN_API_TOKEN": "jouw-token",
        "EBOEKHOUDEN_ALLOW_WRITE": "false"
      }
    }
  }
}
```

Schrijf in JSON elke backslash in een Windows-pad dubbel (`\\`). Sluit Claude Desktop helemaal af en start het opnieuw.

</details>

<details>
<summary><b>Claude Code</b></summary>

```powershell
claude mcp add eboekhouden --scope user -e EBOEKHOUDEN_ALLOW_WRITE=false -- node "C:\Users\jij\eboekhouden-mcp\dist\index.js"
```

Voeg daarna `EBOEKHOUDEN_API_TOKEN` toe aan de `eboekhouden`-sectie in `~/.claude.json` (geef `-e EBOEKHOUDEN_API_TOKEN=...` liever niet direct op de command-line mee, anders belandt je token in je shell-geschiedenis). Beperk op macOS/Linux de rechten met `chmod 600 ~/.claude.json`.

Start een nieuwe sessie. Met `/mcp` zie je of de server verbonden is.

</details>

<details>
<summary><b>GitHub Copilot in VS Code</b></summary>

Kies in het Command Palette **MCP: Open User Configuration** (of maak `.vscode/mcp.json` aan in een project) en voeg toe:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "eboekhouden-token",
      "description": "e-Boekhouden API-token",
      "password": true
    }
  ],
  "servers": {
    "eboekhouden": {
      "type": "stdio",
      "command": "node",
      "args": ["C:\\Users\\jij\\eboekhouden-mcp\\dist\\index.js"],
      "env": {
        "EBOEKHOUDEN_API_TOKEN": "${input:eboekhouden-token}",
        "EBOEKHOUDEN_ALLOW_WRITE": "false"
      }
    }
  }
}
```

VS Code vraagt de eerste keer om het token en bewaart het veilig, zodat het niet in het bestand staat. Gebruik Copilot Chat in de modus **Agent**.

</details>

<details>
<summary><b>Andere MCP-apps</b></summary>

Elke app die een lokale (stdio) MCP-server kan starten, werkt. Geef op:

- commando: `node`
- argument: het volledige pad naar `dist/index.js`
- omgevingsvariabelen: zie [Instellingen](#instellingen)

Microsoft 365 Copilot en Copilot Studio accepteren alleen MCP-servers op afstand (HTTPS). Daar werkt deze server dus niet zomaar mee.

</details>

### 4. Probeer het uit

Vraag je assistent: *"Laat mijn grootboekrekeningen in e-Boekhouden zien."* Krijg je een lijst, dan werkt alles.

## Schrijfmodus

Standaard kan de server **alleen lezen**: hij zoekt dingen op, maar wijzigt niets. Zet je `EBOEKHOUDEN_ALLOW_WRITE` op `true`, dan komen er tools bij om relaties, facturen en boekingen aan te maken. Die komen **direct in je echte boekhouding**.

Tips om veilig te werken:

- Begin met alleen lezen en zet schrijven pas aan als je vertrouwt hoe het werkt.
- Laat de assistent elke factuur of boeking eerst aan je laten zien voordat hij die aanmaakt. Claude en Copilot vragen om toestemming voor elke schrijfactie, tenzij je die permanent hebt toegestaan.
- `create_invoice` kan facturen alleen mailen als **zowel** `EBOEKHOUDEN_ALLOW_WRITE=true` als `EBOEKHOUDEN_ALLOW_EMAIL=true` aanstaan. Als dat aanstaat, mailt `sendEmail` de factuur **meteen** naar je klant. Vraag daar alleen om als je echt wilt versturen.
- Controleer in e-Boekhouden zelf wat er is aangemaakt. Jij blijft verantwoordelijk voor je boekhouding.

Herstart de server na het wijzigen van een instelling: start je app opnieuw, of verbind de server opnieuw.

## Tools

**Lezen (altijd beschikbaar)**

| Tool | Wat het doet |
|---|---|
| `list_ledgers`, `get_ledger` | Grootboekrekeningen |
| `get_ledger_balances`, `get_ledger_balance` | Saldi of mutaties over een periode (proef- en saldibalans, winst-en-verlies) |
| `list_relations`, `get_relation` | Klanten en leveranciers (relaties) |
| `list_invoices`, `get_invoice` | Verkoopfacturen, met link naar de pdf |
| `list_outstanding_invoices` | Openstaande posten van debiteuren of crediteuren |
| `list_mutations`, `get_mutation` | Boekingen (mutaties) |
| `list_products`, `get_product`, `list_product_groups` | Artikelen en artikelgroepen |
| `list_cost_centers`, `list_units` | Kostenplaatsen en eenheden |
| `list_invoice_templates`, `list_email_templates` | Factuur- en e-mailsjablonen |
| `list_vat_codes` | Btw-codes en mutatiesoorten (ingebouwd overzicht) |
| `get_administrations` | Je administratie en gekoppelde administraties (**alleen voor accountantsaccounts**) |

**Schrijven (alleen met `EBOEKHOUDEN_ALLOW_WRITE=true`)**

| Tool | Wat het doet |
|---|---|
| `create_relation`, `update_relation` | Klant of leverancier toevoegen of wijzigen |
| `create_invoice` | Verkoopfactuur maken; eventueel meteen boeken en/of mailen |
| `create_mutation` | Boeking maken (inkoopfactuur, betaling, memoriaal, …) |

Tekstfilters ondersteunen de jokertekens `%` (willekeurige tekens) en `?` (één teken), bijvoorbeeld `%jansen%`. Datums schrijf je als `JJJJ-MM-DD`.

## Instellingen

| Omgevingsvariabele | Standaard | Betekenis |
|---|---|---|
| `EBOEKHOUDEN_API_TOKEN` | (verplicht) | Je e-Boekhouden API-token |
| `EBOEKHOUDEN_ALLOW_WRITE` | `false` | `true` voegt de tools toe die gegevens aanmaken en wijzigen |
| `EBOEKHOUDEN_ALLOW_EMAIL` | `false` | `true` (samen met `EBOEKHOUDEN_ALLOW_WRITE=true`) zet de optie `sendEmail` op `create_invoice` aan om facturen direct naar klanten te mailen |
| `EBOEKHOUDEN_SOURCE` | `eboekh_mcp` | Naam waarmee deze koppeling zich bij e-Boekhouden meldt; helpt hun support de koppeling te herkennen. Maximaal 10 tekens: letters, cijfers, underscores en spaties |

## Privacy en beveiliging

- De server draait op je eigen computer en praat alleen met `https://api.e-boekhouden.nl` (HTTP-redirects worden geweigerd). Er is geen eigen server, tracking of analytics.
- **Wat de assistent leest, gaat naar je AI-aanbieder** (bijvoorbeeld Anthropic of GitHub/Microsoft), want zo kan de assistent je antwoorden. Ga na of dat past bij je privacyverplichtingen, zeker bij klantgegevens (AVG).
- Je token staat in het configuratiebestand van je app. Deel dat bestand niet, beperk de bestandsrechten (`chmod 600` op macOS/Linux) en zet je token nooit in een repository of shell-geschiedenis. Is een token uitgelekt? Verwijder het in e-Boekhouden en maak een nieuw aan.
- **`EBOEKHOUDEN_ALLOW_WRITE=false` wordt alleen door deze MCP-server afgedwongen.** Het e-Boekhouden API-token zelf heeft altijd volledige lees- en schrijfrechten (en bij accountantsaccounts toegang tot gekoppelde administraties). Gebruik je een AI-agent die ook bestanden kan lezen of shell-commando's kan draaien, zorg dan dat het configuratiebestand met je token niet bereikbaar is voor onvertrouwde prompts.

## Problemen oplossen

| Probleem | Oplossing |
|---|---|
| De tools verschijnen niet | Controleer het pad naar `dist/index.js`, controleer dat `node -v` werkt in een nieuw terminalvenster, en start je app helemaal opnieuw. |
| `EBOEKHOUDEN_API_TOKEN is not set` | Het token ontbreekt in het `env`-deel van je configuratie. |
| Fout 401 of een ongeldig token | Het token klopt niet of is verwijderd. Maak een nieuw aan (stap 1). Let erop dat het een token is voor *e-Boekhouden API*, niet *API/SOAP (oud)*. |
| `EP_001 ... only available to accountants` | `get_administrations` werkt alleen voor accountantsaccounts. De andere tools werken gewoon. |
| De schrijftools ontbreken | Zet `EBOEKHOUDEN_ALLOW_WRITE` op `true` en herstart de server. |
| `API_001` / rate limit | e-Boekhouden beperkt het aantal verzoeken. De server wacht en probeert het automatisch opnieuw, tot 3 keer. Krijg je de fout toch, wacht dan even en probeer het nog eens. |

## Ontwikkelen

```powershell
npm install        # installeren en bouwen
npm run build      # opnieuw bouwen na wijzigingen in src/
npm test           # bouwen en de tests draaien (geen token nodig, er gaat niets naar e-Boekhouden)
npm run inspect    # tools testen in de MCP Inspector (zet eerst EBOEKHOUDEN_API_TOKEN)
```

De code staat in `src/`: `client.ts` regelt de verbinding met de API (sessie, opnieuw proberen) en `index.ts` definieert de tools. De API-documentatie van e-Boekhouden staat op [api.e-boekhouden.nl/scalar](https://api.e-boekhouden.nl/scalar/).

Issues en pull requests zijn welkom.

## Licentie

[MIT](LICENSE). Deze software wordt geleverd zonder enige garantie; controleer de resultaten in je boekhouding zelf.

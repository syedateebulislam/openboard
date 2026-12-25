# Agent Automation Contract

## Bring your own agent

**BYOA (Bring Your Own Agent), external generation v1 beta.** Available from source in [PR #24](https://github.com/syedateebulislam/openboard/pull/24), pending npm release. A capable host (Codex, Claude Code, OpenClaw or another assistant) authors the spec or delegates to its own authorized subagent. OpenBoardCLI is the deterministic local execution engine, not a second agent or model integration. No extra OpenBoard API key, model download or provider setup. Use a build whose `openboard --help` lists the external commands. The rest of this contract describes provider-backed automation.

Generation and delivery are separate choices. Existing create/update use the configured provider and the existing local, hybrid, hybrid-local or remote delivery policy. External generation v1 always targets a local preview, independent of mode. It uses no provider, auth setup, downloads or fallback. The CLI lists both kinds of dashboard. External views have their own local registry, separate from the shared Vite project, TUI and deploy commands. Names, slugs and aliases share one namespace. A pending external create reserves its selector until apply or cancellation. Competing registrations check again under the config lock. Retry a busy operation after the other writer finishes. For older collisions use the qualifiedSelector from `agent list --json`, either `external:<slug>` or `provider:<id>`. Ambiguous lookups fail. Provider update and rollback cannot target external dashboards.

```sh
openboard agent prepare --data sales.csv --name Sales --type finance --quality high --json
openboard agent apply --run "$RUN_ID" --artifact dashboard.json --json
openboard agent preview --dashboard sales --json
```

Set RUN_ID to the prepare result's runId. Use [the packaged skill](skills/openboard/SKILL.md) and [example](skills/openboard/example.json) to create dashboard.json. Prepare returns a versioned schema, title, intent, column names, types, missing counts, row count and SHA-256 fingerprint. No row samples are returned. Review metadata before sharing it. Supply flat CSV, XLSX or JSON records up to 16 MiB and 100,000 rows, with at most 200 simple headers. Use up to 500 groups per chart. JSON artifacts are limited to 64 KiB.

### Validated local imports

Prepare, apply and refresh use the same strict parser. An unchanged validated fingerprint skips reparsing. Older snapshots remain viewable and are rechecked on refresh. A rejected prepare creates no run. Invalid replacements leave the committed snapshot unchanged. Correct the original export and prepare again if the fingerprint changed.

- CSV accepts UTF-8 with or without BOM, CRLF, quoted commas and multiline fields. Headers must be unique and nonblank. Each record must match the header width. Include separators for empty cells.
- XLSX reads the first sheet with headers on row 1. Sparse cells under headers are allowed. Extra populated cells outside the header width are rejected. ExcelJS supplies decoded values, so precision already lost in spreadsheet software cannot be recovered. Export literal values instead of formulas.
- JSON accepts a flat object, an array of flat objects, or a single-key wrapper around that array. Repeated keys, primitive rows, nested cells, unsafe numbers and ambiguous wrappers fail. The profile includes the union of all keys. Null, empty and absent values are missing. An entirely blank column is text. Count includes each record.
- Use JSON strings or Excel text for IDs. CSV preserves leading zeros, plus signs, exponent notation and oversized integer identifiers as text. Plain safe integer quantities are supported through ±9,007,199,254,740,991. Fractional quantities must round-trip at 15 significant digits. JSON numeric tokens are checked before native parsing. Decimal sums must fit the same display limits. Means round to 15 significant digits when fractional. Use consistent units and currencies. These charts do not implement accounting rules.
- Existing provider imports keep legacy coercion and wrapper handling. They also recognize CSV BOMs, retain actual CSV headers and discover late JSON keys.

Use the optional `--type` and `--quality high|low` flags (MCP fields `type` and `quality`) to choose dashboard guidance. The versioned `contract.design` includes the packaged category goal, KPI and chart suggestions, the common system prompt’s visual language and high/low layout guidance. The default is agent-default with high quality. Updates inherit both choices. These are design recommendations. The v1 schema controls what can be rendered. No profile overlays, provider messages or sampled records are added.

Apply validates the spec and interprets the optional JSX layout into a closed tree. The CLI sends aggregate results and filter choices to the packaged Vite build of the actual template shell. It checks the selected dashboard and both static assets over loopback before atomically replacing the registry. It never evaluates artifact code. Arbitrary React code cannot be secured by static validation alone. Use only trusted local installations and trusted project directories. The registry at `$OPENBOARD_CONFIG_DIR/external/registry.json` (default root `~/.openboard`) holds **unencrypted snapshots of rows**, paths, artifact hashes and run history. Use a private config directory per data boundary. Treat the URL as private. The loopback server serves a snapshot of every external tab, with a private capability URL and no dashboard login. Only the bundled script is served. Browser connections and inline scripts are blocked by the content security policy. Filter selections appear in the local URL.

Both entry points use DashboardShell, DashboardTabs, DashboardHeader, the shared theme and CSS, and can use the same MetricCard and ChartCard from `src/ui/SpecWidgets.tsx`. Native authenticated apps retain the login and protected row hooks. External previews show Local preview, group tabs by the same category mapping and display signed Recharts bars. V1 has no generated master overview, narrative insights, arbitrary row tables, custom dependencies or deployment. Metrics, tables and tooltips use ungrouped en-US decimals, safe integers and up to 15 significant digits for fractional values, with scientific notation for extremes. External sums use decimal addition before conversion to numeric chart values. Put verified units in labels and keep currencies separate. Run `npm run build` before exercising the packaged preview.

```sh
openboard agent status --run "$RUN_ID" --json
openboard agent resume "$RUN_ID" --json
openboard agent prepare --dashboard sales --prompt "Show mean spend" --json
openboard agent cancel --run "$PENDING_ID" --json
openboard agent refresh --dashboard sales --json
openboard agent status --dashboard sales --json
```

Use `agent runs --json` for all retained provider and external runs and combined counts. External create and update runs move from awaiting_artifact to succeeded or cancelled. Validation failures stay retryable. Older entries with unknown timestamps show null. Repeat prepare with the same idempotency key and inputs to recover its run. Resume returns the saved contract. Cancelled runs remain inspectable with status, but resume and apply fail with nonzero exit. Use a new key to start again. Apply errors leave the previous dashboard live. Correct the artifact and retry the same ID, or cancel the pending run and prepare again if the source or dashboard changed. Refresh reuses the spec without generation and skips identical content. Restart preview after changes.

Preview runs in the foreground and emits one JSON object with url, dashboardSelector, health and pid after its HTTP check. Read stdout without waiting for exit. Stop with Ctrl+C or SIGTERM. Failures return success false, error and a nonzero exit. Provider-backed previews use the existing Vite app and its login. Select the indicated tab after login. The HTTP check does not verify login or browser paint.

For MCP, launch `openboard agent mcp` over stdio from a dedicated approved data directory with a private config directory outside it. Use a trusted client and limit OS access to authorized files. The tools prepare, apply, preview, stop_preview, status, refresh and cancel share the external implementation. Each preview returns a session-specific previewId. Call `stop_preview` with `{"previewId":"..."}` to close just that listener. Unknown or stopped IDs fail. There is no MCP deletion tool. Use camelCase arguments, e.g. `{"name":"Sales","data":"sales.csv"}`. Paths must resolve inside the working directory. Closing stdin stops the server and its previews. Only use this with local clients authorized to see the dashboard metadata and preview.

Provider runs record a heartbeat every ten seconds. Reading runs or resuming detects a dead owner or a lease older than two minutes as E_INTERRUPTED. A rolled-back, unverifiable or pre-upgrade artifact can return E_VALIDATION on resume. Inspect the board and rerun create or update as appropriate. A replay may use the configured provider.

## Quickstart (60 seconds)

This quickstart is for the provider-backed flow.

```bash
# 1. One-time human setup (LLM provider + GitHub + Vercel + dashboard login):
openboard           # interactive TUI, follow the setup wizard

# 2. Create a dashboard from a data file:
openboard agent create --data "./data/uber_rides.csv" --name "Uber Rides" --json

# 3. Update it later with a prompt (selector comes from step 2 output):
openboard agent update --dashboard "uber-rides" --prompt "Add a monthly trend chart" --json
```

Parse stdout JSON for `success`, `dashboardSelector`, `deployUrl`, and `errorCode` on failure. Progress streams to stderr.

Mode note: in the `local` and `hybrid` app modes the pipeline intentionally ends after the local build — `deployUrl` is absent and the GitHub/Vercel phases are skipped. The `hybrid-local` and `remote` modes produce a live URL.

---

This file is for automation agents, scheduled jobs, and cron-style tools that need to create or update OpenBoardCLI dashboards without opening the interactive TUI.

OpenBoardCLI owns the complete workflow:

```mermaid
flowchart TD
    A[agent command] --> B["parse CSV/JSON"]
    B --> C[analyze fields and rows]
    C --> D[call configured internal LLM]
    D --> E[write generated React files]
    E --> F[record prompt history]
    F --> G[build]
    G --> H[push to GitHub]
    H --> I["deploy to Vercel (or Vercel Git integration after push)"]
```

## Prerequisites

OpenBoardCLI is configured around an **app mode** — set it first, because it decides which other parts are needed (and allowed):

| Mode | LLM | Output | GitHub/Vercel |
|---|---|---|---|
| `local` | Ollama or LM Studio (on-machine) | Local preview only | Not used — refused by setup |
| `hybrid-local` | Ollama or LM Studio (on-machine) | Live Vercel web app | Required |
| `hybrid` | Any cloud provider | Local preview only | Not used — refused by setup |
| `remote` | Any cloud provider | Live Vercel web app | Required |

The mode is two independent axes — where the LLM runs and whether the pipeline deploys. `local`/`hybrid-local` accept only `ollama` and `lmstudio`; `hybrid`/`remote` accept only cloud providers and refuse the local ones. A provider that does not fit is refused with an error naming the mode that does fit.

An agent can set everything up headlessly via `openboard agent setup` (see [Headless Setup](#headless-setup)), including `openai-codex` (access token / API key, or device-auth that the agent relays to the user).

- App mode: `openboard agent setup mode --mode local|hybrid-local|hybrid|remote` (unset behaves as `remote`, or as `hybrid-local` when the configured provider is `ollama`/`lmstudio`, so pre-mode installs on a local LLM keep working).
- LLM provider: OpenAI API, OpenAI Codex login, Anthropic, Google Gemini, Moonshot, xAI, Mistral AI, OpenRouter, Ollama, or LM Studio (`local`/`hybrid-local` modes: Ollama/LM Studio only).
- GitHub token or authenticated GitHub CLI (`hybrid-local`/`remote` modes only).
- Vercel token or Vercel Git integration (`hybrid-local`/`remote` modes only).
- Dashboard login credentials.

Install from npm (the package is `openboard-cli`; the installed command is `openboard`):

```bash
npm install -g openboard-cli
```

Check installation:

```bash
node --version
git --version
openboard --version
```

From source, use `node dist/index.js` instead of `openboard` after building:

```bash
npm install
npm run build
node dist/index.js --help
```

## Headless Setup

Configure OpenBoardCLI without the interactive TUI — give an agent the tokens and it wires everything up. Each credential is validated before it is saved (encrypted at rest). `openboard agent setup status` shows what is configured.

```bash
# All remote (full pipeline) in one call — mode is applied first:
openboard agent setup all \
  --mode remote \
  --provider openai --api-key "sk-..." \
  --github-token "ghp_..." \
  --vercel-token "..." \
  --username admin --password "at-least-8-chars" --json

# Privacy-first local-only setup (Ollama + local preview, no tokens needed):
openboard agent setup all --mode local --provider ollama \
  --username admin --password "at-least-8-chars" --json

# Or use LM Studio's local OpenAI-compatible server:
openboard agent setup all --mode local --provider lmstudio \
  --base-url "http://127.0.0.1:1234/v1" \
  --username admin --password "at-least-8-chars" --json

# Local LLM, but still deployed — nothing is sent to an LLM vendor:
openboard agent setup all --mode hybrid-local --provider ollama \
  --github-token "ghp_..." --vercel-token "..." \
  --username admin --password "at-least-8-chars" --json

# Or one piece at a time:
openboard agent setup mode --mode hybrid
openboard agent setup llm --provider anthropic --api-key "sk-ant-..."
openboard agent setup github --github-token "ghp_..."     # deploying modes only
openboard agent setup vercel --vercel-token "..."          # deploying modes only
openboard agent setup dashboard --username admin --password "at-least-8-chars"
openboard agent setup billers --scripts-dir "/path/to/invoice_fetchers" --biller-email "you@gmail.com" --biller-app-password "..."
openboard agent setup status --json
```

### Invoice fetchers (per-biller scripts)

In the TUI these live under **Integrations → Gmail**.

Per-biller invoice scripts (one `fetch_<biller>.py` each, reading Gmail over IMAP and appending to `data/invoices/<biller>.csv`). They authenticate over IMAP with a Gmail App Password.

OpenBoardCLI ships fetchers for Amazon and Uber inside the package at `scripts/invoice_fetchers/`; any other biller is added by the user, either by hand or through Biller Studio. A human installs them with one keypress in the TUI; there is no headless installer, because writing executable scripts onto a machine should be an explicit human action. Point `--scripts-dir` at your own folder to use your own instead.

There is no interactive step here, so an agent can configure it completely:

```bash
openboard agent setup billers \
  --scripts-dir "/path/to/scripts/invoice_fetchers" \
  --biller-email "you@gmail.com" \
  --biller-app-password "abcdefghijklmnop" \
  --biller-key zomato --biller-key uber_rides --json

# What is discovered and what is enabled (no LLM, no network):
openboard agent billers status --json                # discovered invoice fetchers + which are enabled

# One-shot run of the enabled billers (or just one):
openboard agent billers sync --json
openboard agent billers sync --biller zomato --json
```

Billers are **discovered, never hardcoded**: OpenBoardCLI scans `--scripts-dir` for `fetch_*.py` files and reads each script's own `KEY`/`DISPLAY_NAME` constants. `fetch_pending_invoices.py` and `run_backfill_invoices_new.py` are excluded (they are not per-biller fetchers). `--biller-key` accepts only discovered keys and *replaces* the enabled set; `status` lists the valid keys.

Each biller's CSV is hashed before and after its run. Changed output refreshes that biller's dashboard (mapped to a category preset — `zomato`/`swiggy_*` → food, `uber_rides`/`rapido`/`amazon_pay` → travel, `amazon` → shopping, `urban_company` → utilities, otherwise custom) via the normal update pipeline. Unchanged output ends the run with no LLM call **only if a dashboard already exists**; a biller with data but no dashboard gets one built from the CSV already on disk, so adopting an existing CSV does not require waiting for new mail.

`billers sync` exits 1 if any enabled biller failed. Each entry in `results[]` carries:

| Field | Meaning |
|---|---|
| `key`, `displayName` | which biller |
| `ok` | the fetch itself succeeded |
| `changed` | the CSV gained rows |
| `dashboardUpdated` | a dashboard was created or refreshed on this run |
| `dashboardExists` | whether this biller has a dashboard at all now |
| `error` | plain-language cause (missing Python, missing `beautifulsoup4`/`pdfplumber`, rejected login) |

`ok: true, changed: false` alone cannot tell a healthy no-op from a biller with nothing to look at — read `dashboardExists` for that.

Credentials are passed to each fetcher through its **process environment** (`OPENBOARD_GMAIL_EMAIL`, `OPENBOARD_GMAIL_APP_PASSWORD`), never written to disk. Fetchers installed by OpenBoardCLI ≤ 1.9.0 read a plaintext file instead; they are patched in place on the next run, preserving any edits.

Fetches are serialised by a lock on the billers root. If a TUI scheduler tick or another `billers sync` is already running, this one returns `results: []` and logs that it was skipped rather than racing it — so a cron-driven sync overlapping an open TUI is safe.

**Biller Studio (TUI only).** Creating a new fetcher from a sample email is interactive by design — it shows the user the exact email text before transmitting it to an LLM and asks for confirmation twice. There is no headless equivalent; write the `fetch_<biller>.py` yourself (see `scripts/invoice_fetchers/README.md`) and drop it into `--scripts-dir`, where discovery picks it up.

The **recurring schedule is TUI-only** — it is an in-process loop, so `agent billers sync` is the headless equivalent. Drive it from your own cron/Task Scheduler if you need unattended runs.

Flags:

| Flag | Meaning |
|---|---|
| `--scripts-dir` | Folder of `fetch_<biller>.py` scripts; validated to contain at least one |
| `--biller-email` | Gmail address the fetchers log in as |
| `--biller-app-password` | 16-char Google App Password (or `OPENBOARD_BILLER_APP_PASSWORD`, preferred) |
| `--biller-key` | Enable this biller; repeatable, replaces the current selection |
| `--biller-sync-interval` | TUI fetch interval in minutes (default 360) |
| `--biller-since-days` | How far back each fetcher searches (default 30) |
| `--biller` | `billers sync` only: run just this one biller |

OpenBoardCLI writes `<scripts-dir>/../../secrets/gmail_app_credentials.json` in plain text because the Python fetchers cannot decrypt anything; its own copy of the password stays encrypted in `~/.openboard/config.json`. Owner-only (`0600`) permissions are requested but only apply on POSIX — on Windows the file inherits the folder's ACLs. Only `python`/`python3`/`py` are ever spawned, only on `.py` files directly inside the configured folder, and only with numeric/enum arguments.

Flags:

| Flag | For | Meaning |
|---|---|---|
| `--mode` | mode | `local` (Ollama/LM Studio + local preview), `hybrid-local` (Ollama/LM Studio + GitHub + live Vercel app), `hybrid` (cloud LLM + local preview), `remote` (cloud LLM + GitHub + live Vercel app) |
| `--provider` | llm | `openai`, `openai-codex`, `anthropic`, `gemini`, `moonshot`, `xai`, `mistral`, `openrouter`, `ollama`, or `lmstudio` |
| `--model` | llm | Optional; a sensible default is used per provider |
| `--api-key` | llm | API key (not needed for `ollama` or `lmstudio`; for `openai-codex` it triggers a headless `codex login --with-api-key`) |
| `--codex-access-token` | llm | ChatGPT/Codex access token for a fully-headless `openai-codex` sign-in |
| `--ollama-host` | llm | Ollama host URL |
| `--base-url` | llm | LM Studio OpenAI-compatible URL; defaults to `http://127.0.0.1:1234/v1` |
| `--github-token` | github | GitHub token with repo scope |
| `--vercel-token` | vercel | Vercel API token |
| `--username` / `--password` | dashboard | Deployed-dashboard login (password ≥ 8 chars) |

Secrets can also come from env vars (preferred — flags can appear in process listings/shell history): `OPENBOARD_LLM_API_KEY`, `OPENBOARD_GITHUB_TOKEN`, `OPENBOARD_VERCEL_TOKEN`, `OPENBOARD_CODEX_ACCESS_TOKEN`, `OPENBOARD_DASHBOARD_PASSWORD`.

### OpenAI Codex sign-in (headless)

`setup llm --provider openai-codex` signs codex in if it isn't already, using OpenBoardCLI's isolated codex home — no TUI required. Three modes, in priority order:

```bash
# 1. Fully headless with a ChatGPT/Codex access token (or OPENBOARD_CODEX_ACCESS_TOKEN):
openboard agent setup llm --provider openai-codex --codex-access-token "..." --json

# 2. Fully headless with an OpenAI API key (codex login --with-api-key):
openboard agent setup llm --provider openai-codex --api-key "sk-..." --json

# 3. Device-auth (default when no token/key): codex prints a URL + code on stderr;
#    relay them to the user to authorize, then it completes automatically.
openboard agent setup llm --provider openai-codex --json
```

For device-auth, the URL and code stream to **stderr** (stdout stays clean JSON), so an agent can forward them to the user (e.g. via chat). The command blocks until sign-in completes or times out (~10 min).

Notes:
- No codex key/token is stored by OpenBoardCLI — the codex CLI holds the auth in `~/.openboard/codex-home`.
- On failure, JSON includes a per-part `errorCode` (`E_VALIDATION`, `E_LLM_FAILED`, `E_DEPLOY_AUTH`).

## Create Dashboard

Use this when the agent has a new CSV/JSON data source and wants OpenBoardCLI to add a new tab to the shared dashboard app.

```bash
openboard agent create --data "<csv-or-json-path>" --name "<dashboard title>"
```

Full form:

```bash
openboard agent create \
  --data "./data/uber_rides.csv" \
  --name "Uber Rides" \
  --type custom \
  --prompt "Create an operations dashboard with trip volume, fare trends, distance trends, and pickup location breakdowns."
```

PowerShell:

```powershell
openboard agent create --data ".\data\uber_rides.csv" --name "Uber Rides" --type custom --prompt "Create an operations dashboard with trip volume, fare trends, distance trends, and pickup location breakdowns."
```

`onboard` is an alias for `create`:

```bash
openboard agent onboard --data "./data/uber_rides.csv" --name "Uber Rides"
```

Flags:

| Flag | Required | Meaning |
|---|---:|---|
| `--data` | yes | CSV/JSON file path |
| `--name` | no | Dashboard title; derived from file name if omitted |
| `--type` | no | `health`, `finance`, `grocery`, or `custom`; default `custom` |
| `--quality` | no | `high` (default, full-featured) or `low` (shorter prompt, smaller completion budget — for small-context/local models); applies to this dashboard's initial generation and every later update |
| `--prompt` | no | Intent for the initial dashboard |
| `--json` | no | Final result as JSON on stdout; progress logs on stderr |

Success output includes:

```text
Created dashboard: Uber Rides
Dashboard selector: uber-rides
Deployment: https://...
```

Save the dashboard selector for later updates.

## Update Dashboard With Prompt

Use this when an agent has a user request for an existing dashboard.

```bash
openboard agent update --dashboard "<selector>" --prompt "<user request>"
```

Example:

```bash
openboard agent update --dashboard "uber-rides" --prompt "Add a weekday vs weekend chart and highlight unusually expensive rides."
```

Use a refreshed data file for this update:

```bash
openboard agent update --dashboard "uber-rides" --data "./latest/uber_rides.csv" --prompt "Refresh all metrics and add a city breakdown."
```

Flags:

| Flag | Required | Meaning |
|---|---:|---|
| `--dashboard` | yes | Dashboard id, slug/name, or exact title |
| `--prompt` | yes | User instruction for UI/code changes |
| `--data` | no | Override the dashboard's linked data file for this run |
| `--json` | no | Final result as JSON on stdout; progress logs on stderr |

## Modify All Dashboards With One Prompt

Apply a single instruction to every registered dashboard, then build/push/deploy the shared app once:

```bash
openboard agent update --all --prompt "Add a footer showing the last data refresh time"
```

Each dashboard is regenerated from its own linked data with the same prompt; dashboards with no linked data source are skipped. Equivalent non-agent form: `openboard update --all --prompt "..."`.

## Remove dashboards

Only after explicit deletion approval, use one of these commands.

```bash
openboard agent remove --dashboard external:sales --json
openboard agent remove --all --json
```

The first deletes only that local snapshot, stored spec and associated external runs. The second removes both registries' dashboards and all external runs, including pending ones. Original input and artifact files remain. Deletion rewrites the plaintext registry, without secure disk erasure or clearing previously loaded pages. It invalidates every external preview in this config because every URL can access every external tab. Stop supervised previews before removal.

External-only removal needs no provider. Mixed removal resets the provider app first, including protected data and generated components, and follows the existing mode's build and deploy policy. Workspace and hosting projects remain. This is not a transaction across registries. Failure exits nonzero and may leave partial provider changes. Inspect `agent list --json` and the error before retrying. Provider failure retains external snapshots.

## Refresh From Saved Prompt History

Use this when the data source file has changed and the same dashboard intent should be regenerated without a new user prompt.

```bash
openboard update --dashboard "<selector>"
```

Refresh all registered dashboards:

```bash
openboard update --all
```

This relies on local prompt history stored per dashboard. It works after a dashboard has had at least one successful initial generation or prompt update.

## Query Commands

```bash
openboard agent list --json                          # all dashboards + deploy URLs + data staleness
openboard agent status --dashboard "uber-rides" --json   # one dashboard, incl. dataStale flag
openboard agent runs --json                          # recent pipeline runs + failure summary
openboard agent billers status --json                # discovered invoice fetchers + which are enabled
```

`agent status` reports `dataStale: true` when a linked data file changed after the last generation — use it to decide between `openboard update --dashboard <selector>` (refresh) and doing nothing.

## Dry Run

Validate intent cheaply before paying for generation:

```bash
openboard agent create --data "./data/uber_rides.csv" --name "Uber Rides" --dry-run --json
```

Returns a `plan` (title, selector, type, rowCount, columnCount, dataSummary) without calling the LLM, writing files, or deploying.

## Idempotency

Pass `--idempotency-key <key>` to `agent create`. If a previous run with the same key succeeded, OpenBoardCLI returns that run's result (`"reused": true`) instead of creating a duplicate dashboard. Use this when your orchestrator retries on timeout.

## Resume

Every provider create/update run persists state under `~/.openboard/runs/`. Resume can reuse a verified artifact after generation. A rollback or missing artifact may require a new create or update.

```bash
openboard agent runs --json                # find the failed runId
openboard agent resume <run-id> --json
```

## Rollback

Each successful deploy tags the generated repo (`deploy-N`). Roll back to the previous deploy and redeploy it:

```bash
openboard rollback --dashboard "uber-rides"
openboard agent rollback --dashboard "uber-rides" --json
```

## JSON Mode

Use `--json` for reliable machine parsing. Final result JSON goes to stdout; structured NDJSON progress events stream to stderr, one JSON object per line:

```json
{"event":"phase","phase":"generate","pct":8,"message":"Generating dashboard code"}
{"event":"log","message":"  codex still generating… 30s elapsed","phase":"generate","pct":12}
{"event":"result","success":true,"pct":100}
```

Track `phase` + `pct` for progress UIs; a phase that stops emitting `log` events for several minutes is wedged.

```bash
openboard agent create --data "./data/uber_rides.csv" --name "Uber Rides" --json
openboard agent update --dashboard "uber-rides" --prompt "Add trend charts" --json
```

Success shape:

```json
{
  "success": true,
  "action": "update",
  "dashboard": "Uber Rides",
  "dashboardSelector": "uber-rides",
  "projectDir": "projects/openboard-app-workspace-...",
  "deployUrl": "https://example.vercel.app",
  "deployTag": "deploy-4",
  "verified": true,
  "runId": "run-2026-06-10-ab12cd34",
  "tokenUsage": { "promptTokens": 5200, "completionTokens": 3100, "estimated": false },
  "writtenFiles": ["components/UberRidesDashboard.tsx"]
}
```

`verified` is the post-deploy health check (app shell + auth API respond at the deploy URL). `verified: false` means the deploy completed but the URL is not yet healthy — re-check before reporting success to a user.

Failure shape:

```json
{
  "success": false,
  "action": "update",
  "dashboardSelector": "uber-rides",
  "runId": "run-2026-06-10-ab12cd34",
  "error": "Dashboard not found: uber-rides",
  "errorCode": "E_DASHBOARD_NOT_FOUND",
  "writtenFiles": []
}
```

## Error Codes

Branch on `errorCode`, never on the prose `error` string:

| Code | Meaning | Suggested agent action |
|---|---|---|
| `E_VALIDATION` | Missing/invalid flags | Fix the command |
| `E_DATA_NOT_FOUND` | Data file missing | Check the path |
| `E_DATA_PARSE` | Data file unparseable | Check the file format |
| `E_DASHBOARD_NOT_FOUND` | Unknown selector | `agent list` to discover selectors |
| `E_NO_LLM` | No LLM configured | Ask a human to run setup |
| `E_LLM_QUOTA` | LLM quota/credits/rate limit exhausted | Wait for the limit to reset, top up billing, or switch providers; do not hammer-retry |
| `E_LLM_EMPTY` / `E_LLM_FAILED` | Generation failed | Retry once, then escalate |
| `E_SCAFFOLD_FAILED` / `E_INSTALL_FAILED` | Workspace setup failed | Escalate |
| `E_BUILD_FAILED` | Build failed after self-repair attempts | `agent resume <runId>` retries build only |
| `E_PUSH_FAILED` | Git push failed | Check GitHub auth |
| `E_DEPLOY_AUTH` | Vercel auth missing | Ask a human to re-auth |
| `E_DEPLOY_FAILED` | Deploy failed | `agent resume <runId>` |
| `E_VERIFY_FAILED` | Deployed but URL unhealthy | Re-check the URL later |
| `E_LOCKED` | Another run holds the project lock | Wait and retry |
| `E_RUN_NOT_FOUND` | Bad run id for resume | `agent runs` to list ids |
| `E_UNKNOWN` | Unclassified | Read `error`, escalate |

Build failures trigger an automatic self-repair loop (up to 2 LLM repair passes) before `E_BUILD_FAILED` is returned.

## Exit Codes

| Exit code | Meaning |
|---:|---|
| `0` | Command completed successfully |
| non-zero | Command failed; read stderr/stdout |

Common failures:

```text
Missing required --data <csv|json> for agent create.
Missing required --dashboard <id|name|title> for agent update.
Missing required --prompt "..." for agent update.
Agent update failed: Dashboard not found: <selector>
Agent create failed: File not found: <path>
Agent create failed: No LLM provider configured. Configure LLM settings first.
```

## File Rules

Agents should not edit OpenBoardCLI config, prompt-history, or generated app files directly unless explicitly asked.

OpenBoardCLI stores:

```text
~/.openboard/config.json
~/.openboard/prompt-history/<dashboard-id>.json
~/.openboard/runs/<run-id>.json
projects/openboard-app-workspace-<id>/
projects/openboard-app-workspace-<id>/.openboard.lock   (present only while a run is active)
```

Always quote Windows paths:

```bash
openboard agent create --data "C:\Users\user\data\uber_rides.csv" --name "Uber Rides"
```

Do not prefix paths with `- `. Pass the raw path only.

## Agent Decision Rules

Use `openboard agent create` when:

- The user provides a new data file.
- There is no existing dashboard selector.
- A new tab should be added to the shared OpenBoardCLI UI.

Use `openboard agent update` when:

- The user wants a UI change for an existing dashboard.
- The user provides a prompt, chart change, metric change, or refreshed data plus a new instruction.

Use `openboard update --dashboard` when:

- The data file changed.
- No new prompt is needed.
- The saved prompt history should drive regeneration.

Use `openboard update --all` when:

- Scheduled jobs refreshed multiple data files.
- All registered dashboards should be rebuilt/deployed.

Do not call `openboard` or `openboard start` from automation. Those start the interactive TUI.

## Smoke Tests

```bash
npm run lint
npm run build
node dist/index.js --help
node dist/index.js agent create
node dist/index.js agent update --dashboard test-dashboard
node dist/index.js agent update --dashboard definitely-missing --prompt "test prompt"
```

Expected validation errors:

```text
Missing required --data <csv|json> for agent create.
Missing required --prompt "..." for agent update.
Agent update failed: Dashboard not found: definitely-missing
```

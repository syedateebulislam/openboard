# `[>_]` OpenBoardCLI

**Website:** [openboard-site.vercel.app](https://openboard-site.vercel.app/) · **Agent contract:** [Agent.md](Agent.md) / [llms.txt](https://openboard-site.vercel.app/llms.txt)

[![OpenBoardCLI on StartupScores](https://startupscores.com/badge/openboardcli.svg?style=shield&v=combo&theme=dark)](https://startupscores.com/open-source/openboardcli)

OpenBoardCLI is a terminal UI for generating and deploying one authenticated React analytics app from CSV, Excel (.xlsx), or JSON data. The first dashboard creates the shared app. Every later dashboard is added as another tab in that same UI, and a master **Overview** tab aggregates spending and insights across all of them.

The provider-backed flow generates the user-facing app with a configured LLM. OpenBoardCLI owns setup, parsing, prompt history, build and mode-dependent deployment. A second path, **[Bring Your Own Agent (BYOA)](#bring-your-own-agent-byoa--v1-beta)**, lets your existing agent design a local dashboard without configuring another model.

## Bring Your Own Agent (BYOA) — v1 beta

**Use the AI agent you already have, without configuring another model in OpenBoardCLI.** Codex, Claude Code, OpenClaw, or another capable host can author a dashboard specification directly or delegate that work to its own authorized subagent. OpenBoardCLI parses approved data, validates the artifact, and renders the dashboard using its native shell, theme, grouped tabs, KPI cards and Recharts charts.

> **Release status:** BYOA v1 beta requires OpenBoardCLI **2.5.0 or newer**; version 2.4.10 and earlier do not include this path. Confirm that `openboard --help` lists `agent prepare`.

| Generation path | Who writes the dashboard? | Delivery |
|---|---|---|
| Provider-backed (existing) | OpenBoardCLI's configured LLM writes React components | Local preview or GitHub/Vercel, depending on mode |
| BYOA (external v1) | Your host agent writes DashboardSpec v1 JSON | Local-only preview; no additional provider, API key or model download |

### Model-free agent quickstart

Install version 2.5.0 or newer (`npm install -g openboard-cli@2.5.0`), or from source run `npm ci && npm run build`; use `node /absolute/path/to/openboard/dist/index.js` in place of the installed `openboard` command. From an authorized data directory:

```bash
# POSIX example: choose a private, dedicated config directory
export OPENBOARD_CONFIG_DIR="$HOME/.openboard-sales"
openboard agent prepare --name Sales --data sales.csv --type finance --quality high --json
# Your agent writes dashboard.json against the returned contract.
# Set RUN_ID to the returned runId.
openboard agent apply --run "$RUN_ID" --artifact dashboard.json --json
openboard agent preview --dashboard sales --json
```

Use the [packaged agent skill](skills/openboard/SKILL.md), [DashboardSpec schema](skills/openboard/dashboard-v1.schema.json) and [example](skills/openboard/example.json). Prepare returns the schema, design guidance and field profile, not row samples. Open the private loopback URL, keep preview running and stop with Ctrl+C. To update data use `openboard agent refresh --dashboard sales --json` and restart preview; for design changes prepare with `--dashboard sales` and apply a new artifact.

MCP-capable hosts can launch `openboard agent mcp` over stdio in an approved workspace with a dedicated private config directory. Seven tools: `prepare`, `apply`, `preview`, `stop_preview`, `status`, `refresh`, `cancel`. The CLI also supports run history, resume and explicitly authorized local removal.

**Scope and privacy:** BYOA accepts CSV, XLSX and flat JSON with strict validation (16 MiB, 100,000 rows, 200 columns), numeric KPIs, filters, signed bar/column charts and constrained static layouts. No arbitrary executable TSX, generated Overview, raw-row viewer, narrative insights or deployment. OpenBoardCLI makes no model/hosting calls on this path; the host controls what metadata it shares. Snapshots are unencrypted and the private capability URL shows all external tabs in its config directory. See [Agent.md](Agent.md#bring-your-own-agent), [architecture](arch.md#byoa-external-generation-v1), and [user manual](user-manual.md#bring-your-own-agent).

## Modes — pick your privacy level first

These four modes govern the provider-backed workflow. BYOA is an independent local-only generation path and bypasses provider onboarding.

The very first choice in setup is the **app mode**, so you know from the beginning exactly what you get at the end and what leaves your machine:

A mode is a point on two independent axes — where the LLM runs, and where the dashboard ends up — so there are four:

| # | Mode | You get | What leaves your machine |
|---|------|---------|--------------------------|
| 1 | **Local only** | Local LLM (Ollama or LM Studio) + local preview | Nothing — no cloud LLM, no GitHub, no Vercel |
| 2 | **Hybrid (local LLM)** | Local LLM + GitHub + live Vercel web app | The built dashboard and its data only — no prompts to an LLM vendor |
| 3 | **Hybrid (cloud LLM)** | Cloud LLM (Codex/Claude/GPT/…) + local preview | Prompts + data summaries to your LLM provider only |
| 4 | **All remote** | Cloud LLM + GitHub + live Vercel web app | LLM traffic, code to GitHub, data + app to Vercel |

Pick **Hybrid (local LLM)** when you want a live web app you can open on your phone, but your data must never reach an LLM vendor.

The mode shapes everything downstream: the setup wizard skips GitHub/Vercel in the preview-only modes, the chat hides `/deploy` and `/push`, the agent pipeline ends at the local build, and `openboard agent setup` refuses tokens that the mode never uses. Each mode also fixes the provider list — the two local-LLM modes offer Ollama and LM Studio, the two cloud modes offer the cloud providers. Change it any time in Settings > App mode or with `openboard agent setup mode --mode <local|hybrid-local|hybrid|remote>`.

## Architecture At A Glance

![OpenBoardCLI architecture: the CLI/TUI and its services turn data into a shared React app that ships to GitHub and Vercel](https://raw.githubusercontent.com/syedateebulislam/openboard/main/docs/architecture.svg)

The diagram above shows the provider-backed pipeline; deployment applies only in deploying modes. BYOA uses a separate local execution path:

![BYOA flow: host-authored DashboardSpec validated and rendered locally](docs/byoa-flow.svg)

> [BYOA diagram source](docs/byoa-flow.mmd) · [Architecture details](arch.md#byoa-external-generation-v1).

> Diagram source: [`docs/architecture.mmd`](docs/architecture.mmd) (rendered to SVG so it displays on both GitHub and the npm package page).

## Current Flow

![OpenBoardCLI flow: open the TUI, configure providers, add a dashboard to the UI, iterate in the internal chat, then deploy](https://raw.githubusercontent.com/syedateebulislam/openboard/main/docs/current-flow.svg)

Provider-backed dashboards are opened from the Dashboards menu. External BYOA dashboards use the non-interactive CLI or MCP, not the TUI. Opening an existing dashboard does not regenerate from scratch. It opens the internal chat for follow-up changes.

## Install And Run

```bash
npm install -g openboard-cli
openboard
```

> The npm package is `openboard-cli`; the installed command is `openboard`.

From source:

```bash
npm install
npm run build
node dist/index.js start
```

The command with no arguments also launches the TUI:

```bash
openboard
```

## Onboarding

For the provider-backed mode, on a fresh install (no LLM configured), `openboard` opens onboarding automatically; afterwards it starts at the main menu, whose options are **Onboarding, Integrations, Dashboards, Settings, Exit** in that order. OpenBoardCLI needs these configured once:

- App mode: Local only / Hybrid (local LLM) / Hybrid (cloud LLM) / All remote (asked first — see [Modes](#modes--pick-your-privacy-level-first)).
- LLM provider: OpenAI API, OpenAI Codex via ChatGPT subscription, Anthropic, Google Gemini, Moonshot, xAI, Mistral AI, OpenRouter, local Ollama, or local LM Studio.
- Ollama and LM Studio show your actual installed/loaded models (live discovery against the local server), falling back to a static catalog spanning Qwen, Gemma, Mistral/Devstral, OpenAI GPT-OSS, DeepSeek R1, Llama, and Phi only if the local server can't be reached. LM Studio can also automatically select the first model its local server exposes.
- Model and execution effort (`low` / `medium` / `high` / `max`) — picked from lists in the wizard; effort maps to each provider's reasoning knob (OpenAI `reasoning_effort`, Anthropic extended thinking, Codex `model_reasoning_effort`).
- GitHub token or authenticated GitHub CLI *(the two deploying modes only)*.
- Vercel token or Vercel Git integration *(the two deploying modes only)*.
- Dashboard login credentials.

Settings can be re-entered later from the Settings menu, and the model/effort can be switched any time from the internal chat with `/model`. Data sources — Gmail invoice fetching today — live under **Integrations**, not Settings.

### Headless setup (for agents)

You can configure everything without the TUI — useful when an agent drives OpenBoardCLI. Each credential is validated before it is saved (encrypted at rest):

```bash
openboard agent setup all \
  --provider openai --api-key "sk-..." --effort medium \
  --github-token "ghp_..." --vercel-token "..." \
  --username admin --password "min-8-chars" --json

openboard agent setup status --json
```

OpenAI Codex can be signed in headlessly too — `--codex-access-token`, `--api-key`, or device-auth (codex prints a URL+code on stderr for the agent to relay). Secrets may also come from `OPENBOARD_*` env vars (preferred over flags). See [Agent.md](Agent.md#headless-setup) for the full reference.

## Dashboards

OpenBoardCLI uses one master generated React app.

- Add a dashboard: Dashboards -> Add new dashboard to UI. Data sources: `.csv`, `.xlsx`, or `.json` — the path can be typed or pasted with or without surrounding quotes (e.g. Windows Explorer's "Copy as path").
- Category presets (`--type` for agents): `health`, `finance`, `grocery`, `travel`, `food`, `shopping`, `subscriptions`, `utilities`, `invoices`, `custom` — each ships a tuned default prompt (rides/bookings, food delivery, e-commerce orders, recurring SaaS/OTT bills, telecom/society bills, mixed invoice ledgers, ...).
- UI complexity (`--quality` for agents): **High** (default — full KPI row, Top Insights, trend chart, sortable/searchable records table) or **Low** (lightweight — 1-3 KPI cards and one chart; shorter prompt and smaller completion budget). Low is pre-selected when your configured provider is Ollama or LM Studio, since small/local models often can't finish a full high-quality generation without exhausting their reasoning budget — but either quality can be chosen with any provider.
- Modify a dashboard: Dashboards -> Modify: `<dashboard title>`.
- Remove a dashboard: Dashboards -> Remove: `<dashboard title>`.

Dashboard tabs are **product-owned and deterministic**: OpenBoardCLI regenerates `src/generated/dashboardManifest.tsx` (tab list, imports, and routing) from its registry before every build, preview, and deploy — one model response can never drop or overwrite another dashboard's tab. Removing a dashboard deterministically drops its tab from the manifest, deletes its orphaned components and protected data, and rebuilds; removing the last dashboard restores the blank Welcome shell (no LLM call).

### Master Overview tab

As soon as the app has at least one dashboard, a master **Overview** tab is generated as the first/landing tab. It aggregates every dashboard's data (via the protected `?dashboard=__all__` API): comparable cross-app KPIs, a truthful zero-filled stacked-bar spend trend (never smoothed across missing buckets or summed across currencies), a per-app breakdown, and only the strongest evidence-backed insights. When money is not comparable it falls back to activity instead of drawing a misleading spend chart. It is refreshed automatically whenever dashboards are added, updated, or removed, and clicking the OpenBoardCLI logo in the header always returns to it.

### Default UI contract

Every **High** quality generated tab follows these defaults while adapting to what the data can support:

- A row of equal-sized KPI cards.
- A "Top Insights" block containing the best 2-5 measured findings, or fewer instead of padded speculation. Each finding carries a baseline/context, time window or cohort, and evidence-based confidence; no fixed spending/saving quota.
- A time-trend chart with a Weekly/Monthly/Quarterly toggle when the date span and density make it meaningful; otherwise a more useful ranking, distribution, or relationship.
- A practical "Recent Records" table when row inspection adds value, with proportionate pagination, sorting, and search.

**Low** quality tabs only require a header, 1-3 KPI cards, and exactly one chart — everything else above is optional, traded for a shorter prompt and smaller completion budget so small/local models are more likely to finish valid code instead of exhausting their token budget on reasoning.

Each dashboard tab is wrapped in its own error boundary, so a runtime crash in one tab shows a "failed to load" card instead of blanking the whole app; switching tabs (or regenerating via `/update`) gives it a fresh render attempt.

The generated app header shows the OpenBoardCLI website/GitHub/npm icon links on the left and the clickable OpenBoardCLI brand in the center.

## Invoice Fetchers (per-biller)

Turn invoice emails into per-biller spending dashboards, automatically. OpenBoardCLI **ships two ready-made fetchers** — Amazon and Uber — and drives any `fetch_<biller>.py` you write yourself. Everything else is yours to add: describe one sample email and Biller Studio writes the fetcher for it. Billers can be switched off temporarily, or removed for good with `r`, which deletes the fetcher and leaves the invoices it already collected on disk:

- **Start with one keypress**: Integrations → Gmail → *Install bundled fetchers*. They land in the canonical folder, already configured. A fetcher you have edited is never overwritten by a later install.

- **One canonical home**, pre-filled for you: `~/.openboard/billers/scripts/invoice_fetchers/` for the scripts, with `billers/data/invoices/` and `billers/secrets/` alongside. The scripts find their own data two folders up, so this layout works with them unmodified.
- **Point OpenBoardCLI at the folder once**: Integrations → Gmail. It scans for `fetch_*.py` files, reads each script's own `KEY`/`DISPLAY_NAME` constants, and lists every biller it finds. Nothing is hardcoded, so dropping in a new fetcher and choosing "Rescan folder" picks it up.
- **Credentials, in a sensible order**: you're asked for the folder, then the **Gmail address**, then that account's **App Password** — you always know which account you're authorizing before typing a secret for it.
- **Enable exactly the billers you want**: the list is a live toggle (`[x]`/`[ ]`) you can revisit and change any time. Only enabled billers ever run.
- **Runs on a visible schedule**: one shared interval for all enabled billers, shown and editable in the same screen (default every 360 min). Like the Gmail sync it is in-process — it runs while OpenBoardCLI is open, with no daemon — but the last run time is remembered, so reopening the TUI doesn't re-fetch everything and an overdue run fires on launch.
- **Invoices become dashboards automatically**: after each fetch OpenBoardCLI hashes the biller's CSV. New rows refresh that biller's dashboard — using the matching category preset, e.g. Zomato → Food, Uber → Travel, Amazon → Shopping. If a biller has data but no dashboard yet (common when you bring an existing CSV with you), the first run builds one from the data already on disk rather than waiting for new mail that may never come.
- **Live fetch log**: scheduled runs happen with no screen open, so their output goes to a shared activity log. Open Integrations → Gmail later and the recent history is still there, scrollable with PgUp/PgDn.
- **Headless**: `openboard agent setup billers --scripts-dir ... --biller-email ... --biller-app-password ...` configures it, `openboard agent billers status|sync [--biller <key>]` inspects or runs it once. The recurring schedule itself is TUI-only.

### Biller Studio — create your own fetcher

The eight bundled fetchers will not cover your billers. Billers are regional and personal, and no shipped list ever will. So OpenBoardCLI can write one for you:

**Integrations → Gmail → `✚ Add a biller`**

1. Give it the **sender address** those receipts come from, and a bit of the **subject line** to separate receipts from marketing mail (`-` matches everything from that sender).
2. It finds one real matching email and **shows you the exact text** it wants to send to your LLM provider. Nothing is transmitted until you type `yes`.
3. It proposes the fields it can extract, with the value it found for each, so you can check them against the email in front of you.
4. On confirmation it writes a `fetch_<key>.py`, compiles it, checks how much it actually extracts, and **dry-runs it against your mailbox** before saving. Failures are fed back and retried up to twice.
5. The new biller appears beside the bundled ones, already enabled.

PDF billers work too — if the receipt is in an attachment, the probe reads it with `pdfplumber` and the generated fetcher is built from the PDF-reading skeleton.

Generated code is scanned before it is written. A fetcher reads mail and writes a CSV; anything reaching for the network, a subprocess, `eval`, or the wider environment is refused, because the sample email is text somebody else wrote and could contain instructions aimed at the model.

Commands inside the Studio: `/probe` `/fields` `/script` `/restart` `/cancel` `/help`.

### Security

Your Gmail App Password is stored AES-256-GCM-encrypted in `~/.openboard/config.json` and handed to each fetcher through its **process environment** at run time — it is never written to disk. (Versions up to 1.9.0 wrote it to `secrets/gmail_app_credentials.json`; that file is deleted automatically and fetchers installed before the change are upgraded in place on the next run, keeping any edits you have made to them.)

An App Password grants full mailbox read access — broader than the OAuth integration's read-only scope — so revoke it in your Google account when you want to cut access off.

OpenBoardCLI only ever executes `python`/`python3`/`py` on `.py` files directly inside the folder you configured, never through a shell. Fetches are serialised by a lock, so a scheduled run and a manual "Fetch now" cannot write the same CSV at once.

Fetchers need **Python 3 with `beautifulsoup4`** (plus `pdfplumber` for PDF billers).

## Internal Chat Commands

Internal chat commands start with `/`.

| Command | Action |
|---|---|
| `/deploy` | Build, push to GitHub, and deploy to Vercel |
| `/push` | Commit and push to GitHub only |
| `/preview` | Start or restart local preview |
| `/build` | Run the generated app build |
| `/update` | Regenerate from latest linked data using prompt history, then build/push/deploy |
| `/data` | Show linked data source summary |
| `/billers` | Invoice fetcher status; `/billers sync` runs the enabled ones; `/billers enable\|disable <key>` toggles one |
| `/history` | Show prompt history for the dashboard |
| `/prompt` | Show the active prompt and provenance; use `full`, `history`, `append <text>`, `set <text>`, or `clear` |
| `/logs` | Show latest operation log |
| `/doctor` | Check LLM/GitHub/Vercel/project readiness |
| `/model` | Show or switch the LLM model and effort (`/model <model> [effort]`, `/model effort <level>`) |
| `/stop` | Cancel the current in-flight operation (generation, build, push, or deploy) |
| `/resume` | Resume the latest interrupted/failed run for this dashboard from where it left off |
| `/status` | Show dashboard/project status |
| `/config` | Open settings |
| `/commands` | Show command palette |
| `/help` | Show command help |

When typing `/`, the TUI shows matching command suggestions with color coding. The chat labels are fixed-width: `You`, `LLM`, `Sys` (cyan, informational), and `Err` (red — reserved for real failures). Provider failures are summarized in plain, actionable language (invalid key, unreachable local server, unsupported model settings, quota) instead of raw provider error text, and successful `/build`/`/push` runs end with the suggested next command. The chat header shows the configured LLM, model, effort, and app mode.

`/prompt` reports whether the last successful generation used the currently shipped prompt (`CURRENT`), an older prompt (`STALE`), or predates prompt auditing (`LEGACY`). Dashboard-specific additions persist below the packaged category prompt and apply to both initial generation and future updates.

## Agent Automation

Agents and scheduled jobs should use non-interactive commands. Choose the [BYOA workflow](#bring-your-own-agent-byoa--v1-beta) for host-authored specs, or the provider-backed workflow below for OpenBoardCLI’s configured LLM. Progress streams live in both modes so the run never looks wedged: plain mode prints `[step/8]`-labelled lines on stdout (with periodic "still generating… Ns elapsed" heartbeats during LLM calls), and `--json` mode emits NDJSON events on stderr carrying `phase`, `pct`, `step`, and `totalSteps`.

Create a dashboard from a data source (`.csv`, `.xlsx`, or `.json`):

```bash
openboard agent create --data ./data/uber.xlsx --name "Uber Data"
```

Update an existing dashboard with a user prompt:

```bash
openboard agent update --dashboard uber-data --prompt "Add weekday vs weekend trends"
```

Refresh from the latest linked data using saved prompt history:

```bash
openboard update --dashboard uber-data
```

Machine-readable mode:

```bash
openboard agent update --dashboard uber-data --prompt "Add trends" --json
```

See [Agent.md](./Agent.md) for the full automation contract.

## CLI Commands

```bash
openboard start
openboard update --dashboard <id-or-name-or-title>
openboard update --all
openboard rollback --dashboard <id-or-name-or-title>
openboard agent create --data <file.csv|.xlsx|.json> --name <title> [--type custom] [--quality high|low] [--prompt "..."] [--json]
openboard agent update --dashboard <selector> --prompt "..." [--data <file>] [--json]
openboard agent setup llm --provider <name> [--model <model>] [--effort low|medium|high|max]
openboard agent setup billers --scripts-dir <dir> --biller-email <address> --biller-app-password <pw> [--biller-key <key>]... [--biller-sync-interval 360]
openboard agent billers <sync|status> [--biller <key>] [--json]
openboard agent list | status | runs | resume <run-id> | rollback [--json]
# BYOA (local v1 beta, requires 2.5.0+)
openboard agent prepare --name Sales --data sales.csv --json
openboard agent apply --run <run-id> --artifact dashboard.json --json
openboard agent preview --dashboard sales --json
openboard agent refresh --dashboard sales --json
openboard agent status --run <run-id> --json
openboard agent cancel --run <run-id> --json
openboard agent remove --dashboard external:sales --json
openboard agent mcp
openboard --version
openboard --help
```

## Generated App

Generated dashboards live under:

```text
projects/openboard-app-workspace-<id>/
```

The generated app uses:

- React 19
- Vite 7
- Recharts 3
- Tailwind CSS 4
- AuthProvider/LoginPage from the template
- Vercel environment variables for dashboard credentials

Shell-owned files (`App.tsx`, App.css, header components, api handlers, hooks) are re-synced from the template on every deploy, so template fixes reach existing projects. Tab composition lives in the product-owned `src/generated/dashboardManifest.tsx`; the LLM owns only the per-dashboard components (`components/*.tsx`) — `App.tsx`, the manifest, and `MasterDashboard.tsx` in model responses are ignored.

## Data Privacy & Security

- **BYOA:** OpenBoardCLI does not send source rows or metadata to a model or hosting service. The host agent is responsible for keeping its context private. Its local registry holds unencrypted snapshots; use a private config directory and supervised capability URL. The remaining bullets describe the provider-backed workflow.

- Your parsed dashboard rows live in `api/_data/` inside the generated project. They are uploaded to your Vercel deployment (served only through the authenticated `/api/dashboard-data` endpoint) but are **never committed or pushed to GitHub**: OpenBoardCLI excludes them via `.git/info/exclude` and untracks them in projects created before this protection existed.
- Because the raw data is not in the GitHub repo, deploys must go through OpenBoardCLI (Vercel CLI upload). A Vercel *Git-integration* build from the GitHub repo will not contain your data.
- Data pushed to GitHub before this protection existed remains in old commits; rewrite history or recreate the repo if that matters to you.
- Generated repos are created **private** by default. Anyone you grant repo access to can see everything that is committed.
- **Your data is sent to the LLM provider you choose.** Generating or updating a dashboard puts a summary of your dataset *and a sample of real rows* into the prompt, which is transmitted to whichever provider is configured (Anthropic, OpenAI, Google, Moonshot). The prompts instruct the model never to embed that data in the generated code, but the transmission itself is inherent to how generation works. If your invoices or financial records must not leave your machine, use local mode (Ollama) — no dashboard content is sent anywhere in that mode.
- Your Gmail App Password for the invoice fetchers is stored AES-256-GCM-encrypted alongside the other secrets and is handed to each fetcher through its process environment at run time. It is never written to disk. Versions up to 1.8.0 wrote it in plaintext to `<scripts>/../../secrets/gmail_app_credentials.json`; that file is deleted automatically on the next fetch or password save. **If you are on 1.9.0 and your fetchers stopped working, upgrade** — 1.9.0 removed that file without updating fetchers installed before it, so they failed trying to read it (reported misleadingly as a missing Python). 2.0.0 and later repair installed fetchers in place on the next run, keeping any edits you have made to them. 1.9.0 is deprecated on npm for this reason. If you have stopped using the fetchers, delete it by hand — and treat the App Password as exposed if that file was ever backed up or synced, revoking it at myaccount.google.com/apppasswords.
- Provider keys and tokens are stored AES-256-GCM-encrypted in `~/.openboard/config.json`. The encryption key is derived from `OPENBOARD_ENCRYPTION_SECRET`, or from a generated per-machine secret stored at `~/.openboard/.encryption-secret` (file mode 0600). Note: an attacker with full access to your home directory can read both files — set `OPENBOARD_ENCRYPTION_SECRET` (e.g. from an OS keychain) if you need stronger protection. Legacy plaintext secrets are re-encrypted automatically on first read.
- Dashboard login rate limiting in the deployed app is per serverless instance (best-effort). For a hard global limit, put the deployment behind Vercel's attack challenge / a WAF, or back the limiter with Vercel KV.

## Development

```bash
npm install
npm run lint
npm run test:unit         # fast, deterministic suite (CI gate)
npm run test:integration  # real npm install + vite build lifecycle
npm run build
```

Focused command parser test:

```bash
npm run test:run -- tests\phase4\command-parsing.test.ts
```

## Docs

| File | Purpose |
|---|---|
| [user-manual.md](./user-manual.md) | Human usage guide |
| [Agent.md](./Agent.md) | Non-interactive agent command contract |
| [arch.md](./arch.md) | Architecture and both generation paths |
| [RELEASE.md](RELEASE.md) | Main-only automatic npm release and trusted publishing |
| [skills/openboard/SKILL.md](skills/openboard/SKILL.md) | BYOA agent skill, schema and example |
| [BYOA flow](docs/byoa-flow.mmd) | Host-agent generation and local execution |

## Notes

- `openboard` requires an interactive terminal.
- `openboard agent ...` is for automation and should not open the TUI.
- Prompt history is stored locally per dashboard and powers `/update` and `openboard update`.
- Vercel Git-integration deploys from the pushed GitHub commit will not include your raw dashboard data (see Data Privacy & Security) — deploy through OpenBoardCLI so the Vercel CLI uploads the data files.

## Configuration

Provider keys and GitHub/Vercel tokens are entered interactively and stored encrypted in `~/.openboard/config.json`. Optional environment variables are documented in [.env.example](./.env.example).

## Contributing

Issues and pull requests are welcome. Please run `npm run lint` and `npm run test:run` before opening a PR.

## License

[Apache 2.0](./LICENSE) © Syed Ateebul Islam

Versions 1.8.0 and earlier were released under the MIT License. Versions 1.9.0 and later are licensed under Apache-2.0.

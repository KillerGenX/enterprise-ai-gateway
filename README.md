# Enterprise AI Gateway (`v1.0`)

**Sovereign OpenAI-Compatible AI Proxy, UU PDP Privacy Firewall & Rupiah FinOps Control Center.**

Enterprise AI Gateway is **App #4** of the unified **Enterprise AI Solutions Portfolio Suite**, designed to sit in front of **RFP Architect (`App #1`)**, **AccountPilot (`App #2`)**, **DeckArchitect (`App #3`)**, or any OpenAI SDK / LangChain / `curl` client. It centralizes API keys, enforces **UU PDP (UU No. 27/2022)** PII protection, routes across multiple LLM providers with automatic failover, and tracks every token in **IDR (Rupiah)**.

---

## Core Capabilities

1. **OpenAI-Compatible Reverse Proxy & Virtual Keys**
   - Drop-in `GET /v1/models` and `POST /v1/chat/completions` endpoints supporting `Bearer egw_live_...` virtual keys.
   - Per-key **RPM rate limiting** (sliding window, `429`), **monthly Rupiah budget caps** (`402`), app chargeback tags, and rotation/pause controls.
   - Transparent `X-Gateway-*` response headers (`X-Gateway-Trace-Id`, `X-Gateway-Cache`, `X-Gateway-Upstream`, `X-Gateway-Cost-IDR`, `X-Gateway-PII-Action`).
   - Built-in **1-click anti-loop upstream pool** so Apps #1–#3 can route through `:8004/v1` while the Gateway owns the real provider credentials.

2. **UU PDP Privacy Firewall (UU No. 27/2022)**
   - Overlap-safe, deterministic detection and sanitization for **7 Indonesian & enterprise entity classes**:
     - `NIK` (16-digit Indonesian national ID with province/date heuristic)
     - `NPWP` (15/16-digit tax ID)
     - `BANK_OR_CARD` (Luhn-validated cards & Indonesian bank account patterns)
     - `EMAIL`, `PHONE_ID` (`+62`/`08` mobile numbers), `IPV4`, `API_SECRET` (`sk-...`, `AIza...`, `egw_...`, GCP/JWT keys)
   - Configurable policy modes: **`audit_only`**, **`auto_redact`** (`[REDACTED_NIK_1]`, etc.), and **`hard_block`** (`403`).
   - Weighted **EN/ID Prompt Injection Guard**, blocked-topic matcher, and optional **sovereign residency enforcement** (`require_sovereign_for_pii`).

3. **Multi-Provider Upstream Pool, Smart Router & Auto-Failover**
   - Unified adapter for **Vertex AI** (Service Account JSON + OAuth2 RS256), **Google Gemini**, and **OpenAI-Compatible** endpoints with live model discovery & SSRF protection.
   - **1-Click Import from Suite Vault** pulls existing BYOK keys from the shared `enterprise-ai-suite` Supabase `user_credentials` table (or sibling local SQLite DBs in offline dev).
   - Virtual router aliases: `gateway-auto`, `gateway-fast`, `gateway-deep`, and `gateway-cost` with automatic **failover chains**, **prompt caching** (SQLite + in-memory TTL returning `Rp 0`), and `Rp 0` deterministic demo fallback.

4. **Rupiah FinOps Control Center, Immutable Audit Ledger & Playground**
   - 14-day spend vs. cache-savings chart, cost breakdown by app chargeback tag, active policy compliance metrics, and latency distribution.
   - Immutable SQLite + optional 2-way Supabase audit ledger with drill-down trace waterfall, `UU PDP Diff`, formula-safe **UTF-8 BOM CSV export**, and **A4 Compliance PDF report** (ReportLab).
   - **Interactive 5-Scenario Playground**: test `UU PDP Leak`, `Prompt Injection`, `Auto-Failover`, `Cache Hit Rp 0`, and `Executive Query` in one click.

---

## Request Lifecycle

```mermaid
flowchart LR
    Client["App #1–#3 / OpenAI SDK / curl"] --> Auth["1. Virtual Key Auth & RPM Limit (429)"]
    Auth --> Budget["2. Monthly IDR Budget Check (402)"]
    Budget --> Firewall["3. UU PDP Firewall & Injection Guard (403 / Redact)"]
    Firewall --> Cache{"4. Prompt Cache HIT?"}
    Cache -- "Yes (Rp 0)" --> Ledger["Audit Ledger & X-Gateway-* Headers"]
    Cache -- "No" --> Router["5. Smart Router & Residency Check"]
    Router --> Primary["Primary Upstream"]
    Primary -- "Error / Timeout" --> Failover["Failover Chain Upstream"]
    Primary -- "OK" --> Ledger
    Failover --> Ledger
    Ledger --> Client
```

---

## API Reference

### OpenAI-Compatible Data Plane (`/v1`)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/v1/models` | List virtual router aliases (`gateway-auto`, `gateway-fast`, `gateway-deep`, `gateway-cost`) and active upstream models |
| `POST` | `/v1/chat/completions` | OpenAI-compatible chat proxy guarded by Virtual Key auth, RPM limit, IDR budget, UU PDP firewall, prompt cache, smart routing & auto-failover |

### Control Plane (`/api/v1`)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Service status, version, active proxy URL & storage mode |
| `GET` | `/api/v1/overview` | 14-day FinOps KPIs, spend vs. savings trend & app chargeback breakdown |
| `GET / POST / DELETE` | `/api/v1/upstreams` (`/{upstream_id}`) | Manage upstream LLM provider credentials (encrypted at rest via Fernet) |
| `POST` | `/api/v1/upstreams/scan-models` | Live model discovery from Vertex AI, Gemini, or OpenAI-compatible APIs |
| `POST` | `/api/v1/upstreams/import-suite-vault` | 1-click import of BYOK credentials from shared `enterprise-ai-suite` vault |
| `POST` | `/api/v1/upstreams/{upstream_id}/test` | Connectivity & latency probe against a configured upstream |
| `GET / POST / PUT / DELETE` | `/api/v1/keys` (`/{key_id}`) | Issue, edit, pause/rotate, or revoke `egw_live_...` virtual keys |
| `GET / POST / PUT / DELETE` | `/api/v1/policies` (`/{policy_id}`) | Create and manage UU PDP & injection guardrail policies |
| `GET` | `/api/v1/audit-logs` | Filterable immutable ledger (`app_tag`, `status`, `pii_only`, `blocked_only`, `search`) |
| `GET` | `/api/v1/export/audit.csv` | Formula-injection-safe UTF-8 BOM CSV audit export |
| `GET` | `/api/v1/export/compliance.pdf` | Executive A4 UU PDP & FinOps Compliance PDF report |
| `POST` | `/api/v1/playground/run` | Execute interactive test scenarios returning full trace waterfall & PII diff |

---

## Side-by-Side Local Ports (Portfolio Suite)

Enterprise AI Gateway runs on dedicated ports so it operates simultaneously alongside Apps #1–#3:

| App | Backend Port | Frontend Port | Notes |
| :--- | :---: | :---: | :--- |
| Apps #1–#3 (`RFP Architect`, `AccountPilot`, `DeckArchitect`) | `8000` | `3000` | Includes 1-click `Enterprise AI Gateway (Local :8004)` preset in `API Keys` |
| **App #4 (`Enterprise AI Gateway`)** | **`8004`** | **`3004`** | OpenAI-compatible base URL: `http://127.0.0.1:8004/v1` |

---

## Quick Start

### 1. Database Schema (Optional — Shared Supabase)
To enable cloud persistence and 2-way sync across the shared `enterprise-ai-suite` Supabase project, run [docs/supabase_schema_gateway.sql](docs/supabase_schema_gateway.sql) in the **Supabase SQL Editor**. Without Supabase credentials, the gateway runs seamlessly using local SQLite WAL storage and a pre-seeded `demo-public` sandbox.

### 2. Backend (`:8004`)
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
Copy-Item ..\.env.example ..\.env
.\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8004
```

### 3. Frontend (`:3004`)
```powershell
cd frontend
npm install
Copy-Item .env.example .env.local
npm run dev
```

Open **http://localhost:3004**. Try the **Playground** tab immediately with the built-in `demo-public` sandbox (`Rp 0` — zero API key required).

---

## Connecting Any App (`OpenAI SDK` Example)

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:8004/v1",
    api_key="egw_live_YOUR_VIRTUAL_KEY",
)

resp = client.chat.completions.create(
    model="gateway-auto",
    messages=[{"role": "user", "content": "Ringkas SLA managed SD-WAN 99.95%"}],
)
print(resp.choices[0].message.content)
```

---

## Verification Status

- **Backend (`pytest -v`):** 4/4 test suites covering `/api/v1/health`, `/overview`, `/v1/models`, UU PDP 7-entity detection & injection guard, OpenAI proxy auth/cache/failover/budget `402`, Playground traces, CSV & PDF exports.
- **Frontend (`next build`):** Static export bundle verified with TypeScript strict checks (`output: "export"`).
- **Security & Privacy:** AES-256 Fernet encryption at rest for upstream keys, formula-safe CSV exports, SSRF-guarded upstream probing, zero secrets committed to Git.

---

## Security Disclaimer

Do **not** commit `.env`, `.env.local`, `*.db*`, real API keys, or GCP Service Account JSON files. All pre-seeded `demo-public` records use synthetic values for portfolio demonstration only.

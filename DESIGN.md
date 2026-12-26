# DESIGN.md — Enterprise AI Gateway v1.0 (Warm Boutique Executive 2026)

> Visual contract for **Enterprise AI Gateway** (`enterprise-ai-gateway`), App #4 of the unified Enterprise AI Solutions Portfolio Suite. Every screen reads like a calm, exact, institutional CIO/CISO control plane — never a dark neon hacker dashboard or generic AI template.

## 1. Five-Line Design Direction
- **Product:** Sovereign OpenAI-compatible AI proxy, UU PDP privacy firewall, multi-provider router/failover engine, Rupiah FinOps control center, and immutable compliance audit plane.
- **Character:** Institutional, calm, verifiable, crisp.
- **World:** Stripe Treasury / Linear meets a modern security operations ledger.
- **Moments:** (1) The **Interactive Attack & Trace Playground** visualizing millisecond-by-millisecond gate decisions (`Auth → UU PDP Firewall → Cache → Router/Failover → LLM → Audit`); (2) **Live Budget & Savings FinOps Strip** tracking Rupiah spend vs cache/routing savings in real time.
- **Signature:** Hairline `1px` warm stone dividers, restrained emerald `#059669` status dots, `tabular-nums` currency/token/latency metrics, and portalized custom dropdowns/drawers.

## 2. Color System
| Token | Light Mode (Default) | Dark Mode | Usage |
|---|---|---|---|
| `--bg-app` / `--bg-canvas` | `#FAF9F6` | `#0F0F0E` | Archival ivory / warm obsidian canvas |
| `--bg-sidebar` | `#F5F3EE` | `#141312` | Recessed sticky left rail (`228px`) |
| `--bg-surface` | `#FFFFFF` | `#191816` | Elevated cards, tables, drawers |
| `--bg-subtle` | `#F0EDE6` | `#23211E` | Segmented tracks, input wells, hover rows |
| `--border-hairline` | `rgba(24, 24, 27, 0.08)` | `rgba(250, 249, 246, 0.09)` | Hairline structural borders |
| `--text-primary` | `#18181B` | `#FAF9F6` | Titles, KPI figures, table primary text |
| `--text-secondary` | `#52525B` | `#A8A29E` | Body prose, table secondary |
| `--text-muted` | `#71717A` | `#78716C` | Captions, metadata, timestamps |
| `--accent` | `#059669` | `#10B981` | Active indicators, cache hits, savings, redacted OK |
| `--cta-bg` | `#18181B` | `#FAF9F6` | Primary monochrome executive CTA |

**Strict Surface Rules:**
- Zero purple/blue gradients, zero glows, zero emoji chrome, zero raw native Windows `<select>` arrows (`StyledSelect` portal always!), zero nested bordered card soup.
- Semantic status dots only (`emerald` success/cached, `amber` redacted/failover, `rose` blocked/error).
- Sticky left sidebar (`h-screen`) with `Collapse` toggle cleanly at top-right beside the **`EG`** monogram.
- All drawers render via `createPortal(..., document.body)` with `role="dialog" aria-modal="true"`.

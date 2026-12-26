"""Executive CSV & Warm Boutique ReportLab A4 PDF compliance exporter for Enterprise AI Gateway v1.0."""

from __future__ import annotations

import csv
import io
from datetime import datetime, timezone
from typing import Any
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas as pdf_canvas
from reportlab.platypus import (
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from app.schemas.gateway import (
    AuditLogItem,
    FinOpsOverview,
    GuardrailPolicyModel,
    VirtualKeySummary,
)

# ------------------------------------------------------------------------------
# Warm Boutique Executive Palette
# ------------------------------------------------------------------------------
C_CREAM = colors.HexColor("#FAF9F6")
C_WHITE = colors.HexColor("#FFFFFF")
C_CHARCOAL = colors.HexColor("#18181B")
C_CHARCOAL_SOFT = colors.HexColor("#27272A")
C_INK = colors.HexColor("#27272A")
C_INK_MUTED = colors.HexColor("#71717A")
C_INK_SECONDARY = colors.HexColor("#52525B")
C_BORDER = colors.HexColor("#E4E4E7")
C_BORDER_DARK = colors.HexColor("#D4D4D8")
C_EMERALD = colors.HexColor("#059669")
C_EMERALD_DARK = colors.HexColor("#065F46")
C_EMERALD_SOFT = colors.HexColor("#ECFDF5")
C_AMBER = colors.HexColor("#D97706")
C_AMBER_SOFT = colors.HexColor("#FFFBEB")
C_CRIMSON = colors.HexColor("#DC2626")
C_CRIMSON_SOFT = colors.HexColor("#FEF2F2")
C_SLATE_SOFT = colors.HexColor("#F4F4F5")
C_BLUE_SOFT = colors.HexColor("#EFF6FF")
C_BLUE_DARK = colors.HexColor("#1D4ED8")

CSV_HEADERS = [
    "Timestamp (UTC)",
    "Request ID",
    "Log ID",
    "Application",
    "Virtual Key",
    "Status",
    "HTTP Status",
    "Requested Model",
    "Routed Provider",
    "Routed Model",
    "Prompt Tokens",
    "Completion Tokens",
    "Total Tokens",
    "Cost (IDR)",
    "Cost (USD)",
    "Saved (IDR)",
    "Latency (ms)",
    "Cache Hit",
    "Failover Used",
    "PII Detected",
    "PII Summary",
    "Injection Score",
    "Prompt Preview",
    "Response Preview",
]

_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def _safe_csv_cell(value: Any) -> str:
    """Escape cell strings against spreadsheet formula injection."""
    if value is None:
        return ""
    text = str(value)
    if text and text[0] in _CSV_FORMULA_PREFIXES:
        return "'" + text
    return text


def _esc(value: Any) -> str:
    """XML-escape text for safe insertion into ReportLab Paragraph elements."""
    if value is None:
        return ""
    return escape(str(value)).replace("\n", "<br/>")


def _fmt_idr(amount: float) -> str:
    return f"Rp {round(float(amount or 0)):,}"


def _fmt_usd(amount: float) -> str:
    return f"${float(amount or 0):.4f}"


def _fmt_ts_short(iso_ts: str) -> str:
    if not iso_ts:
        return "-"
    try:
        dt = datetime.fromisoformat(iso_ts.replace("Z", "+00:00"))
        return dt.strftime("%Y-%m-%d %H:%M")
    except ValueError:
        return iso_ts[:16]


def _status_color_hex(status: str) -> str:
    st = (status or "").upper()
    if st == "BLOCKED":
        return "#DC2626"
    if st == "REDACTED":
        return "#D97706"
    if st == "CACHED":
        return "#059669"
    if st == "FAILOVER":
        return "#1D4ED8"
    if st == "ERROR":
        return "#B91C1C"
    return "#065F46"


def _pii_action_label(action: str) -> str:
    mapping = {
        "hard_block": "Hard Block",
        "auto_redact": "Auto-Redact",
        "audit_only": "Audit Only",
    }
    return mapping.get(action, action.replace("_", " ").title())


def _strategy_label(strategy: str) -> str:
    mapping = {
        "auto": "Auto",
        "cost_optimized": "Cost Optimized",
        "latency_first": "Latency First",
        "quality_first": "Quality First",
        "failover_chain": "Failover Chain",
    }
    return mapping.get(strategy, strategy.replace("_", " ").title())


# ==============================================================================
# CSV EXPORTER
# ==============================================================================
def export_audit_csv(logs: list[AuditLogItem]) -> bytes:
    """Export gateway audit logs as a UTF-8 BOM Excel-compatible CSV."""
    buf = io.StringIO()
    writer = csv.writer(buf, quoting=csv.QUOTE_MINIMAL)
    writer.writerow(CSV_HEADERS)

    for log in logs:
        total_tokens = int(log.prompt_tokens or 0) + int(log.completion_tokens or 0)
        writer.writerow(
            [
                _safe_csv_cell(log.created_at),
                _safe_csv_cell(log.request_id),
                _safe_csv_cell(log.log_id),
                _safe_csv_cell(log.app_tag),
                _safe_csv_cell(log.key_label or log.key_id),
                _safe_csv_cell(log.status),
                int(log.http_status or 200),
                _safe_csv_cell(log.requested_model),
                _safe_csv_cell(log.routed_provider),
                _safe_csv_cell(log.routed_model),
                int(log.prompt_tokens or 0),
                int(log.completion_tokens or 0),
                total_tokens,
                round(float(log.cost_idr or 0.0), 2),
                round(float(log.cost_usd or 0.0), 6),
                round(float(log.saved_idr or 0.0), 2),
                int(log.latency_ms or 0),
                "Yes" if log.cache_hit else "No",
                "Yes" if log.failover_used else "No",
                "Yes" if log.pii_detected else "No",
                _safe_csv_cell(log.pii_summary),
                int(log.injection_score or 0),
                _safe_csv_cell(log.prompt_preview),
                _safe_csv_cell(log.response_preview),
            ]
        )

    return buf.getvalue().encode("utf-8-sig")


# ==============================================================================
# REPORTLAB NUMBERED CANVAS (PAGE X OF Y + RUNNING HEADER/FOOTER)
# ==============================================================================
class _NumberedCanvas(pdf_canvas.Canvas):
    def __init__(self, *args: Any, org_label: str = "Enterprise AI Suite", **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._saved_page_states: list[dict[str, Any]] = []
        self._org_label = org_label

    def showPage(self) -> None:
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self) -> None:
        total_pages = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self._draw_chrome(total_pages)
            super().showPage()
        super().save()

    def _draw_chrome(self, total_pages: int) -> None:
        page_w, page_h = A4
        margin_x = 14 * mm
        page_num = self._pageNumber

        self.saveState()

        # Subtle warm cream header strip on continuation pages
        if page_num > 1:
            self.setFillColor(C_CREAM)
            self.rect(0, page_h - 11 * mm, page_w, 11 * mm, stroke=0, fill=1)
            self.setFillColor(C_EMERALD)
            self.rect(0, page_h - 1.2 * mm, page_w, 1.2 * mm, stroke=0, fill=1)
            self.setFont("Helvetica-Bold", 7.5)
            self.setFillColor(C_CHARCOAL)
            self.drawString(margin_x, page_h - 7.5 * mm, f"{self._org_label}  ·  AI Gateway Compliance Report")
            self.setFont("Helvetica", 7)
            self.setFillColor(C_INK_MUTED)
            self.drawRightString(page_w - margin_x, page_h - 7.5 * mm, "UU PDP (No. 27/2022) & ISO 27001 Assurance")
            self.setStrokeColor(C_BORDER)
            self.setLineWidth(0.5)
            self.line(margin_x, page_h - 11 * mm, page_w - margin_x, page_h - 11 * mm)

        # Running footer hairline + metadata + Page X of Y
        footer_y = 9.5 * mm
        self.setStrokeColor(C_BORDER)
        self.setLineWidth(0.5)
        self.line(margin_x, footer_y + 4.2 * mm, page_w - margin_x, footer_y + 4.2 * mm)

        self.setFont("Helvetica", 7)
        self.setFillColor(C_INK_MUTED)
        self.drawString(
            margin_x,
            footer_y,
            "Confidential  ·  Enterprise AI Gateway Governance & FinOps Report  ·  No raw PII stored",
        )
        self.setFont("Helvetica-Bold", 7.2)
        self.setFillColor(C_INK_SECONDARY)
        self.drawRightString(page_w - margin_x, footer_y, f"Page {page_num} of {total_pages}")

        self.restoreState()


# ==============================================================================
# PDF EXPORTER
# ==============================================================================
def _build_styles() -> dict[str, ParagraphStyle]:
    base = getSampleStyleSheet()
    return {
        "eyebrow": ParagraphStyle(
            "eyebrow",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=6.8,
            leading=9,
            textColor=colors.HexColor("#6EE7B7"),
            spaceAfter=2,
        ),
        "hero_title": ParagraphStyle(
            "hero_title",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=17.5,
            leading=21,
            textColor=C_WHITE,
        ),
        "hero_sub": ParagraphStyle(
            "hero_sub",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=8.5,
            leading=11.5,
            textColor=colors.HexColor("#D4D4D8"),
        ),
        "hero_meta_label": ParagraphStyle(
            "hero_meta_label",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=6.8,
            leading=9,
            textColor=colors.HexColor("#A1A1AA"),
            alignment=TA_RIGHT,
        ),
        "hero_meta_val": ParagraphStyle(
            "hero_meta_val",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=8.2,
            leading=10.5,
            textColor=C_WHITE,
            alignment=TA_RIGHT,
        ),
        "badge": ParagraphStyle(
            "badge",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=6.8,
            leading=9,
            textColor=C_EMERALD_DARK,
            alignment=TA_CENTER,
        ),
        "section_kicker": ParagraphStyle(
            "section_kicker",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=6.8,
            leading=8.5,
            textColor=C_EMERALD,
            spaceBefore=8,
            spaceAfter=1,
        ),
        "section_title": ParagraphStyle(
            "section_title",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=11,
            leading=13.5,
            textColor=C_CHARCOAL,
            spaceAfter=4,
        ),
        "kpi_label": ParagraphStyle(
            "kpi_label",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=6.7,
            leading=8.5,
            textColor=C_INK_MUTED,
        ),
        "kpi_value": ParagraphStyle(
            "kpi_value",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=13,
            leading=16,
            textColor=C_CHARCOAL,
        ),
        "kpi_sub": ParagraphStyle(
            "kpi_sub",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=6.7,
            leading=9,
            textColor=C_INK_SECONDARY,
        ),
        "callout": ParagraphStyle(
            "callout",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=7.8,
            leading=11.2,
            textColor=C_INK,
        ),
        "th": ParagraphStyle(
            "th",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=6.8,
            leading=8.6,
            textColor=C_WHITE,
            alignment=TA_LEFT,
        ),
        "th_r": ParagraphStyle(
            "th_r",
            parent=base["Normal"],
            fontName="Helvetica-Bold",
            fontSize=6.8,
            leading=8.6,
            textColor=C_WHITE,
            alignment=TA_RIGHT,
        ),
        "td": ParagraphStyle(
            "td",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=6.9,
            leading=9.1,
            textColor=C_INK,
        ),
        "td_r": ParagraphStyle(
            "td_r",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=6.9,
            leading=9.1,
            textColor=C_INK,
            alignment=TA_RIGHT,
        ),
        "td_muted": ParagraphStyle(
            "td_muted",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=6.2,
            leading=8.0,
            textColor=C_INK_MUTED,
        ),
        "td_log": ParagraphStyle(
            "td_log",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=6.1,
            leading=7.9,
            textColor=C_INK,
        ),
        "td_log_r": ParagraphStyle(
            "td_log_r",
            parent=base["Normal"],
            fontName="Helvetica",
            fontSize=6.1,
            leading=7.9,
            textColor=C_INK,
            alignment=TA_RIGHT,
        ),
    }


def _make_kpi_card(
    styles: dict[str, ParagraphStyle],
    label: str,
    value: str,
    sub: str,
    accent: colors.Color,
    width: float,
) -> Table:
    inner = Table(
        [
            [Paragraph(_esc(label.upper()), styles["kpi_label"])],
            [Paragraph(_esc(value), styles["kpi_value"])],
            [Paragraph(_esc(sub), styles["kpi_sub"])],
        ],
        colWidths=[width - 6 * mm],
    )
    inner.setStyle(
        TableStyle(
            [
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 1),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 1.5),
            ]
        )
    )
    card = Table([[inner]], colWidths=[width])
    card.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), C_CREAM),
                ("LINEABOVE", (0, 0), (-1, 0), 2.5, accent),
                ("BOX", (0, 0), (-1, -1), 0.5, C_BORDER),
                ("LEFTPADDING", (0, 0), (-1, -1), 3 * mm),
                ("RIGHTPADDING", (0, 0), (-1, -1), 3 * mm),
                ("TOPPADDING", (0, 0), (-1, -1), 2.8 * mm),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2.6 * mm),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]
        )
    )
    return card


def export_compliance_pdf(
    overview: FinOpsOverview,
    logs: list[AuditLogItem],
    policies: list[GuardrailPolicyModel],
    keys: list[VirtualKeySummary],
    org_label: str = "Enterprise AI Suite",
) -> bytes:
    """Render a Warm Boutique Executive ReportLab A4 compliance & FinOps PDF."""
    buf = io.BytesIO()
    margin_x = 14 * mm
    content_w = A4[0] - (2 * margin_x)
    styles = _build_styles()
    generated_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=margin_x,
        rightMargin=margin_x,
        topMargin=14 * mm,
        bottomMargin=17 * mm,
        title=f"{org_label} — Enterprise AI Gateway Compliance Report",
        author="Enterprise AI Gateway v1.0",
        subject="UU PDP (No. 27/2022) & ISO/IEC 27001 AI Traffic Governance Report",
    )

    story: list[Any] = []

    # --------------------------------------------------------------------------
    # 1. Executive Header Banner (#18181B Charcoal + #059669 Emerald Accent)
    # --------------------------------------------------------------------------
    readiness_ok = len(policies) > 0 and any(
        p.pii_action in ("auto_redact", "hard_block") for p in policies
    )
    badge_text = "UU PDP & ISO 27001 READY" if readiness_ok else "REVIEW GUARDRAILS"
    badge_bg = C_EMERALD_SOFT if readiness_ok else C_AMBER_SOFT
    badge_border = C_EMERALD if readiness_ok else C_AMBER

    badge_tbl = Table([[Paragraph(badge_text, styles["badge"])]], colWidths=[46 * mm])
    badge_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), badge_bg),
                ("BOX", (0, 0), (-1, -1), 0.75, badge_border),
                ("TOPPADDING", (0, 0), (-1, -1), 3),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("ALIGN", (0, 0), (-1, -1), "CENTER"),
            ]
        )
    )

    right_meta = Table(
        [
            [badge_tbl],
            [Spacer(1, 3)],
            [Paragraph("GENERATED", styles["hero_meta_label"])],
            [Paragraph(_esc(generated_utc), styles["hero_meta_val"])],
            [Spacer(1, 2)],
            [Paragraph("ENVIRONMENT", styles["hero_meta_label"])],
            [
                Paragraph(
                    _esc(f"{overview.active_keys} Keys · {overview.active_upstreams} Upstreams"),
                    styles["hero_meta_val"],
                )
            ],
        ],
        colWidths=[52 * mm],
    )
    right_meta.setStyle(
        TableStyle(
            [
                ("ALIGN", (0, 0), (-1, -1), "RIGHT"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0.8),
            ]
        )
    )

    left_hero = [
        Paragraph("ENTERPRISE AI GATEWAY  ·  GOVERNANCE &amp; FINOPS", styles["eyebrow"]),
        Paragraph(_esc(org_label), styles["hero_title"]),
        Spacer(1, 2),
        Paragraph(
            "UU PDP (UU No. 27/2022) &amp; ISO/IEC 27001 AI Traffic Assurance Report  ·  "
            "Automated PII Guardrails, Routing &amp; Chargeback Summary",
            styles["hero_sub"],
        ),
    ]

    hero_tbl = Table([[left_hero, right_meta]], colWidths=[content_w - 58 * mm, 58 * mm])
    hero_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), C_CHARCOAL),
                ("LINEBELOW", (0, 0), (-1, 0), 3, C_EMERALD),
                ("LINEBEFORE", (0, 0), (0, -1), 3, C_EMERALD),
                ("LEFTPADDING", (0, 0), (0, -1), 6 * mm),
                ("RIGHTPADDING", (0, 0), (0, -1), 4 * mm),
                ("LEFTPADDING", (1, 0), (1, -1), 2 * mm),
                ("RIGHTPADDING", (1, 0), (1, -1), 5 * mm),
                ("TOPPADDING", (0, 0), (-1, -1), 5.5 * mm),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5.5 * mm),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ]
        )
    )
    story.append(hero_tbl)
    story.append(Spacer(1, 5 * mm))

    # --------------------------------------------------------------------------
    # 2. 4-KPI Executive Summary Strip
    # --------------------------------------------------------------------------
    gap = 3 * mm
    card_w = (content_w - 3 * gap) / 4.0
    total_guarded = int(overview.pii_events_guarded or 0) + int(overview.threats_blocked or 0)

    kpi_cards = [
        _make_kpi_card(
            styles,
            "Total Spend (Rp)",
            _fmt_idr(overview.total_spend_idr),
            f"{_fmt_usd(overview.total_spend_usd)} · {overview.total_requests:,} requests",
            C_CHARCOAL,
            card_w,
        ),
        _make_kpi_card(
            styles,
            "Cost Saved (Rp)",
            _fmt_idr(overview.total_saved_idr),
            f"{overview.savings_pct:.1f}% saved · {overview.cache_hit_rate_pct:.1f}% cache hit",
            C_EMERALD,
            card_w,
        ),
        _make_kpi_card(
            styles,
            "PII & Threats Guarded",
            f"{total_guarded:,}",
            f"{overview.pii_events_guarded} PII · {overview.threats_blocked} blocked · {overview.failover_saves} failover",
            C_AMBER if total_guarded > 0 else C_EMERALD,
            card_w,
        ),
        _make_kpi_card(
            styles,
            "P95 Latency",
            f"{int(overview.p95_latency_ms or 0):,} ms",
            f"P50 {int(overview.p50_latency_ms or 0):,} ms · Avg {int(overview.avg_latency_ms or 0):,} ms",
            C_CHARCOAL_SOFT,
            card_w,
        ),
    ]

    kpi_row = Table(
        [[kpi_cards[0], "", kpi_cards[1], "", kpi_cards[2], "", kpi_cards[3]]],
        colWidths=[card_w, gap, card_w, gap, card_w, gap, card_w],
    )
    kpi_row.setStyle(
        TableStyle(
            [
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]
        )
    )
    story.append(kpi_row)
    story.append(Spacer(1, 4 * mm))

    # Executive Assurance Callout
    sync_label = "Cloud Synced" if overview.sync_status == "supabase_synced" else (
        "Demo Sandbox" if overview.sync_status == "demo_sandbox" else "Local SQLite Vault"
    )
    callout_text = (
        f"<b>Executive Assurance Summary:</b> Across <b>{overview.total_requests:,}</b> governed AI calls "
        f"({overview.cache_hits:,} served from semantic/exact cache), the gateway prevented "
        f"<b>{overview.threats_blocked:,}</b> policy violations or prompt-injection attempts and sanitized "
        f"<b>{overview.pii_events_guarded:,}</b> sensitive Indonesian PII payloads before upstream dispatch. "
        f"Failover routing absorbed <b>{overview.failover_saves:,}</b> upstream anomalies. "
        f"Store mode: <b>{_esc(sync_label)}</b>."
    )
    callout = Table([[Paragraph(callout_text, styles["callout"])]], colWidths=[content_w])
    callout.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), C_EMERALD_SOFT),
                ("LINEBEFORE", (0, 0), (0, -1), 3, C_EMERALD),
                ("BOX", (0, 0), (-1, -1), 0.4, colors.HexColor("#A7F3D0")),
                ("LEFTPADDING", (0, 0), (-1, -1), 4 * mm),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4 * mm),
                ("TOPPADDING", (0, 0), (-1, -1), 2.8 * mm),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2.8 * mm),
            ]
        )
    )
    story.append(callout)

    # --------------------------------------------------------------------------
    # 3. Virtual Key Budget & App Chargeback Table
    # --------------------------------------------------------------------------
    story.append(Paragraph("SECTION 01 · CHARGEBACK &amp; QUOTAS", styles["section_kicker"]))
    story.append(Paragraph("Virtual Key Budgets &amp; Application Chargeback", styles["section_title"]))

    key_rows: list[list[Any]] = [
        [
            Paragraph("Virtual Key", styles["th"]),
            Paragraph("App / Division", styles["th"]),
            Paragraph("Guardrail Policy", styles["th"]),
            Paragraph("Routing", styles["th"]),
            Paragraph("Monthly Budget", styles["th_r"]),
            Paragraph("Spend (Rp)", styles["th_r"]),
            Paragraph("Util %", styles["th_r"]),
            Paragraph("Status", styles["th"]),
        ]
    ]
    if keys:
        for k in keys:
            util = float(k.utilization_pct or 0.0)
            util_hex = "#DC2626" if util >= 90 else ("#D97706" if util >= 75 else "#059669")
            status_str = "ACTIVE" if k.enabled else "PAUSED"
            status_hex = "#065F46" if k.enabled else "#71717A"
            key_rows.append(
                [
                    Paragraph(
                        f"<b>{_esc(k.label)}</b><br/><font color='#71717A' size='5.8'>{_esc(k.key_prefix)}</font>",
                        styles["td"],
                    ),
                    Paragraph(_esc(k.app_tag), styles["td"]),
                    Paragraph(_esc(k.policy_name or k.policy_id), styles["td"]),
                    Paragraph(_esc(_strategy_label(k.routing_strategy)), styles["td"]),
                    Paragraph(_esc(_fmt_idr(k.monthly_budget_idr)), styles["td_r"]),
                    Paragraph(f"<b>{_esc(_fmt_idr(k.spend_idr))}</b>", styles["td_r"]),
                    Paragraph(f"<font color='{util_hex}'><b>{util:.1f}%</b></font>", styles["td_r"]),
                    Paragraph(f"<font color='{status_hex}'><b>{status_str}</b></font>", styles["td"]),
                ]
            )
    else:
        key_rows.append([Paragraph("No virtual keys configured.", styles["td_muted"]), "", "", "", "", "", "", ""])

    key_col_w = [38 * mm, 24 * mm, 29 * mm, 20 * mm, 23 * mm, 22 * mm, 13 * mm, 13 * mm]
    key_tbl = Table(key_rows, colWidths=key_col_w, repeatRows=1)
    key_tbl_style = [
        ("BACKGROUND", (0, 0), (-1, 0), C_CHARCOAL),
        ("TEXTCOLOR", (0, 0), (-1, 0), C_WHITE),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [C_WHITE, C_CREAM]),
        ("LINEBELOW", (0, 0), (-1, 0), 1.5, C_EMERALD),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, C_BORDER),
        ("LEFTPADDING", (0, 0), (-1, -1), 2.2 * mm),
        ("RIGHTPADDING", (0, 0), (-1, -1), 2.2 * mm),
        ("TOPPADDING", (0, 0), (-1, -1), 2.1 * mm),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2.1 * mm),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]
    if not keys:
        key_tbl_style.append(("SPAN", (0, 1), (-1, 1)))
    key_tbl.setStyle(TableStyle(key_tbl_style))
    story.append(key_tbl)
    story.append(Spacer(1, 3 * mm))

    # --------------------------------------------------------------------------
    # 4. Active Guardrail Policies Summary Table
    # --------------------------------------------------------------------------
    story.append(Paragraph("SECTION 02 · UU PDP &amp; SECURITY CONTROLS", styles["section_kicker"]))
    story.append(Paragraph("Active Guardrail Policies Summary", styles["section_title"]))

    pol_rows: list[list[Any]] = [
        [
            Paragraph("Policy Name", styles["th"]),
            Paragraph("PII Action", styles["th"]),
            Paragraph("Protected Entities", styles["th"]),
            Paragraph("Injection Guard", styles["th"]),
            Paragraph("Sovereign PII", styles["th"]),
            Paragraph("Cache TTL", styles["th_r"]),
            Paragraph("Blocked Topics", styles["th"]),
        ]
    ]
    if policies:
        for p in policies:
            action_hex = "#DC2626" if p.pii_action == "hard_block" else (
                "#059669" if p.pii_action == "auto_redact" else "#D97706"
            )
            entities_str = ", ".join(p.pii_entities) if p.pii_entities else "None"
            inj_str = f"ON (≥{p.injection_threshold})" if p.injection_guard else "OFF"
            sov_str = "Required" if p.require_sovereign_for_pii else "Any region"
            cache_str = f"{p.cache_ttl_sec:,}s" if p.cache_enabled else "Disabled"
            topics_str = ", ".join(p.blocked_topics) if p.blocked_topics else "—"
            pol_rows.append(
                [
                    Paragraph(
                        f"<b>{_esc(p.name)}</b><br/><font color='#71717A' size='5.7'>{_esc(p.policy_id)}</font>",
                        styles["td"],
                    ),
                    Paragraph(
                        f"<font color='{action_hex}'><b>{_esc(_pii_action_label(p.pii_action))}</b></font>",
                        styles["td"],
                    ),
                    Paragraph(_esc(entities_str), styles["td_muted"]),
                    Paragraph(_esc(inj_str), styles["td"]),
                    Paragraph(_esc(sov_str), styles["td"]),
                    Paragraph(_esc(cache_str), styles["td_r"]),
                    Paragraph(_esc(topics_str), styles["td_muted"]),
                ]
            )
    else:
        pol_rows.append([Paragraph("No guardrail policies found.", styles["td_muted"]), "", "", "", "", "", ""])

    pol_col_w = [34 * mm, 21 * mm, 44 * mm, 21 * mm, 19 * mm, 16 * mm, 27 * mm]
    pol_tbl = Table(pol_rows, colWidths=pol_col_w, repeatRows=1)
    pol_tbl_style = [
        ("BACKGROUND", (0, 0), (-1, 0), C_CHARCOAL),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [C_WHITE, C_CREAM]),
        ("LINEBELOW", (0, 0), (-1, 0), 1.5, C_EMERALD),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, C_BORDER),
        ("LEFTPADDING", (0, 0), (-1, -1), 2.1 * mm),
        ("RIGHTPADDING", (0, 0), (-1, -1), 2.1 * mm),
        ("TOPPADDING", (0, 0), (-1, -1), 2.1 * mm),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2.1 * mm),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]
    if not policies:
        pol_tbl_style.append(("SPAN", (0, 1), (-1, 1)))
    pol_tbl.setStyle(TableStyle(pol_tbl_style))
    story.append(pol_tbl)
    story.append(Spacer(1, 3 * mm))

    # --------------------------------------------------------------------------
    # 5. Recent Audit Log Appendix (Top 40 records, wrapped cells)
    # --------------------------------------------------------------------------
    capped_logs = logs[:40]
    story.append(Paragraph("SECTION 03 · IMMUTABLE TRAFFIC LEDGER", styles["section_kicker"]))
    story.append(
        Paragraph(
            f"Recent Audit Log Appendix (Showing {len(capped_logs)} of {len(logs)} Records)",
            styles["section_title"],
        )
    )

    log_rows: list[list[Any]] = [
        [
            Paragraph("Timestamp", styles["th"]),
            Paragraph("App / Key", styles["th"]),
            Paragraph("Status", styles["th"]),
            Paragraph("Provider / Model", styles["th"]),
            Paragraph("Tokens", styles["th_r"]),
            Paragraph("Cost (Rp)", styles["th_r"]),
            Paragraph("Latency", styles["th_r"]),
            Paragraph("Security / Detail", styles["th"]),
        ]
    ]
    if capped_logs:
        for log in capped_logs:
            st_hex = _status_color_hex(log.status)
            total_tok = int(log.prompt_tokens or 0) + int(log.completion_tokens or 0)
            model_text = (
                f"<b>{_esc(log.routed_provider or '-')}</b><br/>"
                f"<font color='#71717A' size='5.5'>{_esc(log.routed_model or log.requested_model)}</font>"
            )
            detail_parts: list[str] = []
            if log.pii_summary:
                detail_parts.append(f"PII: {log.pii_summary}")
            elif log.pii_detected:
                detail_parts.append("PII detected")
            if log.injection_score and log.injection_score >= 40:
                detail_parts.append(f"Inj score {log.injection_score}")
            if log.cache_hit and log.saved_idr > 0:
                detail_parts.append(f"Saved {_fmt_idr(log.saved_idr)}")
            if log.failover_used:
                detail_parts.append("Failover chain")
            if not detail_parts:
                preview = (log.prompt_preview or "").strip()
                detail_parts.append(preview[:72] + ("…" if len(preview) > 72 else "") if preview else "Clean pass")
            detail_text = " · ".join(detail_parts)

            log_rows.append(
                [
                    Paragraph(
                        f"{_esc(_fmt_ts_short(log.created_at))}<br/>"
                        f"<font color='#71717A' size='5.3'>{_esc(log.request_id[:16])}</font>",
                        styles["td_log"],
                    ),
                    Paragraph(
                        f"<b>{_esc(log.app_tag)}</b><br/>"
                        f"<font color='#71717A' size='5.4'>{_esc(log.key_label or log.key_id)}</font>",
                        styles["td_log"],
                    ),
                    Paragraph(
                        f"<font color='{st_hex}'><b>{_esc(log.status)}</b></font>"
                        f"<br/><font color='#71717A' size='5.3'>HTTP {int(log.http_status or 200)}</font>",
                        styles["td_log"],
                    ),
                    Paragraph(model_text, styles["td_log"]),
                    Paragraph(f"{total_tok:,}", styles["td_log_r"]),
                    Paragraph(_esc(_fmt_idr(log.cost_idr)), styles["td_log_r"]),
                    Paragraph(f"{int(log.latency_ms or 0):,} ms", styles["td_log_r"]),
                    Paragraph(_esc(detail_text), styles["td_log"]),
                ]
            )
    else:
        log_rows.append([Paragraph("No audit logs available for this period.", styles["td_muted"]), "", "", "", "", "", "", ""])

    log_col_w = [23 * mm, 24 * mm, 16 * mm, 27 * mm, 12 * mm, 17 * mm, 14 * mm, 49 * mm]
    log_tbl = Table(log_rows, colWidths=log_col_w, repeatRows=1)
    log_tbl_style = [
        ("BACKGROUND", (0, 0), (-1, 0), C_CHARCOAL),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [C_WHITE, C_CREAM]),
        ("LINEBELOW", (0, 0), (-1, 0), 1.5, C_EMERALD),
        ("LINEBELOW", (0, 1), (-1, -1), 0.35, C_BORDER),
        ("LEFTPADDING", (0, 0), (-1, -1), 1.6 * mm),
        ("RIGHTPADDING", (0, 0), (-1, -1), 1.6 * mm),
        ("TOPPADDING", (0, 0), (-1, -1), 1.6 * mm),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 1.6 * mm),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]
    if not capped_logs:
        log_tbl_style.append(("SPAN", (0, 1), (-1, 1)))
    log_tbl.setStyle(TableStyle(log_tbl_style))
    story.append(log_tbl)

    # Build PDF with running Page X of Y canvas
    def _canvas_factory(*args: Any, **kwargs: Any) -> _NumberedCanvas:
        return _NumberedCanvas(*args, org_label=org_label, **kwargs)

    doc.build(story, canvasmaker=_canvas_factory)
    return buf.getvalue()

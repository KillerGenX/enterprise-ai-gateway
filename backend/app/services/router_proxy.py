"""5-Stage Enterprise AI Gateway Proxy Pipeline.

Stages:
1. Key Enabled, Sliding-Window RPM Rate Limit & Monthly Budget Cap Check
2. UU PDP (UU No. 27/2022) Privacy Firewall & Prompt Injection Defense
3. Per-Tenant SHA-256 Prompt Cache Lookup
4. Smart Multi-Provider Router, Data Residency Filter & Failover Chain
5. Cost Attribution, Cache Persistence & Immutable Audit Logging
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any

from app.core.config import get_settings
from app.schemas.gateway import (
    ALL_PII_ENTITIES,
    AuditLogItem,
    AuditStatus,
    GatewayTraceStep,
    GuardrailPolicyModel,
    VirtualKeySummary,
)
from app.services.guardrails import inspect_and_sanitize
from app.services.upstream_client import (
    UpstreamCallError,
    call_upstream_chat,
    estimate_cost_usd,
    lookup_model_pricing,
)

if TYPE_CHECKING:
    from app.services.gateway_store import GatewayStore

logger = logging.getLogger("ai_gateway.router")

# ==============================================================================
# IN-MEMORY THREAD-SAFE RPM LIMITER & PROMPT CACHE
# ==============================================================================
_RPM_LOCK = threading.Lock()
_RPM_BUCKETS: dict[str, deque[float]] = {}
_RPM_WINDOW_SEC = 60.0

_CACHE_LOCK = threading.Lock()
_PROMPT_CACHE: dict[str, dict[str, Any]] = {}
_CACHE_MAX_ENTRIES = 1024

_COMPLEXITY_KEYWORDS: tuple[str, ...] = (
    "analisis",
    "analisa",
    "strategi",
    "arsitektur",
    "proposal",
    "audit",
    "sql",
    "compare",
    "comparison",
    "design",
    "rfc",
    "rfp",
    "architecture",
    "strategy",
    "compliance",
    "roadmap",
    "evaluasi",
    "optimasi",
    "rekonsiliasi",
    "benchmark",
    "kontrak",
    "contract",
)

_ID_LANG_HINT_RE = re.compile(
    r"\b(tolong|buatkan|jelaskan|ringkas|analisis|apa|bagaimana|mengapa|dengan|untuk|yang|dan|tidak|kami|saya|perusahaan|kebijakan)\b",
    re.IGNORECASE,
)

# Deep-tier baseline model used to compute smart-routing FinOps savings.
_DEEP_BASELINE_MODEL = "gemini-2.5-pro"

_SYNTHETIC_FALLBACK_UPSTREAM: dict[str, Any] = {
    "upstream_id": "demo-vertex-flash",
    "label": "Demo Sandbox · Vertex Gemini 2.5 Flash",
    "provider": "vertex",
    "model": "gemini-2.5-flash",
    "tier": "fast",
    "residency": "asia_southeast",
    "priority": 1,
    "enabled": True,
    "has_secret": False,
    "is_demo": True,
    "input_usd_per_1m": 0.30,
    "output_usd_per_1m": 2.50,
}

_SYNTHETIC_BACKUP_UPSTREAM: dict[str, Any] = {
    "upstream_id": "demo-openai-backup",
    "label": "Demo Sandbox · OpenAI GPT-4o-mini (Backup)",
    "provider": "openai",
    "model": "gpt-4o-mini",
    "tier": "economy",
    "residency": "global",
    "priority": 2,
    "enabled": True,
    "has_secret": False,
    "is_demo": True,
    "input_usd_per_1m": 0.15,
    "output_usd_per_1m": 0.60,
}


# ==============================================================================
# EXCEPTION CLASS
# ==============================================================================
class GatewayHttpError(Exception):
    """HTTP-mapped error raised when the gateway blocks or fails a request."""

    def __init__(
        self,
        http_status: int,
        error_code: str,
        detail: str,
        audit_log: AuditLogItem | None = None,
        trace_steps: list[GatewayTraceStep] | None = None,
    ) -> None:
        self.http_status = int(http_status)
        self.error_code = str(error_code)
        self.detail = str(detail)
        self.audit_log = audit_log
        self.trace_steps = list(trace_steps or [])
        super().__init__(f"[{self.http_status} {self.error_code}] {self.detail}")


# ==============================================================================
# RUNTIME HELPERS (RPM, CACHE, IDS, STORE ADAPTERS)
# ==============================================================================
def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _new_request_id() -> str:
    return f"chatcmpl-{uuid.uuid4().hex[:24]}"


def _new_log_id() -> str:
    return f"log-{uuid.uuid4().hex[:16]}"


def _default_policy(policy_id: str = "pol-enterprise-std") -> GuardrailPolicyModel:
    return GuardrailPolicyModel(
        policy_id=policy_id or "pol-enterprise-std",
        name="Enterprise Standard (UU PDP)",
        description="Default PII auto-redaction and prompt injection firewall.",
        pii_action="auto_redact",
        pii_entities=list(ALL_PII_ENTITIES),
        injection_guard=True,
        injection_threshold=50,
        blocked_topics=[],
        require_sovereign_for_pii=False,
        cache_enabled=True,
        cache_ttl_sec=3600,
        updated_at=_utc_now_iso(),
    )


def _check_and_record_rpm(user_id: str, key_id: str, rpm_limit: int) -> tuple[bool, int, int]:
    """Sliding 60s window RPM limiter. Returns `(allowed, current_count, limit)`."""
    limit = max(1, int(rpm_limit or 60))
    bucket_key = f"{user_id}:{key_id}"
    now = time.monotonic()
    cutoff = now - _RPM_WINDOW_SEC
    with _RPM_LOCK:
        dq = _RPM_BUCKETS.get(bucket_key)
        if dq is None:
            dq = deque()
            _RPM_BUCKETS[bucket_key] = dq
        while dq and dq[0] <= cutoff:
            dq.popleft()
        if len(dq) >= limit:
            return False, len(dq), limit
        dq.append(now)
        return True, len(dq), limit


def _build_cache_key(user_id: str, model: str, sanitized_messages: list[dict[str, Any]]) -> str:
    payload = json.dumps(
        {"model": (model or "").strip().lower(), "messages": sanitized_messages},
        sort_keys=True,
        ensure_ascii=False,
        default=str,
    )
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    return f"{user_id}:{digest}"


def _cache_get(store: Any, cache_key: str) -> dict[str, Any] | None:
    user_id = cache_key.split(":", 1)[0] if ":" in cache_key else ""
    getter_scoped = getattr(store, "get_cached_response", None)
    if callable(getter_scoped) and user_id:
        try:
            entry = getter_scoped(user_id, cache_key)
            if isinstance(entry, dict):
                return entry
        except Exception:
            pass
    getter = getattr(store, "get_cache", None)
    if callable(getter):
        try:
            entry = getter(cache_key)
            if isinstance(entry, dict):
                return entry
        except Exception:
            pass
    now = time.time()
    with _CACHE_LOCK:
        entry = _PROMPT_CACHE.get(cache_key)
        if not entry:
            return None
        if float(entry.get("expires_at") or 0) <= now:
            _PROMPT_CACHE.pop(cache_key, None)
            return None
        return dict(entry)


def _cache_set(store: Any, cache_key: str, entry: dict[str, Any], ttl_sec: int) -> None:
    ttl = max(0, int(ttl_sec or 0))
    if ttl <= 0:
        return
    user_id = cache_key.split(":", 1)[0] if ":" in cache_key else ""
    setter_scoped = getattr(store, "set_cached_response", None)
    if callable(setter_scoped) and user_id:
        try:
            setter_scoped(user_id, cache_key, entry, ttl)
        except Exception:
            pass
    setter = getattr(store, "set_cache", None)
    if callable(setter):
        try:
            setter(cache_key, entry, ttl)
        except Exception:
            pass
    now = time.time()
    stored = {**entry, "expires_at": now + ttl}
    with _CACHE_LOCK:
        if len(_PROMPT_CACHE) >= _CACHE_MAX_ENTRIES:
            expired = [k for k, v in _PROMPT_CACHE.items() if float(v.get("expires_at") or 0) <= now]
            for k in expired:
                _PROMPT_CACHE.pop(k, None)
            if len(_PROMPT_CACHE) >= _CACHE_MAX_ENTRIES:
                oldest_key = min(_PROMPT_CACHE.keys(), key=lambda k: float(_PROMPT_CACHE[k].get("expires_at") or 0))
                _PROMPT_CACHE.pop(oldest_key, None)
        _PROMPT_CACHE[cache_key] = stored


def clear_gateway_runtime_state() -> None:
    """Clear in-memory RPM buckets and prompt cache (useful for clean test runs)."""
    with _RPM_LOCK:
        _RPM_BUCKETS.clear()
    with _CACHE_LOCK:
        _PROMPT_CACHE.clear()


def _store_get_policy(store: Any, user_id: str, policy_id: str, access_token: str) -> GuardrailPolicyModel:
    getter = getattr(store, "get_policy", None)
    if callable(getter):
        try:
            pol = getter(user_id, policy_id, access_token=access_token)
            if isinstance(pol, GuardrailPolicyModel):
                return pol
            if isinstance(pol, dict):
                return GuardrailPolicyModel(**pol)
        except TypeError:
            try:
                pol = getter(user_id, policy_id)
                if isinstance(pol, GuardrailPolicyModel):
                    return pol
                if isinstance(pol, dict):
                    return GuardrailPolicyModel(**pol)
            except Exception:
                pass
        except Exception:
            pass
    lister = getattr(store, "list_policies", None)
    if callable(lister):
        try:
            items = lister(user_id, access_token=access_token)
        except TypeError:
            try:
                items = lister(user_id)
            except Exception:
                items = []
        except Exception:
            items = []
        for item in items or []:
            pid = item.policy_id if isinstance(item, GuardrailPolicyModel) else str(item.get("policy_id") or "")
            if pid == policy_id:
                return item if isinstance(item, GuardrailPolicyModel) else GuardrailPolicyModel(**item)
        if items:
            first = items[0]
            return first if isinstance(first, GuardrailPolicyModel) else GuardrailPolicyModel(**first)
    return _default_policy(policy_id)


def _store_list_raw_upstreams(store: Any, user_id: str, access_token: str) -> list[dict[str, Any]]:
    candidates_fn = (
        "list_upstreams_raw",
        "list_upstreams_with_secrets",
        "get_enabled_upstreams_raw",
        "list_upstreams_internal",
    )
    for name in candidates_fn:
        fn = getattr(store, name, None)
        if callable(fn):
            try:
                rows = fn(user_id, access_token=access_token)
            except TypeError:
                try:
                    rows = fn(user_id)
                except Exception:
                    continue
            except Exception:
                continue
            if isinstance(rows, list):
                return [r.model_dump() if hasattr(r, "model_dump") else dict(r) for r in rows]

    fn_std = getattr(store, "list_upstreams", None)
    if callable(fn_std):
        for kwargs in (
            {"include_secrets": True, "access_token": access_token},
            {"include_secrets": True},
            {"access_token": access_token},
            {},
        ):
            try:
                rows = fn_std(user_id, **kwargs)
                if isinstance(rows, list):
                    return [r.model_dump() if hasattr(r, "model_dump") else dict(r) for r in rows]
            except TypeError:
                continue
            except Exception:
                break
    return []


def _store_write_audit(store: Any, user_id: str, log_item: AuditLogItem, access_token: str) -> None:
    for name in ("record_audit_log", "append_audit_log", "add_audit_log", "write_audit_log", "insert_audit_log"):
        fn = getattr(store, name, None)
        if callable(fn):
            try:
                fn(user_id, log_item, access_token=access_token)
                return
            except TypeError:
                try:
                    fn(user_id, log_item)
                    return
                except Exception:
                    logger.exception("audit_log_write_failed method=%s", name)
                    return
            except Exception:
                logger.exception("audit_log_write_failed method=%s", name)
                return


def _store_increment_spend(store: Any, user_id: str, key_id: str, cost_idr: float, access_token: str) -> None:
    if cost_idr <= 0:
        return
    fn = getattr(store, "increment_key_spend", None)
    if not callable(fn):
        return
    try:
        fn(user_id, key_id, cost_idr, access_token=access_token)
    except TypeError:
        try:
            fn(user_id, key_id, cost_idr)
        except Exception:
            logger.exception("increment_key_spend_failed key_id=%s", key_id)
    except Exception:
        logger.exception("increment_key_spend_failed key_id=%s", key_id)


# ==============================================================================
# ROUTING & SYNTHETIC SANDBOX HELPERS
# ==============================================================================
def _classify_prompt_tier(prompt_text: str) -> tuple[str, str]:
    """Inspect prompt length & complexity keywords to choose `fast` vs `deep` tier."""
    clean = (prompt_text or "").strip()
    low = clean.lower()
    char_len = len(clean)
    word_count = len(clean.split())
    matched_kw = [kw for kw in _COMPLEXITY_KEYWORDS if re.search(rf"\b{re.escape(kw)}\b", low)]

    if matched_kw or char_len >= 600 or word_count >= 95:
        reason = (
            f"complex keywords ({', '.join(matched_kw[:3])})"
            if matched_kw
            else f"long prompt ({word_count} words / {char_len} chars)"
        )
        return "deep", reason
    return "fast", f"short/simple prompt ({word_count} words, no heavy keywords)"


def _blended_rate(upstream: dict[str, Any]) -> float:
    in_r = float(upstream.get("input_usd_per_1m") or 0.0)
    out_r = float(upstream.get("output_usd_per_1m") or 0.0)
    if in_r <= 0 and out_r <= 0:
        in_r, out_r = lookup_model_pricing(str(upstream.get("model") or ""))
    return in_r + out_r


def _has_live_secret(upstream: dict[str, Any]) -> bool:
    if upstream.get("is_demo"):
        return False
    if upstream.get("has_secret") is False:
        return False
    nested = upstream.get("secrets") if isinstance(upstream.get("secrets"), dict) else {}
    for field in ("api_key", "vertex_service_account_json", "service_account_json"):
        if str(upstream.get(field) or "").strip() or str(nested.get(field) or "").strip():
            return True
    return bool(upstream.get("has_secret") is True and (upstream.get("api_key") or upstream.get("vertex_service_account_json")))


def _select_candidate_upstreams(
    raw_upstreams: list[dict[str, Any]],
    requested_model: str,
    prompt_text: str,
    routing_strategy: str,
    require_sovereign: bool,
    pii_detected: bool,
) -> tuple[list[dict[str, Any]], str, str, bool]:
    """Order enabled upstreams for routing & failover.

    Returns `(ordered_candidates, desired_tier, routing_reason, sovereign_fallback_warn)`.
    """
    enabled = [u for u in raw_upstreams if u.get("enabled", True)]
    if not enabled:
        enabled = [dict(_SYNTHETIC_FALLBACK_UPSTREAM), dict(_SYNTHETIC_BACKUP_UPSTREAM)]

    req = (requested_model or "gateway-auto").strip().lower()
    if req == "gateway-auto":
        desired_tier, tier_reason = _classify_prompt_tier(prompt_text)
        tier_pref = {"fast": 0, "economy": 1, "deep": 2} if desired_tier == "fast" else {"deep": 0, "fast": 1, "economy": 2}
        routing_reason = f"gateway-auto → {desired_tier} tier ({tier_reason})"
    elif req == "gateway-fast":
        desired_tier = "fast"
        tier_pref = {"fast": 0, "economy": 1, "deep": 2}
        routing_reason = "gateway-fast alias → prioritizing low-latency tier"
    elif req == "gateway-deep":
        desired_tier = "deep"
        tier_pref = {"deep": 0, "fast": 1, "economy": 2}
        routing_reason = "gateway-deep alias → prioritizing reasoning tier"
    elif req == "gateway-cost":
        desired_tier = "economy"
        tier_pref = {"economy": 0, "fast": 1, "deep": 2}
        routing_reason = "gateway-cost alias → prioritizing lowest unit-cost tier"
    else:
        exact_matches = [u for u in enabled if str(u.get("model") or "").strip().lower() == req]
        desired_tier = str(exact_matches[0].get("tier") or "deep") if exact_matches else "deep"
        tier_pref = {"deep": 0, "fast": 1, "economy": 2}
        routing_reason = f"explicit model request ({requested_model})"

    sovereign_fallback_warn = False
    if require_sovereign and pii_detected:
        sovereign_rank_map = {"sovereign_private": 0, "asia_southeast": 1, "global": 2}
        has_regional = any(str(u.get("residency") or "global") in ("sovereign_private", "asia_southeast") for u in enabled)
        if not has_regional:
            sovereign_fallback_warn = True
    else:
        sovereign_rank_map = {"sovereign_private": 0, "asia_southeast": 0, "global": 0}

    strategy = (routing_strategy or "auto").strip().lower()

    def _sort_key(u: dict[str, Any]) -> tuple[Any, ...]:
        model_l = str(u.get("model") or "").strip().lower()
        exact_miss = 0 if (req not in ("gateway-auto", "gateway-fast", "gateway-deep", "gateway-cost") and model_l == req) else 1
        res_rank = sovereign_rank_map.get(str(u.get("residency") or "global"), 2)
        t_rank = tier_pref.get(str(u.get("tier") or "deep"), 2)
        prio = int(u.get("priority") or 50)
        rate = _blended_rate(u)

        if exact_miss == 0:
            return (0, res_rank, prio, rate)
        if strategy == "cost_optimized":
            return (1, res_rank, rate, t_rank, prio)
        if strategy == "latency_first":
            lat_map = {"fast": 0, "economy": 1, "deep": 2}
            return (1, res_rank, lat_map.get(str(u.get("tier") or "deep"), 2), prio, rate)
        if strategy == "quality_first":
            qual_map = {"deep": 0, "fast": 1, "economy": 2}
            return (1, res_rank, qual_map.get(str(u.get("tier") or "deep"), 2), prio, rate)
        # auto / failover_chain
        return (1, res_rank, t_rank, prio, rate)

    ordered = sorted(enabled, key=_sort_key)
    return ordered, desired_tier, routing_reason, sovereign_fallback_warn


def _build_synthetic_response(
    sanitized_prompt: str,
    routed_provider: str,
    routed_model: str,
    pii_counts: dict[str, int],
    failover_used: bool,
    response_format: dict[str, Any] | None = None,
) -> tuple[str, int, int, int]:
    """Generate a sharp, realistic, context-aware synthetic Enterprise response at Rp 0."""
    is_id = bool(_ID_LANG_HINT_RE.search(sanitized_prompt or ""))
    compact_prompt = " ".join((sanitized_prompt or "").split())
    snippet = compact_prompt[:140] + ("…" if len(compact_prompt) > 140 else "")
    redacted_total = sum(pii_counts.values())
    pii_list = ", ".join(f"{k} ({v})" for k, v in pii_counts.items())

    if isinstance(response_format, dict) and response_format.get("type") == "json_object":
        json_obj = {
            "summary": f"Enterprise Gateway sandbox response via {routed_provider}/{routed_model}",
            "language": "id" if is_id else "en",
            "pii_redacted_count": redacted_total,
            "failover_used": failover_used,
            "recommendation": (
                "Koneksikan kredensial BYOK live (Vertex AI / Gemini / OpenAI) di menu Upstreams untuk output produksi."
                if is_id
                else "Attach live BYOK credentials (Vertex AI / Gemini / OpenAI) under Upstreams for production generation."
            ),
        }
        text = json.dumps(json_obj, ensure_ascii=False, indent=2)
    elif is_id:
        lines = [
            f"Berikut ringkasan eksekutif dari permintaan Anda melalui **{routed_provider.upper()} · {routed_model}** (mode Demo Sandbox):",
            "",
            f"- **Topik Utama:** {snippet}",
        ]
        if redacted_total > 0:
            lines.append(
                f"- **Perlindungan UU PDP:** {redacted_total} entitas sensitif ({pii_list}) telah disamarkan sebelum permintaan diproses oleh model, sehingga data asli tidak pernah meninggalkan batas organisasi."
            )
        if failover_used:
            lines.append(
                "- **Ketahanan Failover:** Upstream utama mengalami gangguan sementara (HTTP 429), sehingga gateway secara otomatis mengalihkan trafik ke provider cadangan tanpa error di sisi aplikasi."
            )
        lines.extend(
            [
                "- **Rekomendasi Tindak Lanjut:** Validasi metrik biaya per divisi pada dasbor FinOps, terapkan caching untuk prompt berulang, dan tambahkan kredensial live (BYOK) di tab **Upstreams** bila siap menuju produksi.",
            ]
        )
        text = "\n".join(lines)
    else:
        lines = [
            f"Executive response routed via **{routed_provider.upper()} · {routed_model}** (Demo Sandbox mode):",
            "",
            f"- **Request Scope:** {snippet}",
        ]
        if redacted_total > 0:
            lines.append(
                f"- **UU PDP Privacy Shield:** {redacted_total} sensitive entity occurrence(s) ({pii_list}) were masked prior to model dispatch; zero raw PII reached the upstream provider."
            )
        if failover_used:
            lines.append(
                "- **High-Availability Failover:** Primary upstream returned HTTP 429; traffic was transparently rerouted to the backup provider with zero application downtime."
            )
        lines.extend(
            [
                "- **Next Step:** Review FinOps attribution and cache hit rates in the dashboard, then bind live Vertex AI, Gemini, or OpenAI-compatible credentials under **Upstreams** to switch from Rp 0 sandbox mode to live execution.",
            ]
        )
        text = "\n".join(lines)

    prompt_tokens = max(24, len(sanitized_prompt or "") // 4 + 18)
    completion_tokens = max(36, len(text) // 4)
    latency_ms = 210 if "flash" in routed_model.lower() or "mini" in routed_model.lower() else 420
    if failover_used:
        latency_ms += 140
    return text, prompt_tokens, completion_tokens, latency_ms


def _build_openai_payload(
    request_id: str,
    routed_model: str,
    response_text: str,
    prompt_tokens: int,
    completion_tokens: int,
    x_gateway: dict[str, Any],
) -> dict[str, Any]:
    return {
        "id": request_id,
        "object": "chat.completion",
        "created": int(time.time()),
        "model": routed_model,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": response_text},
                "finish_reason": "stop",
            }
        ],
        "usage": {
            "prompt_tokens": int(prompt_tokens),
            "completion_tokens": int(completion_tokens),
            "total_tokens": int(prompt_tokens) + int(completion_tokens),
        },
        "x_gateway": x_gateway,
    }


def _extract_last_user_text(messages: list[dict[str, Any]]) -> str:
    for msg in reversed(messages):
        if not isinstance(msg, dict):
            continue
        if str(msg.get("role") or "user").lower() == "user":
            content = msg.get("content", "")
            if isinstance(content, str):
                return content
            if isinstance(content, list):
                return "\n".join(
                    str(p.get("text") or "")
                    for p in content
                    if isinstance(p, dict) and p.get("type") == "text"
                )
    return ""


# ==============================================================================
# PUBLIC 5-STAGE PROXY PIPELINE
# ==============================================================================
def execute_gateway_chat(
    store: GatewayStore,
    user_id: str,
    key_summary: VirtualKeySummary,
    model: str,
    messages: list[dict[str, Any]],
    temperature: float = 0.25,
    max_tokens: int = 2048,
    response_format: dict[str, Any] | None = None,
    access_token: str = "",
    simulate_failover: bool = False,
    bypass_cache: bool = False,
) -> tuple[dict[str, Any], list[GatewayTraceStep], AuditLogItem, dict[str, Any]]:
    """Run the full 5-stage Enterprise AI Gateway proxy pipeline.

    Returns `(openai_payload, trace_steps, audit_log, extra_info)`.
    Raises `GatewayHttpError` on policy blocks, disabled key, RPM limit, budget cap, or total upstream failure.
    """
    t_total = time.perf_counter()
    settings = get_settings()
    idr_rate = float(settings.default_idr_per_usd or 16200.0)
    request_id = _new_request_id()
    log_id = _new_log_id()
    requested_model = (model or "gateway-auto").strip() or "gateway-auto"
    trace_steps: list[GatewayTraceStep] = []

    raw_user_prompt = _extract_last_user_text(messages)

    def _finalize_blocked_log(
        http_status: int,
        error_code: str,
        reason: str,
        pii_detected: bool = False,
        pii_summary: str = "",
        injection_score: int = 0,
        prompt_preview: str = "",
    ) -> AuditLogItem:
        latency_ms = max(1, int((time.perf_counter() - t_total) * 1000))
        audit = AuditLogItem(
            log_id=log_id,
            request_id=request_id,
            key_id=key_summary.key_id,
            key_label=key_summary.label,
            app_tag=key_summary.app_tag,
            status="BLOCKED",
            http_status=http_status,
            requested_model=requested_model,
            routed_provider="",
            routed_model="",
            prompt_tokens=0,
            completion_tokens=0,
            cost_usd=0.0,
            cost_idr=0.0,
            saved_idr=0.0,
            latency_ms=latency_ms,
            cache_hit=False,
            failover_used=False,
            pii_detected=pii_detected,
            pii_summary=pii_summary,
            injection_score=injection_score,
            prompt_preview=(prompt_preview or "")[:240],
            response_preview=f"[{error_code}] {reason}"[:240],
            trace=list(trace_steps),
            created_at=_utc_now_iso(),
        )
        _store_write_audit(store, user_id, audit, access_token)
        return audit

    # --------------------------------------------------------------------------
    # STEP 1: Key Enabled, Sliding-Window RPM Rate Limit & Budget Cap Check
    # --------------------------------------------------------------------------
    t1 = time.perf_counter()
    if not key_summary.enabled:
        reason = f"Virtual key '{key_summary.label}' is paused/disabled by administrator."
        trace_steps.append(
            GatewayTraceStep(
                step="auth_quota",
                label="Key Auth & Quota",
                status="blocked",
                duration_ms=max(1, int((time.perf_counter() - t1) * 1000)),
                detail=reason,
            )
        )
        audit = _finalize_blocked_log(403, "KEY_DISABLED", reason, prompt_preview=raw_user_prompt[:120])
        raise GatewayHttpError(403, "KEY_DISABLED", reason, audit_log=audit, trace_steps=trace_steps)

    rpm_ok, rpm_count, rpm_limit = _check_and_record_rpm(user_id, key_summary.key_id, key_summary.rpm_limit)
    if not rpm_ok:
        reason = f"Rate limit exceeded for '{key_summary.label}': {rpm_count}/{rpm_limit} RPM in sliding 60s window."
        trace_steps.append(
            GatewayTraceStep(
                step="auth_quota",
                label="Key Auth & Quota",
                status="blocked",
                duration_ms=max(1, int((time.perf_counter() - t1) * 1000)),
                detail=reason,
            )
        )
        audit = _finalize_blocked_log(429, "RATE_LIMIT_EXCEEDED", reason, prompt_preview=raw_user_prompt[:120])
        raise GatewayHttpError(429, "RATE_LIMIT_EXCEEDED", reason, audit_log=audit, trace_steps=trace_steps)

    budget = float(key_summary.monthly_budget_idr or 0.0)
    spend = float(key_summary.spend_idr or 0.0)
    if budget > 0 and spend >= budget:
        reason = (
            f"Monthly budget cap exhausted for '{key_summary.label}': "
            f"Rp {round(spend):,} / Rp {round(budget):,}."
        )
        trace_steps.append(
            GatewayTraceStep(
                step="auth_quota",
                label="Key Auth & Quota",
                status="blocked",
                duration_ms=max(1, int((time.perf_counter() - t1) * 1000)),
                detail=reason,
            )
        )
        audit = _finalize_blocked_log(402, "BUDGET_EXCEEDED", reason, prompt_preview=raw_user_prompt[:120])
        raise GatewayHttpError(402, "BUDGET_EXCEEDED", reason, audit_log=audit, trace_steps=trace_steps)

    budget_note = f"Rp {round(spend):,}/{round(budget):,}" if budget > 0 else "unlimited budget"
    trace_steps.append(
        GatewayTraceStep(
            step="auth_quota",
            label="Key Auth & Quota",
            status="ok",
            duration_ms=max(1, int((time.perf_counter() - t1) * 1000)),
            detail=f"Active key · {rpm_count}/{rpm_limit} RPM · {budget_note}",
        )
    )

    # --------------------------------------------------------------------------
    # STEP 2: UU PDP Privacy Firewall & Prompt Injection Defense
    # --------------------------------------------------------------------------
    policy = _store_get_policy(store, user_id, key_summary.policy_id, access_token)
    gr = inspect_and_sanitize(messages, policy)
    pii_summary = ", ".join(f"{k}:{v}" for k, v in gr.pii_counts.items())

    if gr.blocked:
        trace_steps.append(
            GatewayTraceStep(
                step="guardrails",
                label="UU PDP & Injection Firewall",
                status="blocked",
                duration_ms=max(1, gr.duration_ms),
                detail=gr.block_reason,
            )
        )
        audit = _finalize_blocked_log(
            403,
            gr.block_code or "POLICY_BLOCKED",
            gr.block_reason,
            pii_detected=gr.pii_detected,
            pii_summary=pii_summary,
            injection_score=gr.injection_score,
            prompt_preview=gr.sanitized_prompt_text,
        )
        raise GatewayHttpError(
            403,
            gr.block_code or "POLICY_BLOCKED",
            gr.block_reason,
            audit_log=audit,
            trace_steps=trace_steps,
        )

    if gr.pii_detected:
        action_verb = "Redacted" if policy.pii_action == "auto_redact" else "Audited"
        trace_steps.append(
            GatewayTraceStep(
                step="guardrails",
                label="UU PDP & Injection Firewall",
                status="warn",
                duration_ms=max(1, gr.duration_ms),
                detail=f"{action_verb} {gr.total_pii} PII entity(s) ({pii_summary}) · Injection {gr.injection_score}/100",
            )
        )
    else:
        trace_steps.append(
            GatewayTraceStep(
                step="guardrails",
                label="UU PDP & Injection Firewall",
                status="ok",
                duration_ms=max(1, gr.duration_ms),
                detail=f"Clean · 0 PII · Injection {gr.injection_score}/{policy.injection_threshold} · Policy '{policy.name}'",
            )
        )

    # --------------------------------------------------------------------------
    # STEP 3: Per-Tenant SHA-256 Prompt Cache Lookup
    # --------------------------------------------------------------------------
    cache_eligible = bool(policy.cache_enabled and float(temperature) <= 0.35 and not bypass_cache)
    cache_key = _build_cache_key(user_id, requested_model, gr.sanitized_messages)

    if cache_eligible:
        t3 = time.perf_counter()
        cached = _cache_get(store, cache_key)
        cache_ms = max(1, int((time.perf_counter() - t3) * 1000))
        if cached:
            response_text = str(cached.get("response_text") or "")
            routed_provider = str(cached.get("routed_provider") or "cache")
            routed_model = str(cached.get("routed_model") or requested_model)
            prompt_tokens = int(cached.get("prompt_tokens") or 0)
            completion_tokens = int(cached.get("completion_tokens") or 0)
            saved_usd = float(cached.get("baseline_cost_usd") or estimate_cost_usd(routed_model, prompt_tokens, completion_tokens))
            saved_idr = round(max(1.0, saved_usd * idr_rate), 2)
            total_latency_ms = max(1, int((time.perf_counter() - t_total) * 1000))

            trace_steps.append(
                GatewayTraceStep(
                    step="prompt_cache",
                    label="Semantic/Exact Cache",
                    status="hit",
                    duration_ms=cache_ms,
                    detail=f"SHA-256 HIT · Rp 0 cost · saved Rp {round(saved_idr):,}",
                )
            )
            trace_steps.append(
                GatewayTraceStep(
                    step="router_upstream",
                    label="Upstream Dispatch",
                    status="skipped",
                    duration_ms=0,
                    detail="Skipped upstream call (served from tenant prompt cache).",
                )
            )
            trace_steps.append(
                GatewayTraceStep(
                    step="audit_finops",
                    label="Cost & Audit Log",
                    status="ok",
                    duration_ms=1,
                    detail=f"Status CACHED · Rp 0 billed · Rp {round(saved_idr):,} saved",
                )
            )

            audit = AuditLogItem(
                log_id=log_id,
                request_id=request_id,
                key_id=key_summary.key_id,
                key_label=key_summary.label,
                app_tag=key_summary.app_tag,
                status="CACHED",
                http_status=200,
                requested_model=requested_model,
                routed_provider=routed_provider,
                routed_model=routed_model,
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                cost_usd=0.0,
                cost_idr=0.0,
                saved_idr=saved_idr,
                latency_ms=total_latency_ms,
                cache_hit=True,
                failover_used=False,
                pii_detected=gr.pii_detected,
                pii_summary=pii_summary,
                injection_score=gr.injection_score,
                prompt_preview=gr.sanitized_prompt_text[:240],
                response_preview=response_text[:240],
                trace=list(trace_steps),
                created_at=_utc_now_iso(),
            )
            _store_write_audit(store, user_id, audit, access_token)

            x_gateway = {
                "request_id": request_id,
                "log_id": log_id,
                "status": "CACHED",
                "requested_model": requested_model,
                "routed_provider": routed_provider,
                "routed_model": routed_model,
                "tier_selected": str(cached.get("tier_selected") or "cache"),
                "residency": str(cached.get("residency") or "sovereign_private"),
                "cache_hit": True,
                "failover_used": False,
                "pii_detected": gr.pii_detected,
                "pii_counts": gr.pii_counts,
                "injection_score": gr.injection_score,
                "cost_usd": 0.0,
                "cost_idr": 0.0,
                "saved_idr": saved_idr,
                "latency_ms": total_latency_ms,
                "policy_id": policy.policy_id,
                "demo_mode": bool(cached.get("demo_mode", False)),
            }
            openai_payload = _build_openai_payload(
                request_id=request_id,
                routed_model=routed_model,
                response_text=response_text,
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                x_gateway=x_gateway,
            )
            extra_info = {
                "original_prompt": gr.original_prompt_text,
                "sanitized_prompt": gr.sanitized_prompt_text,
                "pii_counts": gr.pii_counts,
                "injection_score": gr.injection_score,
                "response_text": response_text,
            }
            return openai_payload, trace_steps, audit, extra_info

        trace_steps.append(
            GatewayTraceStep(
                step="prompt_cache",
                label="Semantic/Exact Cache",
                status="ok",
                duration_ms=cache_ms,
                detail="Cache miss — proceeding to Smart Router",
            )
        )
    else:
        skip_reason = (
            "bypass_cache requested"
            if bypass_cache
            else ("cache disabled by policy" if not policy.cache_enabled else f"temperature {temperature:.2f} > 0.35")
        )
        trace_steps.append(
            GatewayTraceStep(
                step="prompt_cache",
                label="Semantic/Exact Cache",
                status="skipped",
                duration_ms=0,
                detail=f"Skipped ({skip_reason})",
            )
        )

    # --------------------------------------------------------------------------
    # STEP 4: Smart Multi-Provider Router & Failover Chain
    # --------------------------------------------------------------------------
    t4 = time.perf_counter()
    raw_upstreams = _store_list_raw_upstreams(store, user_id, access_token)
    candidates, desired_tier, routing_reason, sovereign_warn = _select_candidate_upstreams(
        raw_upstreams=raw_upstreams,
        requested_model=requested_model,
        prompt_text=gr.sanitized_prompt_text,
        routing_strategy=key_summary.routing_strategy,
        require_sovereign=policy.require_sovereign_for_pii,
        pii_detected=gr.pii_detected,
    )

    if sovereign_warn:
        trace_steps.append(
            GatewayTraceStep(
                step="residency",
                label="Data Residency Check",
                status="warn",
                duration_ms=1,
                detail="No sovereign/regional upstream enabled for PII payload; falling back to redacted global dispatch.",
            )
        )
    elif policy.require_sovereign_for_pii and gr.pii_detected:
        top_res = str(candidates[0].get("residency") or "global")
        trace_steps.append(
            GatewayTraceStep(
                step="residency",
                label="Data Residency Check",
                status="ok",
                duration_ms=1,
                detail=f"Enforced PII residency → routed to '{top_res}' upstream.",
            )
        )

    trace_steps.append(
        GatewayTraceStep(
            step="smart_router",
            label="Smart Router",
            status="ok",
            duration_ms=max(1, int((time.perf_counter() - t4) * 1000)),
            detail=f"{routing_reason} · {len(candidates)} candidate(s) (strategy={key_summary.routing_strategy})",
        )
    )

    failover_used = False
    if simulate_failover:
        failover_used = True
        primary = candidates[0]
        p_label = str(primary.get("label") or primary.get("model") or "Primary")
        if len(candidates) >= 2:
            backup = candidates[1]
            candidates = candidates[1:]
        else:
            backup = dict(_SYNTHETIC_BACKUP_UPSTREAM)
            candidates = [backup]
        b_label = str(backup.get("label") or backup.get("model") or "Backup")
        trace_steps.append(
            GatewayTraceStep(
                step="failover",
                label="Failover Triggered",
                status="failover",
                duration_ms=140,
                detail=f"Simulated HTTP 429 on '{p_label}' → rerouting to '{b_label}'",
            )
        )

    response_text = ""
    prompt_tokens = 0
    completion_tokens = 0
    upstream_latency_ms = 0
    routed_provider = ""
    routed_model = ""
    routed_residency = "global"
    tier_selected = desired_tier
    chosen_upstream: dict[str, Any] = candidates[0]
    used_demo_mode = False
    errors: list[str] = []

    for idx, cand in enumerate(candidates):
        cand_provider = str(cand.get("provider") or "openai").lower()
        cand_model = str(cand.get("model") or "gemini-2.5-flash")
        cand_label = str(cand.get("label") or f"{cand_provider}/{cand_model}")
        cand_residency = str(cand.get("residency") or "global")
        cand_tier = str(cand.get("tier") or desired_tier)

        if _has_live_secret(cand):
            try:
                text, p_tok, c_tok, lat_ms, model_used = call_upstream_chat(
                    cand,
                    gr.sanitized_messages,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    response_format=response_format,
                )
                response_text = text
                prompt_tokens = p_tok
                completion_tokens = c_tok
                upstream_latency_ms = lat_ms
                routed_provider = cand_provider
                routed_model = model_used or cand_model
                routed_residency = cand_residency
                tier_selected = cand_tier
                chosen_upstream = cand
                used_demo_mode = False
                trace_steps.append(
                    GatewayTraceStep(
                        step="upstream_call",
                        label=f"Upstream · {cand_provider.upper()}",
                        status="ok",
                        duration_ms=lat_ms,
                        detail=f"Live call OK ({routed_model}) · {p_tok}+{c_tok} tok",
                    )
                )
                break
            except UpstreamCallError as exc:
                failover_used = True
                err_msg = f"{cand_label} HTTP {exc.status_code}: {exc.detail[:140]}"
                errors.append(err_msg)
                has_next = idx + 1 < len(candidates)
                trace_steps.append(
                    GatewayTraceStep(
                        step="upstream_failover",
                        label=f"Failover · {cand_provider.upper()}",
                        status="failover" if has_next else "blocked",
                        duration_ms=10,
                        detail=f"{err_msg}" + (" → trying next upstream" if has_next else " (no candidates left)"),
                    )
                )
                continue
        else:
            # Demo / No-Secret Sandbox mode: realistic synthetic Enterprise answer at Rp 0 external bill.
            text, p_tok, c_tok, lat_ms = _build_synthetic_response(
                sanitized_prompt=gr.sanitized_prompt_text,
                routed_provider=cand_provider,
                routed_model=cand_model,
                pii_counts=gr.pii_counts,
                failover_used=failover_used,
                response_format=response_format,
            )
            response_text = text
            prompt_tokens = p_tok
            completion_tokens = c_tok
            upstream_latency_ms = lat_ms
            routed_provider = cand_provider
            routed_model = cand_model
            routed_residency = cand_residency
            tier_selected = cand_tier
            chosen_upstream = cand
            used_demo_mode = True
            trace_steps.append(
                GatewayTraceStep(
                    step="upstream_call",
                    label=f"Sandbox · {cand_provider.upper()}",
                    status="ok",
                    duration_ms=lat_ms,
                    detail=f"Synthetic sandbox OK ({routed_model}) · {p_tok}+{c_tok} tok · Rp 0 external API",
                )
            )
            break

    if not response_text:
        err_summary = "; ".join(errors[-3:]) or "No healthy upstream provider available."
        latency_ms = max(1, int((time.perf_counter() - t_total) * 1000))
        audit = AuditLogItem(
            log_id=log_id,
            request_id=request_id,
            key_id=key_summary.key_id,
            key_label=key_summary.label,
            app_tag=key_summary.app_tag,
            status="ERROR",
            http_status=502,
            requested_model=requested_model,
            routed_provider="",
            routed_model="",
            prompt_tokens=0,
            completion_tokens=0,
            cost_usd=0.0,
            cost_idr=0.0,
            saved_idr=0.0,
            latency_ms=latency_ms,
            cache_hit=False,
            failover_used=failover_used,
            pii_detected=gr.pii_detected,
            pii_summary=pii_summary,
            injection_score=gr.injection_score,
            prompt_preview=gr.sanitized_prompt_text[:240],
            response_preview=err_summary[:240],
            trace=list(trace_steps),
            created_at=_utc_now_iso(),
        )
        _store_write_audit(store, user_id, audit, access_token)
        raise GatewayHttpError(
            502,
            "ALL_UPSTREAMS_FAILED",
            f"All candidate upstreams failed: {err_summary}",
            audit_log=audit,
            trace_steps=trace_steps,
        )

    # --------------------------------------------------------------------------
    # STEP 5: Cost Attribution, Cache Save & Immutable Audit Log
    # --------------------------------------------------------------------------
    cost_usd = estimate_cost_usd(
        routed_model,
        prompt_tokens,
        completion_tokens,
        input_override=float(chosen_upstream.get("input_usd_per_1m") or 0.0),
        output_override=float(chosen_upstream.get("output_usd_per_1m") or 0.0),
    )
    cost_idr = round(cost_usd * idr_rate, 2)

    # Compute FinOps savings when Smart Router / Cost alias selects a cheaper tier than deep baseline.
    saved_idr = 0.0
    if requested_model.lower() in ("gateway-auto", "gateway-cost", "gateway-fast") and tier_selected in ("fast", "economy"):
        deep_baseline_usd = estimate_cost_usd(_DEEP_BASELINE_MODEL, prompt_tokens, completion_tokens)
        if deep_baseline_usd > cost_usd:
            saved_idr = round((deep_baseline_usd - cost_usd) * idr_rate, 2)

    if cache_eligible:
        _cache_set(
            store,
            cache_key,
            {
                "response_text": response_text,
                "routed_provider": routed_provider,
                "routed_model": routed_model,
                "tier_selected": tier_selected,
                "residency": routed_residency,
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "baseline_cost_usd": cost_usd,
                "demo_mode": used_demo_mode,
            },
            policy.cache_ttl_sec,
        )

    _store_increment_spend(store, user_id, key_summary.key_id, cost_idr, access_token)

    final_status: AuditStatus
    if failover_used:
        final_status = "FAILOVER"
    elif gr.pii_detected and policy.pii_action == "auto_redact":
        final_status = "REDACTED"
    else:
        final_status = "SUCCESS"

    total_latency_ms = max(upstream_latency_ms, int((time.perf_counter() - t_total) * 1000))
    trace_steps.append(
        GatewayTraceStep(
            step="audit_finops",
            label="Cost & Audit Log",
            status="ok",
            duration_ms=1,
            detail=(
                f"Status {final_status} · Rp {cost_idr:,.2f} (${cost_usd:.5f})"
                + (f" · saved Rp {round(saved_idr):,} vs deep" if saved_idr > 0 else "")
            ),
        )
    )

    audit = AuditLogItem(
        log_id=log_id,
        request_id=request_id,
        key_id=key_summary.key_id,
        key_label=key_summary.label,
        app_tag=key_summary.app_tag,
        status=final_status,
        http_status=200,
        requested_model=requested_model,
        routed_provider=routed_provider,
        routed_model=routed_model,
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        cost_usd=cost_usd,
        cost_idr=cost_idr,
        saved_idr=saved_idr,
        latency_ms=total_latency_ms,
        cache_hit=False,
        failover_used=failover_used,
        pii_detected=gr.pii_detected,
        pii_summary=pii_summary,
        injection_score=gr.injection_score,
        prompt_preview=gr.sanitized_prompt_text[:240],
        response_preview=response_text[:240],
        trace=list(trace_steps),
        created_at=_utc_now_iso(),
    )
    _store_write_audit(store, user_id, audit, access_token)

    x_gateway = {
        "request_id": request_id,
        "log_id": log_id,
        "status": final_status,
        "requested_model": requested_model,
        "routed_provider": routed_provider,
        "routed_model": routed_model,
        "tier_selected": tier_selected,
        "residency": routed_residency,
        "cache_hit": False,
        "failover_used": failover_used,
        "pii_detected": gr.pii_detected,
        "pii_counts": gr.pii_counts,
        "injection_score": gr.injection_score,
        "cost_usd": cost_usd,
        "cost_idr": cost_idr,
        "saved_idr": saved_idr,
        "latency_ms": total_latency_ms,
        "policy_id": policy.policy_id,
        "demo_mode": used_demo_mode,
    }
    openai_payload = _build_openai_payload(
        request_id=request_id,
        routed_model=routed_model,
        response_text=response_text,
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        x_gateway=x_gateway,
    )
    extra_info = {
        "original_prompt": gr.original_prompt_text,
        "sanitized_prompt": gr.sanitized_prompt_text,
        "pii_counts": gr.pii_counts,
        "injection_score": gr.injection_score,
        "response_text": response_text,
    }
    return openai_payload, trace_steps, audit, extra_info

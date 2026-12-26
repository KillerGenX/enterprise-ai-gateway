"""FastAPI entrypoint for Enterprise AI Gateway v1.0 (Port 8004).

Exposes:
- Standard OpenAI-compatible proxy endpoints (`/v1/models`, `/v1/chat/completions`)
- Control plane management endpoints (`/api/v1/...`) for Upstreams, Virtual Keys,
  UU PDP Guardrail Policies, Audit Logs, CSV/PDF Compliance Exports, and the
  Interactive Attack & Trace Playground.
"""

from __future__ import annotations

import asyncio
import time
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.core.config import get_settings
from app.core.security import AuthenticatedUser, fetch_suite_vault_credentials, resolve_user
from app.schemas.gateway import (
    AuditLogItem,
    ChatCompletionRequest,
    FinOpsOverview,
    GuardrailPolicyModel,
    PlaygroundRunRequest,
    PlaygroundRunResponse,
    UpstreamCreateRequest,
    UpstreamModelScanRequest,
    UpstreamSummary,
    VirtualKeyCreateRequest,
    VirtualKeySummary,
    VirtualKeyUpdateRequest,
)
from app.services.compliance_exporter import export_audit_csv, export_compliance_pdf
from app.services.gateway_store import DEMO_USER_ID, GatewayStore
from app.services.router_proxy import GatewayHttpError, execute_gateway_chat
from app.services.upstream_client import (
    discover_upstream_models,
    lookup_model_pricing,
    test_upstream_connection,
)

settings = get_settings()
store = GatewayStore()

app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="Sovereign OpenAI-compatible LLM Proxy, UU PDP Privacy Firewall & FinOps Control Plane.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "X-Gateway-Request-Id",
        "X-Gateway-Provider",
        "X-Gateway-Cache",
        "X-Gateway-Cost-IDR",
        "X-Gateway-PII-Redacted",
        "X-Gateway-Failover",
    ],
)

_VIRTUAL_MODELS: tuple[dict[str, str], ...] = (
    {
        "id": "gateway-auto",
        "owned_by": "enterprise-ai-gateway",
        "description": "Smart tier router (fast for simple prompts, deep for complex analysis).",
    },
    {
        "id": "gateway-fast",
        "owned_by": "enterprise-ai-gateway",
        "description": "Low-latency fast-tier routing alias.",
    },
    {
        "id": "gateway-deep",
        "owned_by": "enterprise-ai-gateway",
        "description": "High-capability reasoning-tier routing alias.",
    },
    {
        "id": "gateway-cost",
        "owned_by": "enterprise-ai-gateway",
        "description": "Lowest unit-cost economy-tier routing alias.",
    },
)


def _openai_error(status_code: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={
            "error": {
                "message": message,
                "type": code,
                "code": code,
            }
        },
    )


def _extract_bearer_token(authorization: str | None) -> str:
    if not authorization:
        return ""
    parts = authorization.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip()
    return ""


def _parse_pii_summary(summary: str) -> dict[str, int]:
    """Parse strings like 'NIK:1, EMAIL:2' back into a counts dictionary."""
    counts: dict[str, int] = {}
    if not summary:
        return counts
    for chunk in summary.split(","):
        part = chunk.strip()
        if not part:
            continue
        if ":" in part:
            key, val = part.split(":", 1)
            try:
                counts[key.strip()] = int(val.strip())
            except ValueError:
                counts[key.strip()] = 1
        elif "(" in part and part.endswith(")"):
            key, val = part[:-1].split("(", 1)
            try:
                counts[key.strip()] = int(val.strip())
            except ValueError:
                counts[key.strip()] = 1
    return counts


# ==============================================================================
# STANDARD OPENAI-COMPATIBLE PROXY ENDPOINTS
# ==============================================================================
@app.get("/v1/models")
async def openai_list_models(
    authorization: str | None = Header(default=None),
) -> Any:
    """List virtual gateway routing aliases and enabled upstream models."""
    owner_id = DEMO_USER_ID
    token = _extract_bearer_token(authorization)
    if token:
        matched = store.lookup_key_by_raw_token(token)
        if matched is not None:
            owner_id, _ = matched
        elif token.startswith("egw_"):
            return _openai_error(401, "invalid_api_key", "Invalid or revoked gateway virtual API key.")

    created_ts = int(time.time())
    data: list[dict[str, Any]] = []
    seen: set[str] = set()

    for vm in _VIRTUAL_MODELS:
        mid = vm["id"]
        seen.add(mid)
        data.append(
            {
                "id": mid,
                "object": "model",
                "created": created_ts,
                "owned_by": vm["owned_by"],
            }
        )

    upstreams = await asyncio.to_thread(store.list_upstreams, owner_id)
    for up in upstreams:
        if not up.enabled or not up.model:
            continue
        if up.model in seen:
            continue
        seen.add(up.model)
        data.append(
            {
                "id": up.model,
                "object": "model",
                "created": created_ts,
                "owned_by": up.provider,
            }
        )

    return {"object": "list", "data": data}


@app.post("/v1/chat/completions")
async def openai_chat_completions(
    payload: ChatCompletionRequest,
    authorization: str | None = Header(default=None),
) -> Any:
    """Execute an OpenAI-compatible chat completion through the 5-stage gateway pipeline."""
    raw_token = _extract_bearer_token(authorization)
    if not raw_token or not raw_token.startswith("egw_"):
        return _openai_error(
            401,
            "missing_api_key",
            "Missing or invalid Bearer virtual key. Pass 'Authorization: Bearer egw_...'.",
        )

    matched = await asyncio.to_thread(store.lookup_key_by_raw_token, raw_token)
    if matched is None:
        return _openai_error(
            401,
            "invalid_api_key",
            "The provided gateway virtual API key was not found or has been revoked.",
        )

    owner_id, key_summary = matched
    raw_messages = [m.model_dump() for m in payload.messages]

    try:
        openai_payload, _trace_steps, audit_log, _extra = await asyncio.to_thread(
            execute_gateway_chat,
            store,
            owner_id,
            key_summary,
            payload.model,
            raw_messages,
            payload.temperature,
            payload.max_tokens,
            payload.response_format,
            "",
            False,
            False,
        )
    except GatewayHttpError as err:
        return _openai_error(err.http_status, err.error_code, err.detail)

    headers = {
        "X-Gateway-Request-Id": audit_log.request_id,
        "X-Gateway-Provider": audit_log.routed_provider or "gateway",
        "X-Gateway-Cache": "HIT" if audit_log.cache_hit else "MISS",
        "X-Gateway-Cost-IDR": f"{audit_log.cost_idr:.2f}",
        "X-Gateway-PII-Redacted": "true" if audit_log.pii_detected else "false",
        "X-Gateway-Failover": "true" if audit_log.failover_used else "false",
    }
    return JSONResponse(status_code=200, content=openai_payload, headers=headers)


# ==============================================================================
# CONTROL PLANE — HEALTH & FINOPS OVERVIEW
# ==============================================================================
@app.get("/api/v1/health")
async def health_check() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": "enterprise-ai-gateway",
        "version": settings.app_version,
        "port": 8004,
        "supabase_configured": settings.supabase_configured,
    }


@app.get("/api/v1/overview", response_model=FinOpsOverview)
async def get_overview(
    user: AuthenticatedUser = Depends(resolve_user),
) -> FinOpsOverview:
    return await asyncio.to_thread(store.compute_finops_overview, user.user_id, user.access_token)


# ==============================================================================
# UPSTREAM PROVIDERS POOL
# ==============================================================================
@app.get("/api/v1/upstreams")
async def list_upstreams(
    user: AuthenticatedUser = Depends(resolve_user),
) -> dict[str, Any]:
    upstreams = await asyncio.to_thread(store.list_upstreams, user.user_id, user.access_token)
    return {"upstreams": [u.model_dump() for u in upstreams]}


@app.post("/api/v1/upstreams", response_model=UpstreamSummary)
async def create_upstream(
    req: UpstreamCreateRequest,
    user: AuthenticatedUser = Depends(resolve_user),
) -> UpstreamSummary:
    return await asyncio.to_thread(store.save_upstream, user.user_id, req, user.access_token)


@app.delete("/api/v1/upstreams/{upstream_id}")
async def delete_upstream(
    upstream_id: str,
    user: AuthenticatedUser = Depends(resolve_user),
) -> dict[str, bool]:
    deleted = await asyncio.to_thread(store.delete_upstream, user.user_id, upstream_id, user.access_token)
    return {"deleted": deleted}


@app.post("/api/v1/upstreams/scan-models")
async def scan_upstream_models(
    req: UpstreamModelScanRequest,
    _user: AuthenticatedUser = Depends(resolve_user),
) -> dict[str, Any]:
    try:
        models = await asyncio.to_thread(
            discover_upstream_models,
            req.provider,
            req.api_key,
            req.base_url,
            req.vertex_service_account_json,
            req.vertex_project_id,
            req.vertex_location,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"provider": req.provider, "models": models, "count": len(models)}


@app.post("/api/v1/upstreams/import-suite-vault")
async def import_suite_vault(
    user: AuthenticatedUser = Depends(resolve_user),
) -> dict[str, Any]:
    creds = await asyncio.to_thread(fetch_suite_vault_credentials, user.user_id, user.access_token)
    if not creds:
        raise HTTPException(
            status_code=404,
            detail="No shared Enterprise AI Suite BYOK credentials found for this account.",
        )

    candidates: list[UpstreamCreateRequest] = []

    vertex_sa = str(creds.get("vertex_service_account_json") or "").strip()
    if vertex_sa:
        v_model = str(creds.get("vertex_model") or "gemini-2.5-pro").strip()
        v_project = str(creds.get("vertex_project_id") or "").strip()
        v_loc = str(creds.get("vertex_location") or "global").strip() or "global"
        in_usd, out_usd = lookup_model_pricing(v_model)
        v_residency = "asia_southeast" if "asia" in v_loc.lower() else "global"
        candidates.append(
            UpstreamCreateRequest(
                label=f"Suite Vault · Vertex AI ({v_model})",
                provider="vertex",
                model=v_model,
                tier="deep",
                residency=v_residency,
                priority=10,
                enabled=True,
                vertex_service_account_json=vertex_sa,
                vertex_project_id=v_project,
                vertex_location=v_loc,
                input_usd_per_1m=in_usd,
                output_usd_per_1m=out_usd,
            )
        )

    gemini_key = str(creds.get("gemini_api_key") or "").strip()
    if gemini_key:
        g_model = str(creds.get("gemini_model") or "gemini-2.5-flash").strip()
        in_usd, out_usd = lookup_model_pricing(g_model)
        candidates.append(
            UpstreamCreateRequest(
                label=f"Suite Vault · Gemini ({g_model})",
                provider="gemini",
                model=g_model,
                tier="fast",
                residency="global",
                priority=20,
                enabled=True,
                api_key=gemini_key,
                input_usd_per_1m=in_usd,
                output_usd_per_1m=out_usd,
            )
        )

    openai_key = str(creds.get("openai_api_key") or "").strip()
    if openai_key:
        o_model = str(creds.get("openai_model") or "gpt-4o-mini").strip()
        o_base = str(creds.get("openai_base_url") or creds.get("base_url") or "https://api.openai.com/v1").strip()
        in_usd, out_usd = lookup_model_pricing(o_model)
        candidates.append(
            UpstreamCreateRequest(
                label=f"Suite Vault · OpenAI ({o_model})",
                provider="openai",
                model=o_model,
                tier="economy",
                residency="global",
                priority=30,
                enabled=True,
                api_key=openai_key,
                base_url=o_base,
                input_usd_per_1m=in_usd,
                output_usd_per_1m=out_usd,
            )
        )

    if not candidates:
        raise HTTPException(
            status_code=404,
            detail="Shared Suite vault was found, but contains no usable Vertex AI, Gemini, or OpenAI credentials.",
        )

    imported: list[UpstreamSummary] = []
    for req in candidates:
        saved = await asyncio.to_thread(store.save_upstream, user.user_id, req, user.access_token)
        imported.append(saved)

    return {"imported": len(imported), "upstreams": [u.model_dump() for u in imported]}


@app.post("/api/v1/upstreams/{upstream_id}/test")
async def test_upstream(
    upstream_id: str,
    user: AuthenticatedUser = Depends(resolve_user),
) -> dict[str, Any]:
    raw_upstream = await asyncio.to_thread(store.get_upstream_raw, user.user_id, upstream_id)
    if not raw_upstream:
        raise HTTPException(status_code=404, detail="Upstream provider not found.")

    ok, latency_ms, detail = await asyncio.to_thread(test_upstream_connection, raw_upstream)
    await asyncio.to_thread(
        store.update_upstream_health,
        user.user_id,
        upstream_id,
        "healthy" if ok else "degraded",
    )
    return {"ok": ok, "latency_ms": latency_ms, "detail": detail}


# ==============================================================================
# VIRTUAL API KEYS
# ==============================================================================
@app.get("/api/v1/keys")
async def list_virtual_keys(
    user: AuthenticatedUser = Depends(resolve_user),
) -> dict[str, Any]:
    keys = await asyncio.to_thread(store.list_keys, user.user_id, user.access_token)
    return {"keys": [k.model_dump() for k in keys]}


@app.post("/api/v1/keys", response_model=VirtualKeySummary)
async def create_virtual_key(
    req: VirtualKeyCreateRequest,
    user: AuthenticatedUser = Depends(resolve_user),
) -> VirtualKeySummary:
    return await asyncio.to_thread(store.create_key, user.user_id, req, user.access_token)


@app.put("/api/v1/keys/{key_id}", response_model=VirtualKeySummary)
async def update_virtual_key(
    key_id: str,
    req: VirtualKeyUpdateRequest,
    user: AuthenticatedUser = Depends(resolve_user),
) -> VirtualKeySummary:
    updated = await asyncio.to_thread(store.update_key, user.user_id, key_id, req, user.access_token)
    if not updated:
        raise HTTPException(status_code=404, detail="Virtual API key not found.")
    return updated


@app.delete("/api/v1/keys/{key_id}")
async def delete_virtual_key(
    key_id: str,
    user: AuthenticatedUser = Depends(resolve_user),
) -> dict[str, bool]:
    deleted = await asyncio.to_thread(store.delete_key, user.user_id, key_id, user.access_token)
    return {"deleted": deleted}


# ==============================================================================
# UU PDP GUARDRAIL POLICIES
# ==============================================================================
@app.get("/api/v1/policies")
async def list_policies(
    user: AuthenticatedUser = Depends(resolve_user),
) -> dict[str, Any]:
    policies = await asyncio.to_thread(store.list_policies, user.user_id, user.access_token)
    return {"policies": [p.model_dump() for p in policies]}


@app.post("/api/v1/policies", response_model=GuardrailPolicyModel)
async def create_policy(
    policy: GuardrailPolicyModel,
    user: AuthenticatedUser = Depends(resolve_user),
) -> GuardrailPolicyModel:
    return await asyncio.to_thread(store.save_policy, user.user_id, policy, user.access_token)


@app.put("/api/v1/policies/{policy_id}", response_model=GuardrailPolicyModel)
async def update_policy(
    policy_id: str,
    policy: GuardrailPolicyModel,
    user: AuthenticatedUser = Depends(resolve_user),
) -> GuardrailPolicyModel:
    updated_payload = policy.model_copy(update={"policy_id": policy_id})
    return await asyncio.to_thread(store.save_policy, user.user_id, updated_payload, user.access_token)


@app.delete("/api/v1/policies/{policy_id}")
async def delete_policy(
    policy_id: str,
    user: AuthenticatedUser = Depends(resolve_user),
) -> dict[str, bool]:
    deleted = await asyncio.to_thread(store.delete_policy, user.user_id, policy_id, user.access_token)
    return {"deleted": deleted}


# ==============================================================================
# AUDIT LOGS & COMPLIANCE EXPORTS
# ==============================================================================
@app.get("/api/v1/audit-logs")
async def list_audit_logs(
    app_tag: str = Query(default=""),
    status: str = Query(default=""),
    pii_only: bool = Query(default=False),
    blocked_only: bool = Query(default=False),
    search: str = Query(default=""),
    limit: int = Query(default=100, ge=1, le=1000),
    user: AuthenticatedUser = Depends(resolve_user),
) -> dict[str, Any]:
    logs = await asyncio.to_thread(
        store.list_audit_logs,
        user.user_id,
        user.access_token,
        app_tag,
        status,
        pii_only,
        blocked_only,
        search,
        limit,
    )
    return {"logs": [log.model_dump() for log in logs], "count": len(logs)}


@app.get("/api/v1/export/audit.csv")
async def export_audit_logs_csv(
    user: AuthenticatedUser = Depends(resolve_user),
) -> Response:
    logs = await asyncio.to_thread(store.list_audit_logs, user.user_id, user.access_token, limit=1000)
    csv_bytes = await asyncio.to_thread(export_audit_csv, logs)
    return Response(
        content=csv_bytes,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="gateway-audit-logs.csv"'},
    )


@app.get("/api/v1/export/compliance.pdf")
async def export_compliance_report_pdf(
    user: AuthenticatedUser = Depends(resolve_user),
) -> Response:
    overview = await asyncio.to_thread(store.compute_finops_overview, user.user_id, user.access_token)
    logs = await asyncio.to_thread(store.list_audit_logs, user.user_id, user.access_token, limit=500)
    policies = await asyncio.to_thread(store.list_policies, user.user_id, user.access_token)
    keys = await asyncio.to_thread(store.list_keys, user.user_id, user.access_token)
    org_label = "Enterprise AI Suite" if not user.is_authenticated else (user.email.split("@")[0].title() or "Enterprise AI Suite")
    pdf_bytes = await asyncio.to_thread(export_compliance_pdf, overview, logs, policies, keys, org_label)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="gateway-compliance-report.pdf"'},
    )


# ==============================================================================
# INTERACTIVE ATTACK & TRACE PLAYGROUND
# ==============================================================================
@app.post("/api/v1/playground/run", response_model=PlaygroundRunResponse)
async def run_playground(
    req: PlaygroundRunRequest,
    user: AuthenticatedUser = Depends(resolve_user),
) -> PlaygroundRunResponse:
    """Execute a live or sandbox request through the 5-stage pipeline and return full trace waterfall."""
    key_summary: VirtualKeySummary | None = None
    if req.key_id.strip():
        key_summary = await asyncio.to_thread(store.get_key, user.user_id, req.key_id.strip(), user.access_token)
        if not key_summary:
            raise HTTPException(status_code=404, detail="Selected virtual key was not found.")
    else:
        keys = await asyncio.to_thread(store.list_keys, user.user_id, user.access_token)
        enabled_keys = [k for k in keys if k.enabled]
        key_summary = enabled_keys[0] if enabled_keys else (keys[0] if keys else None)
        if not key_summary:
            raise HTTPException(
                status_code=404,
                detail="No virtual API key found for this workspace. Create a virtual key first.",
            )

    messages: list[dict[str, Any]] = []
    if req.system_prompt.strip():
        messages.append({"role": "system", "content": req.system_prompt.strip()})
    messages.append({"role": "user", "content": req.prompt})

    try:
        openai_payload, trace_steps, audit_log, extra_info = await asyncio.to_thread(
            execute_gateway_chat,
            store,
            user.user_id,
            key_summary,
            req.model,
            messages,
            req.temperature,
            2048,
            None,
            user.access_token,
            req.simulate_failover,
            req.bypass_cache,
        )
        return PlaygroundRunResponse(
            blocked=False,
            http_status=200,
            block_reason="",
            original_prompt=str(extra_info.get("original_prompt") or req.prompt),
            sanitized_prompt=str(extra_info.get("sanitized_prompt") or req.prompt),
            pii_counts=dict(extra_info.get("pii_counts") or {}),
            injection_score=int(extra_info.get("injection_score") or 0),
            response_text=str(extra_info.get("response_text") or ""),
            trace_steps=trace_steps,
            audit_log=audit_log,
            openai_payload=openai_payload,
        )
    except GatewayHttpError as err:
        fallback_audit = err.audit_log or AuditLogItem(
            log_id="log-blocked",
            request_id="req-blocked",
            key_id=key_summary.key_id,
            key_label=key_summary.label,
            app_tag=key_summary.app_tag,
            status="BLOCKED",
            http_status=err.http_status,
            requested_model=req.model,
            prompt_preview=req.prompt[:240],
            response_preview=err.detail[:240],
            trace=err.trace_steps,
        )
        return PlaygroundRunResponse(
            blocked=True,
            http_status=err.http_status,
            block_reason=err.detail,
            original_prompt=req.prompt,
            sanitized_prompt=fallback_audit.prompt_preview or req.prompt,
            pii_counts=_parse_pii_summary(fallback_audit.pii_summary),
            injection_score=int(fallback_audit.injection_score or 0),
            response_text="",
            trace_steps=err.trace_steps,
            audit_log=fallback_audit,
            openai_payload={
                "error": {
                    "message": err.detail,
                    "type": err.error_code,
                    "code": err.error_code,
                }
            },
        )

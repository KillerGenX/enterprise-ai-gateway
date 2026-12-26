"""Domain schemas for Enterprise AI Gateway v1.0 (App #4 of the Enterprise AI Solutions Suite)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

UpstreamProviderType = Literal["vertex", "gemini", "openai"]
ModelTier = Literal["fast", "deep", "economy"]
DataResidency = Literal["global", "asia_southeast", "sovereign_private"]
RoutingStrategy = Literal["auto", "cost_optimized", "latency_first", "quality_first", "failover_chain"]
PiiAction = Literal["audit_only", "auto_redact", "hard_block"]
PiiEntityType = Literal["NIK", "NPWP", "BANK_OR_CARD", "EMAIL", "PHONE_ID", "IPV4", "API_SECRET"]
AuditStatus = Literal["SUCCESS", "CACHED", "REDACTED", "BLOCKED", "FAILOVER", "ERROR"]

ALL_PII_ENTITIES: list[PiiEntityType] = [
    "NIK",
    "NPWP",
    "BANK_OR_CARD",
    "EMAIL",
    "PHONE_ID",
    "IPV4",
    "API_SECRET",
]


# ==============================================================================
# UPSTREAM PROVIDERS POOL
# ==============================================================================
class UpstreamCreateRequest(BaseModel):
    label: str = Field(..., min_length=2, max_length=120)
    provider: UpstreamProviderType
    model: str = Field(..., min_length=2, max_length=120)
    tier: ModelTier = "deep"
    residency: DataResidency = "global"
    priority: int = Field(default=10, ge=1, le=99)
    enabled: bool = True
    api_key: str = ""
    base_url: str = "https://api.openai.com/v1"
    vertex_service_account_json: str = ""
    vertex_project_id: str = ""
    vertex_location: str = "global"
    input_usd_per_1m: float = Field(default=0.0, ge=0)
    output_usd_per_1m: float = Field(default=0.0, ge=0)


class UpstreamSummary(BaseModel):
    upstream_id: str
    label: str
    provider: UpstreamProviderType
    model: str
    tier: ModelTier = "deep"
    residency: DataResidency = "global"
    priority: int = 10
    enabled: bool = True
    has_secret: bool = False
    secret_masked: str = ""
    base_url: str = ""
    vertex_project_id: str = ""
    vertex_location: str = ""
    input_usd_per_1m: float = 0.0
    output_usd_per_1m: float = 0.0
    health_status: str = "ready"
    is_demo: bool = False
    created_at: str = ""
    updated_at: str = ""


class UpstreamModelScanRequest(BaseModel):
    provider: UpstreamProviderType
    api_key: str = ""
    base_url: str = "https://api.openai.com/v1"
    vertex_service_account_json: str = ""
    vertex_project_id: str = ""
    vertex_location: str = "global"


# ==============================================================================
# UU PDP GUARDRAIL POLICIES
# ==============================================================================
class GuardrailPolicyModel(BaseModel):
    policy_id: str = ""
    name: str = Field(..., min_length=2, max_length=100)
    description: str = ""
    pii_action: PiiAction = "auto_redact"
    pii_entities: list[PiiEntityType] = Field(default_factory=lambda: list(ALL_PII_ENTITIES))
    injection_guard: bool = True
    injection_threshold: int = Field(default=50, ge=10, le=100)
    blocked_topics: list[str] = Field(default_factory=list)
    require_sovereign_for_pii: bool = False
    cache_enabled: bool = True
    cache_ttl_sec: int = Field(default=3600, ge=0, le=86400)
    updated_at: str = ""


# ==============================================================================
# VIRTUAL API KEYS (PER APP / DIVISION)
# ==============================================================================
class VirtualKeyCreateRequest(BaseModel):
    label: str = Field(..., min_length=2, max_length=100)
    app_tag: str = Field(default="Custom App", max_length=64)
    policy_id: str = "pol-enterprise-std"
    routing_strategy: RoutingStrategy = "auto"
    allowed_models: list[str] = Field(
        default_factory=lambda: ["gateway-auto", "gateway-fast", "gateway-deep", "gateway-cost"]
    )
    monthly_budget_idr: float = Field(default=10_000_000.0, ge=0)
    rpm_limit: int = Field(default=60, ge=1, le=6000)


class VirtualKeyUpdateRequest(BaseModel):
    label: str | None = None
    app_tag: str | None = None
    policy_id: str | None = None
    routing_strategy: RoutingStrategy | None = None
    allowed_models: list[str] | None = None
    monthly_budget_idr: float | None = Field(default=None, ge=0)
    rpm_limit: int | None = Field(default=None, ge=1, le=6000)
    enabled: bool | None = None
    reset_spend: bool = False


class VirtualKeySummary(BaseModel):
    key_id: str
    label: str
    app_tag: str
    key_prefix: str
    policy_id: str
    policy_name: str = ""
    routing_strategy: RoutingStrategy = "auto"
    allowed_models: list[str] = Field(default_factory=list)
    monthly_budget_idr: float = 10_000_000.0
    spend_idr: float = 0.0
    utilization_pct: float = 0.0
    rpm_limit: int = 60
    enabled: bool = True
    is_demo: bool = False
    raw_key_once: str = ""
    created_at: str = ""
    updated_at: str = ""


# ==============================================================================
# OPENAI-COMPATIBLE CHAT PROXY & TRACE WATERFALL
# ==============================================================================
class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant", "tool"] = "user"
    content: Any = ""


class ChatCompletionRequest(BaseModel):
    model: str = "gateway-auto"
    messages: list[ChatMessage] = Field(..., min_length=1)
    temperature: float = Field(default=0.25, ge=0.0, le=2.0)
    max_tokens: int = Field(default=2048, ge=1, le=32768)
    response_format: dict[str, Any] | None = None
    stream: bool = False
    user: str | None = None
    metadata: dict[str, Any] | None = None


class GatewayTraceStep(BaseModel):
    step: str
    label: str
    status: Literal["ok", "warn", "blocked", "hit", "failover", "skipped"] = "ok"
    duration_ms: int = 0
    detail: str = ""


class AuditLogItem(BaseModel):
    log_id: str
    request_id: str
    key_id: str = ""
    key_label: str = ""
    app_tag: str = "Custom App"
    status: AuditStatus = "SUCCESS"
    http_status: int = 200
    requested_model: str = ""
    routed_provider: str = ""
    routed_model: str = ""
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cost_usd: float = 0.0
    cost_idr: float = 0.0
    saved_idr: float = 0.0
    latency_ms: int = 0
    cache_hit: bool = False
    failover_used: bool = False
    pii_detected: bool = False
    pii_summary: str = ""
    injection_score: int = 0
    prompt_preview: str = ""
    response_preview: str = ""
    trace: list[GatewayTraceStep] = Field(default_factory=list)
    created_at: str = ""


# ==============================================================================
# FINOPS OVERVIEW & INTERACTIVE PLAYGROUND
# ==============================================================================
class FinOpsOverview(BaseModel):
    total_requests: int = 0
    success_requests: int = 0
    cache_hits: int = 0
    cache_hit_rate_pct: float = 0.0
    pii_events_guarded: int = 0
    threats_blocked: int = 0
    failover_saves: int = 0
    total_spend_idr: float = 0.0
    total_spend_usd: float = 0.0
    total_saved_idr: float = 0.0
    savings_pct: float = 0.0
    avg_latency_ms: int = 0
    p50_latency_ms: int = 0
    p95_latency_ms: int = 0
    daily_series: list[dict[str, Any]] = Field(default_factory=list)
    spend_by_app: list[dict[str, Any]] = Field(default_factory=list)
    usage_by_model: list[dict[str, Any]] = Field(default_factory=list)
    active_keys: int = 0
    active_upstreams: int = 0
    sync_status: str = "demo_sandbox"


class PlaygroundRunRequest(BaseModel):
    key_id: str = ""
    model: str = "gateway-auto"
    prompt: str = Field(..., min_length=1, max_length=20000)
    system_prompt: str = "You are a concise enterprise AI assistant."
    temperature: float = Field(default=0.2, ge=0.0, le=2.0)
    simulate_failover: bool = False
    bypass_cache: bool = False


class PlaygroundRunResponse(BaseModel):
    blocked: bool = False
    http_status: int = 200
    block_reason: str = ""
    original_prompt: str = ""
    sanitized_prompt: str = ""
    pii_counts: dict[str, int] = Field(default_factory=dict)
    injection_score: int = 0
    response_text: str = ""
    trace_steps: list[GatewayTraceStep] = Field(default_factory=list)
    audit_log: AuditLogItem
    openai_payload: dict[str, Any] = Field(default_factory=dict)

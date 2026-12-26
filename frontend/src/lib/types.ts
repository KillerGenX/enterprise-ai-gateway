export type UpstreamProviderType = "vertex" | "gemini" | "openai";
export type ModelTier = "fast" | "deep" | "economy";
export type DataResidency = "global" | "asia_southeast" | "sovereign_private";
export type RoutingStrategy = "auto" | "cost_optimized" | "latency_first" | "quality_first" | "failover_chain";
export type PiiAction = "audit_only" | "auto_redact" | "hard_block";
export type PiiEntityType = "NIK" | "NPWP" | "BANK_OR_CARD" | "EMAIL" | "PHONE_ID" | "IPV4" | "API_SECRET";
export type AuditStatus = "SUCCESS" | "CACHED" | "REDACTED" | "BLOCKED" | "FAILOVER" | "ERROR";

export const ALL_PII_ENTITIES: PiiEntityType[] = [
  "NIK",
  "NPWP",
  "BANK_OR_CARD",
  "EMAIL",
  "PHONE_ID",
  "IPV4",
  "API_SECRET",
];

export interface UpstreamSummary {
  upstream_id: string;
  label: string;
  provider: UpstreamProviderType;
  model: string;
  tier: ModelTier;
  residency: DataResidency;
  priority: number;
  enabled: boolean;
  has_secret: boolean;
  secret_masked: string;
  base_url: string;
  vertex_project_id: string;
  vertex_location: string;
  input_usd_per_1m: number;
  output_usd_per_1m: number;
  health_status: string;
  is_demo: boolean;
  created_at: string;
  updated_at: string;
}

export interface GuardrailPolicy {
  policy_id: string;
  name: string;
  description: string;
  pii_action: PiiAction;
  pii_entities: PiiEntityType[];
  injection_guard: boolean;
  injection_threshold: number;
  blocked_topics: string[];
  require_sovereign_for_pii: boolean;
  cache_enabled: boolean;
  cache_ttl_sec: number;
  updated_at: string;
}

export interface VirtualKeySummary {
  key_id: string;
  label: string;
  app_tag: string;
  key_prefix: string;
  policy_id: string;
  policy_name: string;
  routing_strategy: RoutingStrategy;
  allowed_models: string[];
  monthly_budget_idr: number;
  spend_idr: number;
  utilization_pct: number;
  rpm_limit: number;
  enabled: boolean;
  is_demo: boolean;
  raw_key_once: string;
  created_at: string;
  updated_at: string;
}

export interface GatewayTraceStep {
  step: string;
  label: string;
  status: "ok" | "warn" | "blocked" | "hit" | "failover" | "skipped";
  duration_ms: number;
  detail: string;
}

export interface AuditLogItem {
  log_id: string;
  request_id: string;
  key_id: string;
  key_label: string;
  app_tag: string;
  status: AuditStatus;
  http_status: number;
  requested_model: string;
  routed_provider: string;
  routed_model: string;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd: number;
  cost_idr: number;
  saved_idr: number;
  latency_ms: number;
  cache_hit: boolean;
  failover_used: boolean;
  pii_detected: boolean;
  pii_summary: string;
  injection_score: number;
  prompt_preview: string;
  response_preview: string;
  trace: GatewayTraceStep[];
  created_at: string;
}

export interface FinOpsOverview {
  total_requests: number;
  success_requests: number;
  cache_hits: number;
  cache_hit_rate_pct: number;
  pii_events_guarded: number;
  threats_blocked: number;
  failover_saves: number;
  total_spend_idr: number;
  total_spend_usd: number;
  total_saved_idr: number;
  savings_pct: number;
  avg_latency_ms: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  daily_series: Array<{ date: string; spend_idr: number; saved_idr: number; requests: number; blocked: number }>;
  spend_by_app: Array<{ app_tag: string; spend_idr: number; saved_idr: number; requests: number; share_pct: number }>;
  usage_by_model: Array<{ model: string; provider: string; requests: number; cost_idr: number; avg_latency_ms: number }>;
  active_keys: number;
  active_upstreams: number;
  sync_status: string;
}

export interface PlaygroundRunResponse {
  blocked: boolean;
  http_status: number;
  block_reason: string;
  original_prompt: string;
  sanitized_prompt: string;
  pii_counts: Record<string, number>;
  injection_score: number;
  response_text: string;
  trace_steps: GatewayTraceStep[];
  audit_log: AuditLogItem;
  openai_payload: Record<string, unknown>;
}

export interface ToastItem {
  id: string;
  type: "success" | "error" | "info";
  message: string;
}

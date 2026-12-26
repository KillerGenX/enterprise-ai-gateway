import type {
  AuditLogItem,
  AuditStatus,
  DataResidency,
  FinOpsOverview,
  GuardrailPolicy,
  ModelTier,
  PiiAction,
  PiiEntityType,
  PlaygroundRunResponse,
  RoutingStrategy,
  UpstreamProviderType,
  UpstreamSummary,
  VirtualKeySummary,
} from "./types";

export const API_BASE = (
  process.env.NEXT_PUBLIC_API_BASE_URL || "http://127.0.0.1:8004"
).replace(/\/$/, "");

export interface HealthResponse {
  status: string;
  app?: string;
  version?: string;
  sync_status?: string;
}

export interface UpstreamCreatePayload {
  label: string;
  provider: UpstreamProviderType;
  model: string;
  tier?: ModelTier;
  residency?: DataResidency;
  priority?: number;
  enabled?: boolean;
  api_key?: string;
  base_url?: string;
  vertex_service_account_json?: string;
  vertex_project_id?: string;
  vertex_location?: string;
  input_usd_per_1m?: number;
  output_usd_per_1m?: number;
}

export interface UpstreamModelScanPayload {
  provider: UpstreamProviderType;
  api_key?: string;
  base_url?: string;
  vertex_service_account_json?: string;
  vertex_project_id?: string;
  vertex_location?: string;
}

export interface UpstreamScanResult {
  models: string[];
  source?: string;
  warning?: string;
}

export interface UpstreamTestResult {
  ok: boolean;
  latency_ms?: number;
  health_status?: string;
  detail?: string;
  message?: string;
}

export interface SuiteImportResult {
  imported?: number;
  skipped?: number;
  message?: string;
  upstreams?: UpstreamSummary[];
}

export interface VirtualKeyCreatePayload {
  label: string;
  app_tag?: string;
  policy_id?: string;
  routing_strategy?: RoutingStrategy;
  allowed_models?: string[];
  monthly_budget_idr?: number;
  rpm_limit?: number;
}

export interface VirtualKeyUpdatePayload {
  label?: string;
  app_tag?: string;
  policy_id?: string;
  routing_strategy?: RoutingStrategy;
  allowed_models?: string[];
  monthly_budget_idr?: number;
  rpm_limit?: number;
  enabled?: boolean;
  reset_spend?: boolean;
}

export interface GuardrailPolicyPayload {
  policy_id?: string;
  name: string;
  description?: string;
  pii_action?: PiiAction;
  pii_entities?: PiiEntityType[];
  injection_guard?: boolean;
  injection_threshold?: number;
  blocked_topics?: string[];
  require_sovereign_for_pii?: boolean;
  cache_enabled?: boolean;
  cache_ttl_sec?: number;
}

export interface AuditLogFilters {
  search?: string;
  status?: AuditStatus | "" | "ALL";
  key_id?: string;
  app_tag?: string;
  pii_only?: boolean;
  limit?: number;
}

export interface PlaygroundRunPayload {
  key_id?: string;
  model?: string;
  prompt: string;
  system_prompt?: string;
  temperature?: number;
  simulate_failover?: boolean;
  bypass_cache?: boolean;
}

function buildHeaders(token?: string | null, isJson = true): HeadersInit {
  const headers: Record<string, string> = {};
  if (isJson) headers["Content-Type"] = "application/json";
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

async function req<T>(
  path: string,
  init: RequestInit = {},
  token?: string | null
): Promise<T> {
  const isForm = init.body instanceof FormData;
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      ...buildHeaders(token, !isForm),
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    const err = await res
      .json()
      .catch(() => ({ detail: `HTTP ${res.status}` }));
    const message =
      typeof err?.detail === "string"
        ? err.detail
        : `Request failed (${res.status})`;
    throw new Error(message);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return res.json();
}

export async function downloadFile(
  path: string,
  filename: string,
  token?: string | null
): Promise<void> {
  const urlPath = path.startsWith("http") ? path : `${API_BASE}${path}`;
  const res = await fetch(urlPath, {
    method: "GET",
    headers: buildHeaders(token, false),
  });
  if (!res.ok) {
    const err = await res
      .json()
      .catch(() => ({ detail: `Download failed (${res.status})` }));
    throw new Error(
      typeof err?.detail === "string" ? err.detail : "Export failed"
    );
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

export function formatIdr(n: number | null | undefined): string {
  const val = Number.isFinite(Number(n)) ? Number(n) : 0;
  return `Rp ${new Intl.NumberFormat("id-ID", {
    maximumFractionDigits: 0,
  }).format(Math.round(val))}`;
}

export function formatUsd(n: number | null | undefined): string {
  const val = Number.isFinite(Number(n)) ? Number(n) : 0;
  const abs = Math.abs(val);
  const digits = abs > 0 && abs < 0.01 ? 5 : abs < 1 ? 4 : 2;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Math.min(2, digits),
    maximumFractionDigits: digits,
  }).format(val);
}

function buildAuditQuery(filters: AuditLogFilters = {}): string {
  const params = new URLSearchParams();
  if (filters.search?.trim()) params.set("search", filters.search.trim());
  if (filters.status && filters.status !== "ALL") params.set("status", filters.status);
  if (filters.key_id?.trim()) params.set("key_id", filters.key_id.trim());
  if (filters.app_tag?.trim()) params.set("app_tag", filters.app_tag.trim());
  if (filters.pii_only) params.set("pii_only", "true");
  if (typeof filters.limit === "number") params.set("limit", String(filters.limit));
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export const api = {
  health: (): Promise<HealthResponse> => req<HealthResponse>("/api/v1/health"),

  overview: (token?: string | null): Promise<FinOpsOverview> =>
    req<FinOpsOverview>("/api/v1/overview", {}, token),

  listUpstreams: async (token?: string | null): Promise<UpstreamSummary[]> => {
    const res = await req<{ upstreams: UpstreamSummary[] } | UpstreamSummary[]>("/api/v1/upstreams", {}, token);
    return Array.isArray(res) ? res : (res.upstreams || []);
  },

  createUpstream: (
    payload: UpstreamCreatePayload,
    token?: string | null
  ): Promise<UpstreamSummary> =>
    req<UpstreamSummary>(
      "/api/v1/upstreams",
      { method: "POST", body: JSON.stringify(payload) },
      token
    ),

  deleteUpstream: (
    upstreamId: string,
    token?: string | null
  ): Promise<{ deleted?: boolean; ok?: boolean }> =>
    req<{ deleted?: boolean; ok?: boolean }>(
      `/api/v1/upstreams/${encodeURIComponent(upstreamId)}`,
      { method: "DELETE" },
      token
    ),

  scanUpstreamModels: async (
    payload: UpstreamModelScanPayload,
    token?: string | null
  ): Promise<UpstreamScanResult> => {
    const res = await req<{ models: Array<string | { id: string; label?: string; meta?: string }>; source?: string; warning?: string }>(
      "/api/v1/upstreams/scan-models",
      { method: "POST", body: JSON.stringify(payload) },
      token
    );
    const normalized = (res.models || []).map((m) => (typeof m === "string" ? m : m.id));
    return { models: normalized, source: res.source, warning: res.warning };
  },

  testUpstream: (
    upstreamId: string,
    token?: string | null
  ): Promise<UpstreamTestResult> =>
    req<UpstreamTestResult>(
      `/api/v1/upstreams/${encodeURIComponent(upstreamId)}/test`,
      { method: "POST" },
      token
    ),

  importSuiteVault: (token?: string | null): Promise<SuiteImportResult> =>
    req<SuiteImportResult>(
      "/api/v1/upstreams/import-suite-vault",
      { method: "POST" },
      token
    ),

  listKeys: async (token?: string | null): Promise<VirtualKeySummary[]> => {
    const res = await req<{ keys: VirtualKeySummary[] } | VirtualKeySummary[]>("/api/v1/keys", {}, token);
    return Array.isArray(res) ? res : (res.keys || []);
  },

  createKey: (
    payload: VirtualKeyCreatePayload,
    token?: string | null
  ): Promise<VirtualKeySummary> =>
    req<VirtualKeySummary>(
      "/api/v1/keys",
      { method: "POST", body: JSON.stringify(payload) },
      token
    ),

  updateKey: (
    keyId: string,
    payload: VirtualKeyUpdatePayload,
    token?: string | null
  ): Promise<VirtualKeySummary> =>
    req<VirtualKeySummary>(
      `/api/v1/keys/${encodeURIComponent(keyId)}`,
      { method: "PUT", body: JSON.stringify(payload) },
      token
    ),

  deleteKey: (
    keyId: string,
    token?: string | null
  ): Promise<{ deleted?: boolean; ok?: boolean }> =>
    req<{ deleted?: boolean; ok?: boolean }>(
      `/api/v1/keys/${encodeURIComponent(keyId)}`,
      { method: "DELETE" },
      token
    ),

  listPolicies: async (token?: string | null): Promise<GuardrailPolicy[]> => {
    const res = await req<{ policies: GuardrailPolicy[] } | GuardrailPolicy[]>("/api/v1/policies", {}, token);
    return Array.isArray(res) ? res : (res.policies || []);
  },

  savePolicy: (
    payload: GuardrailPolicyPayload,
    token?: string | null
  ): Promise<GuardrailPolicy> =>
    req<GuardrailPolicy>(
      "/api/v1/policies",
      { method: "POST", body: JSON.stringify(payload) },
      token
    ),

  updatePolicy: (
    policyId: string,
    payload: Partial<GuardrailPolicyPayload>,
    token?: string | null
  ): Promise<GuardrailPolicy> =>
    req<GuardrailPolicy>(
      `/api/v1/policies/${encodeURIComponent(policyId)}`,
      { method: "PUT", body: JSON.stringify(payload) },
      token
    ),

  deletePolicy: (
    policyId: string,
    token?: string | null
  ): Promise<{ deleted?: boolean; ok?: boolean }> =>
    req<{ deleted?: boolean; ok?: boolean }>(
      `/api/v1/policies/${encodeURIComponent(policyId)}`,
      { method: "DELETE" },
      token
    ),

  listAuditLogs: async (
    filters: AuditLogFilters = {},
    token?: string | null
  ): Promise<AuditLogItem[]> => {
    const res = await req<{ logs: AuditLogItem[] } | AuditLogItem[]>(
      `/api/v1/audit-logs${buildAuditQuery(filters)}`,
      {},
      token
    );
    return Array.isArray(res) ? res : (res.logs || []);
  },

  runPlayground: (
    payload: PlaygroundRunPayload,
    token?: string | null
  ): Promise<PlaygroundRunResponse> =>
    req<PlaygroundRunResponse>(
      "/api/v1/playground/run",
      { method: "POST", body: JSON.stringify(payload) },
      token
    ),

  downloadFile,
};

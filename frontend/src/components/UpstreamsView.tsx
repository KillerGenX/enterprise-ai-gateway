"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  Server,
  Plus,
  DownloadCloud,
  Activity,
  Trash2,
  Loader2,
  Upload,
  Search,
  Eye,
  EyeOff,
  CheckCircle2,
  XCircle,
  Globe,
} from "lucide-react";
import type {
  DataResidency,
  ModelTier,
  UpstreamProviderType,
  UpstreamSummary,
} from "@/lib/types";
import {
  ConfirmButton,
  SegmentedControl,
  SlideOverDrawer,
  StyledSelect,
} from "@/components/ui/MotionPrimitives";

export interface UpstreamsViewProps {
  upstreams: UpstreamSummary[];
  onCreate: (payload: Record<string, unknown>) => Promise<void>;
  onDelete: (upstreamId: string) => Promise<void>;
  onTest: (
    upstreamId: string
  ) => Promise<{ ok: boolean; latency_ms: number; detail: string }>;
  onScan: (
    payload: Record<string, unknown>
  ) => Promise<{ models: Array<{ id: string; label: string; meta: string }> }>;
  onImportSuite: () => Promise<void>;
  notify: (type: "success" | "error" | "info", msg: string) => void;
}

const PROVIDER_LABELS: Record<UpstreamProviderType, string> = {
  vertex: "Vertex AI",
  gemini: "Gemini",
  openai: "OpenAI-Compatible",
};

const TIER_OPTIONS: Array<{ value: ModelTier; label: string }> = [
  { value: "deep", label: "Deep (reasoning)" },
  { value: "fast", label: "Fast (low latency)" },
  { value: "economy", label: "Economy (lowest cost)" },
];

const TIER_LABELS: Record<ModelTier, string> = {
  deep: "Deep",
  fast: "Fast",
  economy: "Economy",
};

const RESIDENCY_OPTIONS: Array<{ value: DataResidency; label: string }> = [
  { value: "global", label: "Global" },
  { value: "asia_southeast", label: "Asia Southeast (SEA)" },
  { value: "sovereign_private", label: "Sovereign Private" },
];

const RESIDENCY_LABELS: Record<DataResidency, string> = {
  global: "Global",
  asia_southeast: "SEA",
  sovereign_private: "Sovereign",
};

const VERTEX_LOCATIONS = [
  { value: "global", label: "global" },
  { value: "asia-southeast1", label: "asia-southeast1 (Singapore)" },
  { value: "asia-southeast2", label: "asia-southeast2 (Jakarta)" },
  { value: "us-central1", label: "us-central1" },
  { value: "europe-west4", label: "europe-west4" },
];

type TestResultState = {
  ok: boolean;
  latency_ms: number;
  detail: string;
};

export default function UpstreamsView({
  upstreams,
  onCreate,
  onDelete,
  onTest,
  onScan,
  onImportSuite,
  notify,
}: UpstreamsViewProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestResultState>>({});
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Add Upstream Form
  const [provider, setProvider] = useState<UpstreamProviderType>("vertex");
  const [label, setLabel] = useState("");
  const [model, setModel] = useState("");
  const [tier, setTier] = useState<ModelTier>("deep");
  const [residency, setResidency] = useState<DataResidency>("asia_southeast");
  const [priority, setPriority] = useState(10);
  const [apiKey, setApiKey] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [vertexJson, setVertexJson] = useState("");
  const [vertexFileName, setVertexFileName] = useState("");
  const [vertexProjectId, setVertexProjectId] = useState("");
  const [vertexLocation, setVertexLocation] = useState("global");
  const [inputUsd, setInputUsd] = useState(0);
  const [outputUsd, setOutputUsd] = useState(0);
  const [scanning, setScanning] = useState(false);
  const [scannedModels, setScannedModels] = useState<
    Array<{ id: string; label: string; meta: string }>
  >([]);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const sortedUpstreams = useMemo(
    () =>
      [...upstreams].sort(
        (a, b) => a.priority - b.priority || a.label.localeCompare(b.label)
      ),
    [upstreams]
  );

  const stats = useMemo(() => {
    const active = upstreams.filter((u) => u.enabled).length;
    const sovereign = upstreams.filter(
      (u) => u.residency === "asia_southeast" || u.residency === "sovereign_private"
    ).length;
    return { active, sovereign };
  }, [upstreams]);

  const openAddDrawer = () => {
    const nextPriority =
      sortedUpstreams.length > 0
        ? Math.min(99, sortedUpstreams[sortedUpstreams.length - 1].priority + 10)
        : 10;
    setProvider("vertex");
    setLabel("");
    setModel("");
    setTier("deep");
    setResidency("asia_southeast");
    setPriority(nextPriority);
    setApiKey("");
    setShowSecret(false);
    setBaseUrl("https://api.openai.com/v1");
    setVertexJson("");
    setVertexFileName("");
    setVertexProjectId("");
    setVertexLocation("global");
    setInputUsd(0);
    setOutputUsd(0);
    setScannedModels([]);
    setDrawerOpen(true);
  };

  const handleImportSuite = async () => {
    setImporting(true);
    try {
      await onImportSuite();
      notify("success", "Imported upstream credentials from Suite Vault.");
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to import from Suite Vault."
      );
    } finally {
      setImporting(false);
    }
  };

  const handleTest = async (u: UpstreamSummary) => {
    setTestingId(u.upstream_id);
    try {
      const result = await onTest(u.upstream_id);
      setTestResults((prev) => ({ ...prev, [u.upstream_id]: result }));
      if (result.ok) {
        notify("success", `${u.label} responded in ${result.latency_ms} ms.`);
      } else {
        notify("error", `${u.label} check failed: ${result.detail}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Connection test failed.";
      setTestResults((prev) => ({
        ...prev,
        [u.upstream_id]: { ok: false, latency_ms: 0, detail: msg },
      }));
      notify("error", msg);
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (u: UpstreamSummary) => {
    setDeletingId(u.upstream_id);
    try {
      await onDelete(u.upstream_id);
      notify("success", `Removed upstream "${u.label}".`);
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to delete upstream."
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleJsonUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      setVertexJson(text);
      setVertexFileName(file.name);
      if (typeof parsed.project_id === "string" && parsed.project_id) {
        setVertexProjectId(parsed.project_id);
      }
      notify("info", `Loaded service account JSON (${file.name}).`);
    } catch {
      notify("error", "Invalid JSON file. Upload a valid GCP service account key.");
    }
  };

  const handleScanModels = async () => {
    setScanning(true);
    try {
      const res = await onScan({
        provider,
        api_key: apiKey.trim(),
        base_url: baseUrl.trim() || "https://api.openai.com/v1",
        vertex_service_account_json: vertexJson.trim(),
        vertex_project_id: vertexProjectId.trim(),
        vertex_location: vertexLocation,
      });
      const list = res?.models || [];
      setScannedModels(list);
      if (list.length > 0 && !model) {
        setModel(list[0].id);
      }
      notify(
        list.length > 0 ? "success" : "info",
        list.length > 0
          ? `Discovered ${list.length} available models.`
          : "No models returned. Enter the model ID manually."
      );
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Model scan failed."
      );
    } finally {
      setScanning(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (label.trim().length < 2) {
      notify("error", "Enter an upstream label (at least 2 characters).");
      return;
    }
    if (model.trim().length < 2) {
      notify("error", "Select or enter a target model ID.");
      return;
    }
    setSaving(true);
    try {
      await onCreate({
        label: label.trim(),
        provider,
        model: model.trim(),
        tier,
        residency,
        priority: Math.min(99, Math.max(1, Math.round(Number(priority) || 10))),
        enabled: true,
        api_key: provider === "vertex" ? "" : apiKey.trim(),
        base_url:
          provider === "openai"
            ? baseUrl.trim() || "https://api.openai.com/v1"
            : "",
        vertex_service_account_json: provider === "vertex" ? vertexJson.trim() : "",
        vertex_project_id: provider === "vertex" ? vertexProjectId.trim() : "",
        vertex_location: provider === "vertex" ? vertexLocation : "",
        input_usd_per_1m: Math.max(0, Number(inputUsd) || 0),
        output_usd_per_1m: Math.max(0, Number(outputUsd) || 0),
      });
      setDrawerOpen(false);
      notify("success", `Upstream "${label.trim()}" added to the routing pool.`);
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to save upstream."
      );
    } finally {
      setSaving(false);
    }
  };

  const scannedSelectOptions = useMemo(
    () =>
      scannedModels.map((m) => ({
        value: m.id,
        label: m.meta ? `${m.label || m.id} (${m.meta})` : m.label || m.id,
      })),
    [scannedModels]
  );

  const getRoleLabel = (idx: number) => {
    if (idx === 0) return "Primary";
    if (idx === 1) return "Failover";
    return "Fallback";
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)]">
            Upstream Model Pool
          </h1>
          <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
            Priority-ordered LLM providers with automatic failover, residency tagging, and live health checks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={importing}
            onClick={() => void handleImportSuite()}
            className="btn-secondary inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            {importing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <DownloadCloud className="h-4 w-4" />
            )}
            Import from Suite Vault
          </button>
          <button
            type="button"
            onClick={openAddDrawer}
            className="btn-primary inline-flex items-center gap-1.5"
          >
            <Plus className="h-4 w-4" />
            Add upstream
          </button>
        </div>
      </div>

      {/* Inline Pool Summary */}
      <div className="surface-card grid grid-cols-3 divide-x divide-[var(--border-hairline)]">
        <div className="px-4 py-3.5">
          <div className="text-[12px] text-[var(--text-muted)]">Active endpoints</div>
          <div className="mt-1 text-[20px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {stats.active}
            <span className="ml-1.5 text-[12.5px] font-normal text-[var(--text-muted)]">
              / {upstreams.length}
            </span>
          </div>
        </div>
        <div className="px-4 py-3.5">
          <div className="text-[12px] text-[var(--text-muted)]">Primary provider</div>
          <div className="mt-1 text-[15px] font-semibold text-[var(--text-primary)] truncate">
            {sortedUpstreams[0]?.model || "None configured"}
          </div>
        </div>
        <div className="px-4 py-3.5">
          <div className="text-[12px] text-[var(--text-muted)] whitespace-nowrap">Sovereign / SEA ready</div>
          <div className="mt-1 text-[20px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {stats.sovereign}
          </div>
        </div>
      </div>

      {/* Priority-ordered Upstream List */}
      <div className="surface-card overflow-hidden">
        {sortedUpstreams.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--text-muted)]">
              <Server className="h-5 w-5" />
            </div>
            <p className="mt-3 text-[14px] font-medium text-[var(--text-primary)]">
              No upstreams connected
            </p>
            <p className="mt-1 text-[12.5px] text-[var(--text-muted)]">
              Import credentials from Apps #1–#3 or add a Vertex AI, Gemini, or OpenAI-compatible endpoint.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-hairline)]">
            {sortedUpstreams.map((u, idx) => {
              const testRes = testResults[u.upstream_id];
              const isTesting = testingId === u.upstream_id;
              const isDeleting = deletingId === u.upstream_id;
              const role = getRoleLabel(idx);
              const isSovereign =
                u.residency === "asia_southeast" ||
                u.residency === "sovereign_private";
              const healthLower = (u.health_status || "ready").toLowerCase();
              const healthColor = !u.enabled
                ? "var(--text-muted)"
                : testRes
                ? testRes.ok
                  ? "var(--accent)"
                  : "#E11D48"
                : healthLower.includes("err") || healthLower.includes("fail") || healthLower.includes("down")
                ? "#E11D48"
                : healthLower.includes("warn") || healthLower.includes("degrad")
                ? "#D97706"
                : "var(--accent)";

              return (
                <div
                  key={u.upstream_id}
                  className={`px-5 py-4 transition-colors hover:bg-[var(--bg-subtle)]/40 ${
                    u.enabled ? "" : "opacity-60"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    {/* Left details */}
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                            idx === 0
                              ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                              : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                          }`}
                        >
                          #{u.priority} {role}
                        </span>
                        <span
                          className="h-2 w-2 rounded-full shrink-0"
                          style={{ backgroundColor: healthColor }}
                          title={`Health: ${testRes ? (testRes.ok ? "ok" : "error") : u.health_status}`}
                        />
                        <span className="text-[14px] font-semibold text-[var(--text-primary)] truncate">
                          {u.label}
                        </span>
                        <span className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                          {PROVIDER_LABELS[u.provider] || u.provider}
                        </span>
                        {u.is_demo && (
                          <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                            Demo
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-[var(--text-secondary)]">
                        <code className="font-mono text-[12px] text-[var(--text-primary)]">
                          {u.model}
                        </code>
                        <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] font-medium">
                          {TIER_LABELS[u.tier] || u.tier}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
                            isSovereign
                              ? "bg-[var(--accent-soft)] text-[var(--accent-strong)]"
                              : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                          }`}
                        >
                          <Globe className="h-3 w-3" />
                          {RESIDENCY_LABELS[u.residency] || u.residency}
                        </span>
                        <span className="font-mono text-[11.5px] text-[var(--text-muted)]">
                          {u.has_secret
                            ? u.secret_masked || "Configured"
                            : "No secret stored"}
                        </span>
                        <span className="font-mono text-[11.5px] text-[var(--text-muted)] tabular-nums">
                          ${u.input_usd_per_1m.toFixed(2)} / ${u.output_usd_per_1m.toFixed(2)} per 1M
                        </span>
                      </div>

                      {testRes && (
                        <div
                          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-medium ${
                            testRes.ok
                              ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                              : "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                          }`}
                        >
                          {testRes.ok ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span className="tabular-nums">
                            {testRes.ok
                              ? `Healthy · ${testRes.latency_ms} ms`
                              : `Failed`}
                          </span>
                          {testRes.detail && (
                            <span className="opacity-85 truncate max-w-[360px]">
                              — {testRes.detail}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Right actions */}
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isTesting || isDeleting}
                        onClick={() => void handleTest(u)}
                        className="btn-secondary inline-flex h-8 items-center gap-1.5 px-3 py-0 text-[12px] disabled:opacity-50"
                      >
                        {isTesting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Activity className="h-3.5 w-3.5" />
                        )}
                        Test
                      </button>
                      <ConfirmButton
                        disabled={isDeleting}
                        confirmLabel="Remove?"
                        title="Remove upstream"
                        onConfirm={() => handleDelete(u)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-500/35 disabled:opacity-50 cursor-pointer transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </ConfirmButton>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Add Upstream Drawer */}
      <SlideOverDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Add upstream model"
        subtitle="Connect a Vertex AI, Gemini, or OpenAI-compatible provider into the failover chain."
        widthClass="max-w-[500px]"
        footer={
          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="btn-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="add-upstream-form"
              disabled={saving}
              className="btn-primary inline-flex items-center gap-2 disabled:opacity-60"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save upstream
            </button>
          </div>
        }
      >
        <form id="add-upstream-form" onSubmit={handleCreate} className="space-y-5">
          <div>
            <label className="block text-[12.5px] font-medium text-[var(--text-primary)] mb-2">
              Provider
            </label>
            <SegmentedControl<UpstreamProviderType>
              layoutGroup="upstream-provider-seg"
              size="sm"
              className="w-full justify-between"
              value={provider}
              onChange={(next) => {
                setProvider(next);
                setScannedModels([]);
              }}
              options={[
                { id: "vertex", label: "Vertex AI" },
                { id: "gemini", label: "Gemini" },
                { id: "openai", label: "OpenAI-Compatible" },
              ]}
            />
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[var(--text-primary)]">
              Upstream label
            </label>
            <input
              type="text"
              required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={
                provider === "vertex"
                  ? "e.g. Vertex Singapore Primary"
                  : provider === "gemini"
                  ? "e.g. Gemini Flash Failover"
                  : "e.g. Sovereign OpenAI Gateway"
              }
              className="input-field mt-1.5 w-full"
            />
          </div>

          {/* Vertex AI Fields */}
          {provider === "vertex" && (
            <div className="space-y-3.5">
              <div>
                <label className="block text-[12.5px] font-medium text-[var(--text-primary)]">
                  Service Account JSON
                </label>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => void handleJsonUpload(e.target.files?.[0])}
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="mt-1.5 w-full flex items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)]/60 px-4 py-3 text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                >
                  <Upload className="h-4 w-4" />
                  {vertexFileName
                    ? `Loaded: ${vertexFileName}`
                    : "Upload service account .json key"}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                    GCP project ID
                  </label>
                  <input
                    type="text"
                    value={vertexProjectId}
                    onChange={(e) => setVertexProjectId(e.target.value)}
                    placeholder="Auto-filled from JSON"
                    className="input-field mt-1 w-full font-mono text-[12px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                    Location
                  </label>
                  <StyledSelect
                    ariaLabel="Vertex location"
                    value={vertexLocation}
                    onChange={setVertexLocation}
                    options={VERTEX_LOCATIONS}
                  />
                </div>
              </div>
            </div>
          )}

          {/* OpenAI-compatible Base URL */}
          {provider === "openai" && (
            <div>
              <label className="block text-[12.5px] font-medium text-[var(--text-primary)]">
                Base URL
              </label>
              <input
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
                className="input-field mt-1.5 w-full font-mono text-[12px]"
              />
            </div>
          )}

          {/* API Key for Gemini / OpenAI */}
          {provider !== "vertex" && (
            <div>
              <label className="block text-[12.5px] font-medium text-[var(--text-primary)]">
                API key
              </label>
              <div className="relative mt-1.5">
                <input
                  type={showSecret ? "text" : "password"}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={
                    provider === "gemini" ? "AIza..." : "sk-..."
                  }
                  className="input-field w-full pr-10 font-mono text-[12px]"
                />
                <button
                  type="button"
                  onClick={() => setShowSecret((s) => !s)}
                  aria-label={showSecret ? "Hide API key" : "Show API key"}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {showSecret ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Scan Models + Model Selection */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[12.5px] font-medium text-[var(--text-primary)]">
                Target model
              </label>
              <button
                type="button"
                disabled={scanning}
                onClick={() => void handleScanModels()}
                className="btn-secondary inline-flex items-center gap-1.5 py-1 px-2.5 text-[11.5px] disabled:opacity-60"
              >
                {scanning ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Search className="h-3 w-3" />
                )}
                Scan models
              </button>
            </div>

            {scannedSelectOptions.length > 0 && (
              <StyledSelect
                ariaLabel="Scanned models"
                value={model}
                onChange={setModel}
                placeholder="Choose a discovered model..."
                options={scannedSelectOptions}
              />
            )}

            <input
              type="text"
              required
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="e.g. gemini-2.5-pro or gpt-4.1"
              className="input-field w-full font-mono text-[12px]"
            />
          </div>

          {/* Tier / Residency / Priority */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Tier
              </label>
              <StyledSelect
                ariaLabel="Model tier"
                value={tier}
                onChange={(v) => setTier(v as ModelTier)}
                options={TIER_OPTIONS}
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Residency
              </label>
              <StyledSelect
                ariaLabel="Data residency"
                value={residency}
                onChange={(v) => setResidency(v as DataResidency)}
                options={RESIDENCY_OPTIONS}
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                Priority (1–99)
              </label>
              <input
                type="number"
                min={1}
                max={99}
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
                className="input-field mt-1 w-full font-mono tabular-nums"
              />
            </div>
          </div>

          {/* USD Pricing per 1M */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                Input USD / 1M tokens
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={inputUsd}
                onChange={(e) => setInputUsd(Number(e.target.value))}
                className="input-field mt-1 w-full font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                Output USD / 1M tokens
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={outputUsd}
                onChange={(e) => setOutputUsd(Number(e.target.value))}
                className="input-field mt-1 w-full font-mono tabular-nums"
              />
            </div>
          </div>
        </form>
      </SlideOverDrawer>
    </div>
  );
}

"use client";

import React, { useMemo, useState } from "react";
import {
  ScrollText,
  Download,
  Search,
  Copy,
  Check,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Sparkles,
  Loader2,
} from "lucide-react";
import type {
  AuditLogItem,
  AuditStatus,
  VirtualKeySummary,
} from "@/lib/types";
import { formatIdr } from "@/lib/api";
import {
  SegmentedControl,
  SlideOverDrawer,
  StyledSelect,
} from "@/components/ui/MotionPrimitives";

export interface AuditLogsViewProps {
  logs: AuditLogItem[];
  keysList: VirtualKeySummary[];
  onFilter: (filters: {
    app_tag?: string;
    status?: string;
    pii_only?: boolean;
    blocked_only?: boolean;
    search?: string;
  }) => Promise<void>;
  onDownloadCsv: () => void;
  notify: (type: "success" | "error" | "info", msg: string) => void;
}

type StatusFilter =
  | "ALL"
  | "SUCCESS"
  | "CACHED"
  | "REDACTED"
  | "BLOCKED"
  | "FAILOVER";

type SnippetTab = "suite" | "python" | "curl" | "langchain";

const STATUS_DOT: Record<AuditStatus, string> = {
  SUCCESS: "var(--accent)",
  CACHED: "var(--accent)",
  REDACTED: "#D97706",
  FAILOVER: "#D97706",
  BLOCKED: "#E11D48",
  ERROR: "#E11D48",
};

const TRACE_DOT: Record<string, string> = {
  ok: "var(--accent)",
  hit: "var(--accent)",
  warn: "#D97706",
  failover: "#D97706",
  blocked: "#E11D48",
  skipped: "var(--text-muted)",
};

function formatTime(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export default function AuditLogsView({
  logs,
  keysList,
  onFilter,
  onDownloadCsv,
  notify,
}: AuditLogsViewProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [appFilter, setAppFilter] = useState<string>("__all__");
  const [searchText, setSearchText] = useState("");
  const [piiOnly, setPiiOnly] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [selectedLog, setSelectedLog] = useState<AuditLogItem | null>(null);

  // Integration snippets
  const [snippetTab, setSnippetTab] = useState<SnippetTab>("suite");
  const [selectedSnippetKeyId, setSelectedSnippetKeyId] = useState<string>(
    () => keysList[0]?.key_id || "__placeholder__"
  );
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const appOptions = useMemo(() => {
    const tags = new Set<string>();
    keysList.forEach((k) => {
      if (k.app_tag) tags.add(k.app_tag);
    });
    logs.forEach((l) => {
      if (l.app_tag) tags.add(l.app_tag);
    });
    return [
      { value: "__all__", label: "All applications" },
      ...Array.from(tags)
        .sort((a, b) => a.localeCompare(b))
        .map((t) => ({ value: t, label: t })),
    ];
  }, [keysList, logs]);

  const applyFilters = async (next: {
    status?: StatusFilter;
    app?: string;
    search?: string;
    pii?: boolean;
  }) => {
    const st = next.status ?? statusFilter;
    const app = next.app ?? appFilter;
    const q = next.search ?? searchText;
    const pii = next.pii ?? piiOnly;

    setFiltering(true);
    try {
      await onFilter({
        app_tag: app === "__all__" ? undefined : app,
        status: st === "ALL" ? undefined : st,
        pii_only: pii ? true : undefined,
        blocked_only: st === "BLOCKED" ? true : undefined,
        search: q.trim() || undefined,
      });
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to filter audit logs."
      );
    } finally {
      setFiltering(false);
    }
  };

  const snippetKeyOptions = useMemo(() => {
    if (keysList.length === 0) {
      return [{ value: "__placeholder__", label: "egw_live_your_key" }];
    }
    return keysList.map((k) => ({
      value: k.key_id,
      label: `${k.label} (${k.key_prefix}...)`,
    }));
  }, [keysList]);

  const effectiveSnippetKeyId =
    selectedSnippetKeyId !== "__placeholder__" &&
    keysList.some((k) => k.key_id === selectedSnippetKeyId)
      ? selectedSnippetKeyId
      : keysList[0]?.key_id || "__placeholder__";

  const activeSnippetKey = useMemo(() => {
    const found = keysList.find((k) => k.key_id === effectiveSnippetKeyId) || keysList[0];
    return found ? `${found.key_prefix}••••••••` : "egw_live_your_virtual_key";
  }, [keysList, effectiveSnippetKeyId]);

  const snippetCode = useMemo(() => {
    const key = activeSnippetKey;
    const base = "http://127.0.0.1:8004/v1";
    if (snippetTab === "suite") {
      return `# Enterprise AI Suite — App #1 (RFP), App #2 (Strategy), App #3 (Deck)
# Open Settings > OpenAI-Compatible Endpoint and paste:
Base URL : ${base}
API Key  : ${key}
Model    : gateway-auto   # or gateway-fast / gateway-deep / gateway-cost

# Every prompt is now protected by UU PDP guardrails,
# semantic caching, automatic failover, and Rupiah FinOps.`;
    }
    if (snippetTab === "python") {
      return `from openai import OpenAI

client = OpenAI(
    base_url="${base}",
    api_key="${key}",
)

resp = client.chat.completions.create(
    model="gateway-auto",
    messages=[
        {"role": "system", "content": "You are a concise enterprise analyst."},
        {"role": "user", "content": "Summarize our Q4 SLA posture."},
    ],
    temperature=0.2,
)
print(resp.choices[0].message.content)`;
    }
    if (snippetTab === "curl") {
      return `curl ${base}/chat/completions \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gateway-auto",
    "messages": [
      { "role": "user", "content": "Draft a 3-line executive brief." }
    ],
    "temperature": 0.2
  }'`;
    }
    return `from langchain_openai import ChatOpenAI

llm = ChatOpenAI(
    base_url="${base}",
    api_key="${key}",
    model="gateway-deep",
    temperature=0.2,
)

result = llm.invoke("Review this contract clause for UU PDP exposure.")
print(result.content)`;
  }, [snippetTab, activeSnippetKey]);

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippetCode);
      setCopiedSnippet(true);
      notify("success", "Integration snippet copied.");
      window.setTimeout(() => setCopiedSnippet(false), 2000);
    } catch {
      notify("error", "Clipboard access denied.");
    }
  };

  const handleCopyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPrompt(true);
      notify("success", "Copied to clipboard.");
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      notify("error", "Clipboard access denied.");
    }
  };

  const maxTraceMs = useMemo(() => {
    if (!selectedLog?.trace?.length) return 1;
    return Math.max(...selectedLog.trace.map((t) => t.duration_ms || 0), 1);
  }, [selectedLog]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)]">
            Immutable Audit Ledger
          </h1>
          <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
            Inspect every request trace, PII redaction event, routing decision, and Rupiah cost record.
          </p>
        </div>
        <button
          type="button"
          onClick={onDownloadCsv}
          className="btn-secondary inline-flex items-center gap-1.5 shrink-0"
        >
          <Download className="h-4 w-4" />
          Export CSV
        </button>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="overflow-x-auto max-w-full">
          <SegmentedControl<StatusFilter>
            layoutGroup="audit-status-filter"
            size="sm"
            value={statusFilter}
            onChange={(next) => {
              setStatusFilter(next);
              void applyFilters({ status: next });
            }}
            options={[
              { id: "ALL", label: "All" },
              { id: "SUCCESS", label: "Success" },
              { id: "CACHED", label: "Cached" },
              { id: "REDACTED", label: "Redacted" },
              { id: "BLOCKED", label: "Blocked" },
              { id: "FAILOVER", label: "Failover" },
            ]}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={piiOnly}
            onClick={() => {
              const next = !piiOnly;
              setPiiOnly(next);
              void applyFilters({ pii: next });
            }}
            className={`inline-flex h-[34px] items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium cursor-pointer transition-colors ${
              piiOnly
                ? "bg-[var(--text-primary)] text-[var(--bg-surface)] border-[var(--text-primary)]"
                : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-hairline)] hover:border-[var(--border-strong)]"
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            PII only
          </button>

          <div className="w-[172px]">
            <StyledSelect
              ariaLabel="Filter by application"
              value={appFilter}
              onChange={(next) => {
                setAppFilter(next);
                void applyFilters({ app: next });
              }}
              options={appOptions}
            />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void applyFilters({ search: searchText });
            }}
            className="relative w-full sm:w-[220px]"
          >
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search model or prompt..."
              className="input-field w-full pl-8 pr-8 py-1.5 text-[12.5px]"
            />
            {filtering && (
              <Loader2 className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 animate-spin text-[var(--text-muted)]" />
            )}
          </form>
        </div>
      </div>

      {/* Audit Ledger Table */}
      <div className="surface-card overflow-hidden">
        {logs.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--text-muted)]">
              <ScrollText className="h-5 w-5" />
            </div>
            <p className="mt-3 text-[14px] font-medium text-[var(--text-primary)]">
              No audit records match these filters
            </p>
            <p className="mt-1 text-[12.5px] text-[var(--text-muted)]">
              Run a request in the Playground or broaden your status and application filters.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/55 text-[11.5px] font-medium text-[var(--text-muted)]">
                  <th className="py-2.5 pl-4 pr-3 font-medium whitespace-nowrap">Time</th>
                  <th className="py-2.5 px-3 font-medium">App / Key</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium">Routed Model</th>
                  <th className="py-2.5 px-3 font-medium">PII / Guard</th>
                  <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Latency</th>
                  <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Cost (Rp)</th>
                  <th className="py-2.5 pl-3 pr-4 font-medium text-right whitespace-nowrap">Saved (Rp)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] text-[12.5px]">
                {logs.map((log) => (
                  <tr
                    key={log.log_id}
                    onClick={() => setSelectedLog(log)}
                    className="cursor-pointer transition-colors hover:bg-[var(--bg-subtle)]/55"
                  >
                    <td className="py-3 pl-4 pr-3 whitespace-nowrap font-mono text-[11.5px] text-[var(--text-muted)] tabular-nums">
                      {formatTime(log.created_at)}
                    </td>

                    <td className="py-3 px-3 min-w-[140px]">
                      <div className="font-medium text-[var(--text-primary)] truncate max-w-[180px]">
                        {log.app_tag}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] truncate max-w-[180px]">
                        {log.key_label || log.request_id.slice(0, 12)}
                      </div>
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)]">
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{
                            backgroundColor:
                              STATUS_DOT[log.status] || "var(--text-muted)",
                          }}
                        />
                        {log.status}
                      </span>
                    </td>

                    <td className="py-3 px-3 min-w-[150px]">
                      <div className="font-mono text-[11.5px] text-[var(--text-primary)] truncate max-w-[200px]">
                        {log.routed_model || log.requested_model || "—"}
                      </div>
                      {log.routed_provider && (
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {log.routed_provider}
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap">
                      {log.pii_detected ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-[var(--status-warn-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-warn)]">
                          <ShieldAlert className="h-3 w-3 shrink-0" />
                          <span className="truncate max-w-[130px]">
                            {log.pii_summary || "PII detected"}
                          </span>
                        </span>
                      ) : log.injection_score >= 45 ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-[var(--status-danger-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-danger)] tabular-nums">
                          Inj {log.injection_score}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-muted)]">
                          <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                          Clean
                        </span>
                      )}
                    </td>

                    <td className="py-3 px-3 text-right whitespace-nowrap font-mono text-[12px] text-[var(--text-secondary)] tabular-nums">
                      {log.latency_ms} ms
                    </td>

                    <td className="py-3 px-3 text-right whitespace-nowrap font-mono text-[12px] font-medium text-[var(--text-primary)] tabular-nums">
                      {formatIdr(log.cost_idr)}
                    </td>

                    <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap font-mono text-[12px] tabular-nums">
                      {log.saved_idr > 0 ? (
                        <span className="text-[var(--accent-strong)] font-medium">
                          {formatIdr(log.saved_idr)}
                        </span>
                      ) : (
                        <span className="text-[var(--text-muted)]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Connect Any App Integration Card */}
      <div className="surface-card overflow-hidden">
        <div className="p-5 flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)]">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-subtle)] text-[var(--text-primary)]">
              <Terminal className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                Connect any app
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Drop-in OpenAI-compatible proxy at{" "}
                <code className="font-mono text-[11.5px] text-[var(--text-primary)]">
                  http://127.0.0.1:8004/v1
                </code>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="w-[230px]">
              <StyledSelect
                ariaLabel="Virtual key for snippet"
                value={effectiveSnippetKeyId}
                onChange={setSelectedSnippetKeyId}
                options={snippetKeyOptions}
              />
            </div>
            <button
              type="button"
              onClick={() => void handleCopySnippet()}
              className="btn-secondary inline-flex items-center gap-1.5 shrink-0"
            >
              {copiedSnippet ? (
                <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copiedSnippet ? "Copied" : "Copy"}
            </button>
          </div>
        </div>

        <div className="px-5 pt-3.5 pb-2 overflow-x-auto">
          <SegmentedControl<SnippetTab>
            layoutGroup="connect-snippet-tab"
            size="sm"
            value={snippetTab}
            onChange={setSnippetTab}
            options={[
              {
                id: "suite",
                label: "App #1–#3 Suite",
                icon: <Sparkles className="h-3.5 w-3.5" />,
              },
              { id: "python", label: "Python SDK" },
              { id: "curl", label: "cURL" },
              { id: "langchain", label: "LangChain" },
            ]}
          />
        </div>

        <div className="p-5 pt-2.5">
          <pre className="overflow-x-auto rounded-xl bg-[var(--bg-subtle)] p-4 font-mono text-[12px] leading-relaxed text-[var(--text-primary)]">
            <code>{snippetCode}</code>
          </pre>
        </div>
      </div>

      {/* Request Inspector SlideOverDrawer */}
      <SlideOverDrawer
        open={Boolean(selectedLog)}
        onClose={() => setSelectedLog(null)}
        title={selectedLog ? `Request ${selectedLog.request_id.slice(0, 14)}` : "Request inspector"}
        subtitle={
          selectedLog
            ? `${selectedLog.app_tag} · ${formatTime(selectedLog.created_at)}`
            : undefined
        }
        widthClass="max-w-[560px]"
      >
        {selectedLog && (
          <div className="space-y-5">
            {/* Status & Routing Summary */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--text-primary)]">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{
                    backgroundColor:
                      STATUS_DOT[selectedLog.status] || "var(--text-muted)",
                  }}
                />
                {selectedLog.status}
              </span>
              <span className="rounded-md bg-[var(--bg-subtle)] px-2 py-1 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                HTTP {selectedLog.http_status}
              </span>
              <span className="rounded-md bg-[var(--bg-subtle)] px-2 py-1 font-mono text-[11px] text-[var(--text-secondary)]">
                {selectedLog.routed_provider || "gateway"} /{" "}
                {selectedLog.routed_model || selectedLog.requested_model}
              </span>
              {selectedLog.cache_hit && (
                <span className="rounded-md bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-medium text-[var(--accent-strong)]">
                  Cache hit
                </span>
              )}
              {selectedLog.failover_used && (
                <span className="rounded-md bg-[var(--status-warn-bg)] px-2 py-1 text-[11px] font-medium text-[var(--status-warn)]">
                  Failover used
                </span>
              )}
            </div>

            {/* Key Metric Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5">
                <div className="text-[11px] text-[var(--text-muted)]">Latency</div>
                <div className="mt-0.5 font-mono text-[14px] font-semibold text-[var(--text-primary)] tabular-nums">
                  {selectedLog.latency_ms} ms
                </div>
              </div>
              <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5">
                <div className="text-[11px] text-[var(--text-muted)]">Tokens</div>
                <div className="mt-0.5 font-mono text-[14px] font-semibold text-[var(--text-primary)] tabular-nums">
                  {selectedLog.prompt_tokens + selectedLog.completion_tokens}
                </div>
                <div className="font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                  {selectedLog.prompt_tokens} in · {selectedLog.completion_tokens} out
                </div>
              </div>
              <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5">
                <div className="text-[11px] text-[var(--text-muted)]">Cost</div>
                <div className="mt-0.5 font-mono text-[14px] font-semibold text-[var(--text-primary)] tabular-nums">
                  {formatIdr(selectedLog.cost_idr)}
                </div>
                <div className="font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                  ${selectedLog.cost_usd.toFixed(5)}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5">
                <div className="text-[11px] text-[var(--text-muted)]">Saved</div>
                <div className="mt-0.5 font-mono text-[14px] font-semibold text-[var(--accent-strong)] tabular-nums">
                  {formatIdr(selectedLog.saved_idr)}
                </div>
              </div>
            </div>

            {/* PII & Injection Score */}
            <div className="rounded-xl bg-[var(--bg-subtle)] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="font-semibold text-[var(--text-primary)]">
                  UU PDP & injection posture
                </span>
                <span className="font-mono font-medium text-[var(--text-secondary)] tabular-nums">
                  Injection score: {selectedLog.injection_score} / 100
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${Math.min(100, Math.max(2, selectedLog.injection_score))}%`,
                    backgroundColor:
                      selectedLog.injection_score >= 60
                        ? "#E11D48"
                        : selectedLog.injection_score >= 35
                        ? "#D97706"
                        : "var(--accent)",
                  }}
                />
              </div>
              <div className="text-[12px] text-[var(--text-secondary)]">
                {selectedLog.pii_detected
                  ? `PII detected: ${selectedLog.pii_summary || "Sensitive entity flagged"}`
                  : "No UU PDP personal identifiers detected in this request."}
              </div>
            </div>

            {/* Trace Waterfall */}
            <div className="space-y-2.5">
              <h3 className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                Gateway trace waterfall
              </h3>
              {selectedLog.trace && selectedLog.trace.length > 0 ? (
                <div className="divide-y divide-[var(--border-hairline)] rounded-xl bg-[var(--bg-subtle)]/55 overflow-hidden">
                  {selectedLog.trace.map((step, i) => {
                    const widthPct = Math.max(
                      4,
                      Math.round(((step.duration_ms || 0) / maxTraceMs) * 100)
                    );
                    const dotColor = TRACE_DOT[step.status] || "var(--text-muted)";
                    return (
                      <div key={`${step.step}-${i}`} className="px-3.5 py-2.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[12px]">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="h-2 w-2 rounded-full shrink-0"
                              style={{ backgroundColor: dotColor }}
                            />
                            <span className="font-medium text-[var(--text-primary)] truncate">
                              {step.label}
                            </span>
                          </div>
                          <span className="font-mono text-[11.5px] text-[var(--text-muted)] tabular-nums shrink-0">
                            {step.duration_ms} ms
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${widthPct}%`,
                              backgroundColor: dotColor,
                            }}
                          />
                        </div>
                        {step.detail && (
                          <div className="text-[11.5px] text-[var(--text-muted)] leading-snug">
                            {step.detail}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-[12px] text-[var(--text-muted)]">
                  No trace steps captured for this record.
                </p>
              )}
            </div>

            {/* Prompt Preview */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  Prompt preview
                </h3>
                {selectedLog.prompt_preview && (
                  <button
                    type="button"
                    onClick={() => void handleCopyText(selectedLog.prompt_preview)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                  >
                    {copiedPrompt ? (
                      <Check className="h-3 w-3 text-[var(--accent)]" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    Copy
                  </button>
                )}
              </div>
              <div className="rounded-xl bg-[var(--bg-subtle)] p-3.5 text-[12px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words font-mono">
                {selectedLog.prompt_preview || "—"}
              </div>
            </div>

            {/* Response Preview */}
            <div className="space-y-1.5">
              <h3 className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                Response preview
              </h3>
              <div className="rounded-xl bg-[var(--bg-subtle)] p-3.5 text-[12px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
                {selectedLog.response_preview || "—"}
              </div>
            </div>
          </div>
        )}
      </SlideOverDrawer>
    </div>
  );
}

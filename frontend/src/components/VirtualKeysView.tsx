"use client";

import React, { useMemo, useState } from "react";
import {
  KeyRound,
  Plus,
  Copy,
  Check,
  RotateCcw,
  Pause,
  Play,
  Trash2,
  X,
  Search,
  ShieldCheck,
  Loader2,
  AlertTriangle,
} from "lucide-react";
import type {
  GuardrailPolicy,
  RoutingStrategy,
  VirtualKeySummary,
} from "@/lib/types";
import { formatIdr } from "@/lib/api";
import {
  ConfirmButton,
  SegmentedControl,
  SlideOverDrawer,
  StyledSelect,
} from "@/components/ui/MotionPrimitives";

export interface VirtualKeysViewProps {
  keysList: VirtualKeySummary[];
  policies: GuardrailPolicy[];
  onCreate: (payload: {
    label: string;
    app_tag: string;
    policy_id: string;
    routing_strategy: RoutingStrategy;
    monthly_budget_idr: number;
    rpm_limit: number;
  }) => Promise<VirtualKeySummary>;
  onUpdate: (keyId: string, payload: Record<string, unknown>) => Promise<void>;
  onDelete: (keyId: string) => Promise<void>;
  notify: (type: "success" | "error" | "info", msg: string) => void;
}

const ROUTING_OPTIONS: Array<{ value: RoutingStrategy; label: string }> = [
  { value: "auto", label: "Auto (balanced)" },
  { value: "cost_optimized", label: "Cost optimized" },
  { value: "latency_first", label: "Latency first" },
  { value: "quality_first", label: "Quality first" },
  { value: "failover_chain", label: "Failover chain" },
];

const ROUTING_LABEL: Record<RoutingStrategy, string> = {
  auto: "Auto",
  cost_optimized: "Cost optimized",
  latency_first: "Latency first",
  quality_first: "Quality first",
  failover_chain: "Failover chain",
};

const APP_TAG_PRESETS = [
  "RFP Architect",
  "Account Strategy",
  "Data-to-Deck",
  "Internal Portal",
];

const BUDGET_PRESETS = [
  { label: "Rp 5 jt", value: 5_000_000 },
  { label: "Rp 10 jt", value: 10_000_000 },
  { label: "Rp 25 jt", value: 25_000_000 },
  { label: "Rp 50 jt", value: 50_000_000 },
];

type KeyStatusFilter = "all" | "active" | "paused";

export default function VirtualKeysView({
  keysList,
  policies,
  onCreate,
  onUpdate,
  onDelete,
  notify,
}: VirtualKeysViewProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<{
    label: string;
    app_tag: string;
    rawKey: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<KeyStatusFilter>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Create form state
  const [label, setLabel] = useState("");
  const [appTag, setAppTag] = useState("RFP Architect");
  const [policyId, setPolicyId] = useState(
    () => policies[0]?.policy_id || "pol-enterprise-std"
  );
  const [routingStrategy, setRoutingStrategy] =
    useState<RoutingStrategy>("auto");
  const [monthlyBudgetIdr, setMonthlyBudgetIdr] = useState(10_000_000);
  const [rpmLimit, setRpmLimit] = useState(60);

  const policyOptions = useMemo(
    () =>
      policies.map((p) => ({
        value: p.policy_id,
        label: p.name,
      })),
    [policies]
  );

  const openCreateDrawer = () => {
    setLabel("");
    setAppTag("RFP Architect");
    setPolicyId(policies[0]?.policy_id || "pol-enterprise-std");
    setRoutingStrategy("auto");
    setMonthlyBudgetIdr(10_000_000);
    setRpmLimit(60);
    setDrawerOpen(true);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLabel = label.trim();
    if (cleanLabel.length < 2) {
      notify("error", "Enter a descriptive key label (at least 2 characters).");
      return;
    }
    setCreating(true);
    try {
      const created = await onCreate({
        label: cleanLabel,
        app_tag: appTag.trim() || "Custom App",
        policy_id: policyId || policies[0]?.policy_id || "pol-enterprise-std",
        routing_strategy: routingStrategy,
        monthly_budget_idr: Math.max(0, Number(monthlyBudgetIdr) || 0),
        rpm_limit: Math.min(6000, Math.max(1, Math.round(Number(rpmLimit) || 60))),
      });
      setDrawerOpen(false);
      if (created?.raw_key_once) {
        setNewlyCreatedKey({
          label: created.label,
          app_tag: created.app_tag,
          rawKey: created.raw_key_once,
        });
        setCopiedKey(false);
      }
      notify("success", `Virtual key "${created.label}" issued.`);
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to create virtual key."
      );
    } finally {
      setCreating(false);
    }
  };

  const handleCopyRawKey = async () => {
    if (!newlyCreatedKey) return;
    try {
      await navigator.clipboard.writeText(newlyCreatedKey.rawKey);
      setCopiedKey(true);
      notify("success", "Virtual key copied to clipboard.");
      window.setTimeout(() => setCopiedKey(false), 2400);
    } catch {
      notify("error", "Clipboard access denied. Copy the key manually.");
    }
  };

  const handleToggleEnabled = async (key: VirtualKeySummary) => {
    setBusyId(key.key_id);
    try {
      await onUpdate(key.key_id, { enabled: !key.enabled });
      notify(
        "info",
        key.enabled
          ? `Paused "${key.label}". Requests using this key will be rejected.`
          : `Resumed "${key.label}".`
      );
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to update key status."
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleResetSpend = async (key: VirtualKeySummary) => {
    setBusyId(key.key_id);
    try {
      await onUpdate(key.key_id, { reset_spend: true });
      notify("success", `Monthly spend counter reset for "${key.label}".`);
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to reset spend counter."
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (key: VirtualKeySummary) => {
    setBusyId(key.key_id);
    try {
      await onDelete(key.key_id);
      if (newlyCreatedKey && newlyCreatedKey.label === key.label) {
        setNewlyCreatedKey(null);
      }
      notify("success", `Revoked virtual key "${key.label}".`);
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to revoke virtual key."
      );
    } finally {
      setBusyId(null);
    }
  };

  const filteredKeys = useMemo(() => {
    const q = search.trim().toLowerCase();
    return keysList.filter((k) => {
      if (statusFilter === "active" && !k.enabled) return false;
      if (statusFilter === "paused" && k.enabled) return false;
      if (!q) return true;
      return (
        k.label.toLowerCase().includes(q) ||
        k.app_tag.toLowerCase().includes(q) ||
        k.key_prefix.toLowerCase().includes(q) ||
        k.policy_name.toLowerCase().includes(q)
      );
    });
  }, [keysList, search, statusFilter]);

  const stats = useMemo(() => {
    const activeCount = keysList.filter((k) => k.enabled).length;
    const totalBudget = keysList.reduce((acc, k) => acc + (k.monthly_budget_idr || 0), 0);
    const totalSpend = keysList.reduce((acc, k) => acc + (k.spend_idr || 0), 0);
    const overThreshold = keysList.filter((k) => {
      const pct = k.monthly_budget_idr > 0 ? (k.spend_idr / k.monthly_budget_idr) * 100 : 0;
      return pct > 75;
    }).length;
    return { activeCount, totalBudget, totalSpend, overThreshold };
  }, [keysList]);

  const policyNameMap = useMemo(() => {
    const map = new Map<string, string>();
    policies.forEach((p) => map.set(p.policy_id, p.name));
    return map;
  }, [policies]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)]">
            Virtual API Keys
          </h1>
          <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
            Issue scoped gateway credentials per application with UU PDP policies, routing rules, RPM limits, and Rupiah budgets.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateDrawer}
          className="btn-primary inline-flex items-center gap-2 shrink-0"
        >
          <Plus className="h-4 w-4" />
          Issue virtual key
        </button>
      </div>

      {/* One-time Raw Virtual Key Copy Banner */}
      {newlyCreatedKey && (
        <div className="surface-card p-4 sm:p-5 bg-[var(--accent-soft)] border-[var(--accent-border)]">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[var(--accent)]">
                <KeyRound className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  Save your new key for {newlyCreatedKey.label}
                </p>
                <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                  This secret is displayed once and cannot be retrieved again. Store it as{" "}
                  <code className="font-mono text-[11.5px] text-[var(--text-primary)]">
                    OPENAI_API_KEY
                  </code>{" "}
                  in {newlyCreatedKey.app_tag}.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setNewlyCreatedKey(null)}
              aria-label="Dismiss key banner"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]/70 cursor-pointer transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-[220px] rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] break-all select-all">
              {newlyCreatedKey.rawKey}
            </code>
            <button
              type="button"
              onClick={() => void handleCopyRawKey()}
              className="btn-primary inline-flex items-center gap-1.5 shrink-0"
            >
              {copiedKey ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedKey ? "Copied" : "Copy key"}
            </button>
          </div>
        </div>
      )}

      {/* Subtle FinOps Summary Strip */}
      <div className="surface-card grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-hairline)]">
        <div className="px-4 py-3.5">
          <div className="text-[12px] text-[var(--text-muted)]">Active keys</div>
          <div className="mt-1 text-[20px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {stats.activeCount}
            <span className="ml-1.5 text-[12.5px] font-normal text-[var(--text-muted)]">
              / {keysList.length} total
            </span>
          </div>
        </div>
        <div className="px-4 py-3.5">
          <div className="text-[12px] text-[var(--text-muted)]">Combined monthly budget</div>
          <div className="mt-1 text-[20px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {formatIdr(stats.totalBudget)}
          </div>
        </div>
        <div className="px-4 py-3.5">
          <div className="text-[12px] text-[var(--text-muted)]">Current month spend</div>
          <div className="mt-1 text-[20px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {formatIdr(stats.totalSpend)}
          </div>
        </div>
        <div className="px-4 py-3.5">
          <div className="text-[12px] text-[var(--text-muted)]">Keys above 75% budget</div>
          <div className="mt-1 flex items-center gap-2 text-[20px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {stats.overThreshold}
            {stats.overThreshold > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-warn-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-warn)]">
                <AlertTriangle className="h-3 w-3" />
                Watch
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl<KeyStatusFilter>
          layoutGroup="vkeys-status-filter"
          size="sm"
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { id: "all", label: "All", badge: keysList.length },
            { id: "active", label: "Active", badge: stats.activeCount },
            {
              id: "paused",
              label: "Paused",
              badge: keysList.length - stats.activeCount,
            },
          ]}
        />

        <div className="relative w-full sm:w-[260px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-muted)]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search label, app, or prefix..."
            className="input-field w-full pl-8 pr-3 py-1.5 text-[12.5px]"
          />
        </div>
      </div>

      {/* Keys Table Card */}
      <div className="surface-card overflow-hidden">
        {filteredKeys.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--text-muted)]">
              <KeyRound className="h-5 w-5" />
            </div>
            <p className="mt-3 text-[14px] font-medium text-[var(--text-primary)]">
              {keysList.length === 0 ? "No virtual keys issued yet" : "No matching virtual keys"}
            </p>
            <p className="mt-1 text-[12.5px] text-[var(--text-muted)]">
              {keysList.length === 0
                ? "Create a scoped key to connect an app through the gateway."
                : "Adjust your search query or status filter."}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/55 text-[11.5px] font-medium text-[var(--text-muted)]">
                  <th className="py-2.5 pl-4 pr-3 font-medium">Key / Application</th>
                  <th className="py-2.5 px-3 font-medium">Policy & Routing</th>
                  <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Rate limit</th>
                  <th className="py-2.5 px-3 font-medium min-w-[230px]">Monthly budget</th>
                  <th className="py-2.5 pl-3 pr-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {filteredKeys.map((key) => {
                  const rawPct =
                    key.monthly_budget_idr > 0
                      ? (key.spend_idr / key.monthly_budget_idr) * 100
                      : key.utilization_pct || 0;
                  const pct = Math.max(0, rawPct);
                  const barWidth = Math.min(100, pct);
                  const barColor =
                    pct > 95
                      ? "#E11D48"
                      : pct > 75
                      ? "#D97706"
                      : "var(--accent)";
                  const pctTextClass =
                    pct > 95
                      ? "text-rose-600 dark:text-rose-400"
                      : pct > 75
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-[var(--text-secondary)]";
                  const policyName =
                    key.policy_name || policyNameMap.get(key.policy_id) || key.policy_id;
                  const isBusy = busyId === key.key_id;

                  return (
                    <tr
                      key={key.key_id}
                      className={`transition-colors hover:bg-[var(--bg-subtle)]/45 ${
                        key.enabled ? "" : "opacity-65"
                      }`}
                    >
                      {/* Key / App */}
                      <td className="py-3.5 pl-4 pr-3 align-top">
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2 w-2 rounded-full shrink-0"
                            style={{
                              backgroundColor: key.enabled
                                ? pct > 95
                                  ? "#E11D48"
                                  : pct > 75
                                  ? "#D97706"
                                  : "var(--accent)"
                                : "var(--text-muted)",
                            }}
                            title={key.enabled ? "Active" : "Paused"}
                          />
                          <span className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                            {key.label}
                          </span>
                          {!key.enabled && (
                            <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                              Paused
                            </span>
                          )}
                          {key.is_demo && (
                            <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                              Demo
                            </span>
                          )}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 pl-4">
                          <span className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                            {key.app_tag}
                          </span>
                          <code className="font-mono text-[11.5px] text-[var(--text-muted)] tabular-nums">
                            {key.key_prefix}••••••••
                          </code>
                        </div>
                      </td>

                      {/* Policy & Routing */}
                      <td className="py-3.5 px-3 align-top">
                        <div className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--text-primary)]">
                          <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                          <span className="truncate max-w-[190px]">{policyName}</span>
                        </div>
                        <div className="mt-1.5">
                          <span className="inline-flex items-center rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                            {ROUTING_LABEL[key.routing_strategy] || key.routing_strategy}
                          </span>
                        </div>
                      </td>

                      {/* RPM Limit */}
                      <td className="py-3.5 px-3 align-top text-right whitespace-nowrap">
                        <span className="font-mono text-[13px] font-medium text-[var(--text-primary)] tabular-nums">
                          {key.rpm_limit}
                        </span>
                        <div className="text-[11px] text-[var(--text-muted)]">req / min</div>
                      </td>

                      {/* Budget Utilization */}
                      <td className="py-3.5 px-3 align-top">
                        <div className="flex items-baseline justify-between gap-2 text-[12px]">
                          <span className="font-mono font-medium text-[var(--text-primary)] tabular-nums">
                            {formatIdr(key.spend_idr)}
                          </span>
                          <span className={`font-mono font-medium tabular-nums ${pctTextClass}`}>
                            {pct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                          <div
                            className="h-full rounded-full transition-all duration-500"
                            style={{
                              width: `${barWidth}%`,
                              backgroundColor: barColor,
                            }}
                          />
                        </div>
                        <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
                          <span>Limit {formatIdr(key.monthly_budget_idr)}</span>
                          {pct > 95 ? (
                            <span className="text-rose-600 dark:text-rose-400 font-medium">
                              Near cap
                            </span>
                          ) : pct > 75 ? (
                            <span className="text-amber-600 dark:text-amber-400 font-medium">
                              Elevated
                            </span>
                          ) : null}
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 pl-3 pr-4 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleResetSpend(key)}
                            title="Reset monthly spend counter"
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-50 cursor-pointer transition-colors"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span className="hidden xl:inline">Reset</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleEnabled(key)}
                            title={key.enabled ? "Pause key" : "Resume key"}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-50 cursor-pointer transition-colors"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : key.enabled ? (
                              <Pause className="h-3.5 w-3.5" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                            <span className="hidden xl:inline">
                              {key.enabled ? "Pause" : "Resume"}
                            </span>
                          </button>

                          <ConfirmButton
                            disabled={isBusy}
                            confirmLabel="Revoke?"
                            title="Revoke virtual key"
                            onConfirm={() => handleRevoke(key)}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-500/35 disabled:opacity-50 cursor-pointer transition-colors"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </ConfirmButton>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Virtual Key Drawer */}
      <SlideOverDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Issue virtual API key"
        subtitle="Generate a scoped credential bound to a UU PDP guardrail policy and monthly budget."
        widthClass="max-w-[460px]"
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
              form="create-virtual-key-form"
              disabled={creating}
              className="btn-primary inline-flex items-center gap-2 disabled:opacity-60"
            >
              {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create key
            </button>
          </div>
        }
      >
        <form id="create-virtual-key-form" onSubmit={handleCreate} className="space-y-5">
          <div>
            <label className="block text-[12.5px] font-medium text-[var(--text-primary)]">
              Key label
            </label>
            <input
              type="text"
              required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. RFP Architect Production"
              className="input-field mt-1.5 w-full"
            />
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[var(--text-primary)]">
              Application tag
            </label>
            <input
              type="text"
              value={appTag}
              onChange={(e) => setAppTag(e.target.value)}
              placeholder="Custom App"
              className="input-field mt-1.5 w-full"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {APP_TAG_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setAppTag(preset)}
                  className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                    appTag === preset
                      ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                      : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[var(--text-primary)] mb-1.5">
              UU PDP guardrail policy
            </label>
            <StyledSelect
              ariaLabel="UU PDP guardrail policy"
              value={policyId}
              onChange={setPolicyId}
              options={
                policyOptions.length > 0
                  ? policyOptions
                  : [{ value: "pol-enterprise-std", label: "Standard Enterprise" }]
              }
            />
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[var(--text-primary)] mb-1.5">
              Routing strategy
            </label>
            <StyledSelect
              ariaLabel="Routing strategy"
              value={routingStrategy}
              onChange={(v) => setRoutingStrategy(v as RoutingStrategy)}
              options={ROUTING_OPTIONS}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[12.5px] font-medium text-[var(--text-primary)]">
                Monthly budget (IDR)
              </label>
              <input
                type="number"
                min={0}
                step={500000}
                value={monthlyBudgetIdr}
                onChange={(e) => setMonthlyBudgetIdr(Number(e.target.value))}
                className="input-field mt-1.5 w-full font-mono tabular-nums"
              />
            </div>

            <div>
              <label className="block text-[12.5px] font-medium text-[var(--text-primary)]">
                RPM limit
              </label>
              <input
                type="number"
                min={1}
                max={6000}
                value={rpmLimit}
                onChange={(e) => setRpmLimit(Number(e.target.value))}
                className="input-field mt-1.5 w-full font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {BUDGET_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                onClick={() => setMonthlyBudgetIdr(preset.value)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium tabular-nums cursor-pointer transition-colors ${
                  monthlyBudgetIdr === preset.value
                    ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="rounded-xl bg-[var(--bg-subtle)] px-3.5 py-3 text-[12px] text-[var(--text-secondary)] leading-relaxed">
            The raw key secret is returned once after issuance. Budget enforcement triggers automatically at 100% of{" "}
            <span className="font-mono font-medium text-[var(--text-primary)] tabular-nums">
              {formatIdr(monthlyBudgetIdr || 0)}
            </span>
            .
          </div>
        </form>
      </SlideOverDrawer>
    </div>
  );
}

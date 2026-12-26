"use client";

import React, { useMemo } from "react";
import { motion } from "framer-motion";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  Download,
  FileText,
  Play,
  ArrowUpRight,
  ShieldCheck,
  TrendingDown,
  Clock,
  Activity,
} from "lucide-react";
import type { FinOpsOverview } from "@/lib/types";
import { formatIdr, formatUsd } from "@/lib/api";
import { AnimatedNumber, FOCUS_EASE } from "@/components/ui/MotionPrimitives";

export interface OverviewViewProps {
  overview: FinOpsOverview | null;
  loading?: boolean;
  onOpenPlayground: () => void;
  onDownloadCsv: () => void;
  onDownloadPdf: () => void;
}

function formatCompactIdr(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) {
    return `Rp ${(value / 1_000_000_000).toFixed(1).replace(".", ",")} M`;
  }
  if (abs >= 1_000_000) {
    return `Rp ${(value / 1_000_000).toFixed(1).replace(".", ",")} Jt`;
  }
  if (abs >= 1_000) {
    return `Rp ${Math.round(value / 1_000)} Rb`;
  }
  return `Rp ${Math.round(value)}`;
}

function formatShortDate(isoDate: string): string {
  if (!isoDate) return "";
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const monthIdx = Number(parts[1]) - 1;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const m = months[monthIdx] || parts[1];
  return `${Number(parts[2])} ${m}`;
}

interface ChartDatum {
  date: string;
  label: string;
  spend_idr: number;
  saved_idr: number;
  requests: number;
  blocked: number;
}

function FinOpsTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: ChartDatum }>;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;

  return (
    <div
      className="rounded-xl px-3.5 py-2.5 text-[12px]"
      style={{
        backgroundColor: "var(--bg-surface)",
        border: "1px solid var(--border-strong)",
        boxShadow: "0 12px 28px -12px rgba(24,24,27,0.22)",
      }}
    >
      <div className="font-medium text-[var(--text-primary)] mb-1.5 pb-1.5 border-b border-[var(--border-hairline)]">
        {row.label} · <span className="font-mono text-[11px] text-[var(--text-muted)]">{row.date}</span>
      </div>
      <div className="space-y-1 min-w-[172px]">
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span className="h-2 w-2 rounded-full bg-[var(--text-primary)]" />
            Spend
          </span>
          <span className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
            {formatIdr(row.spend_idr)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />
            Saved
          </span>
          <span className="font-mono tabular-nums font-medium text-[var(--status-ok)]">
            {formatIdr(row.saved_idr)}
          </span>
        </div>
        <div className="pt-1 mt-1 border-t border-[var(--border-hairline)] flex items-center justify-between gap-4 text-[11px] text-[var(--text-muted)]">
          <span className="tabular-nums">{row.requests.toLocaleString()} requests</span>
          <span className="tabular-nums">{row.blocked} blocked</span>
        </div>
      </div>
    </div>
  );
}

function SkeletonBlock({ className }: { className: string }) {
  return (
    <div
      className={`animate-pulse rounded-md ${className}`}
      style={{ backgroundColor: "var(--bg-subtle)" }}
    />
  );
}

export function OverviewView({
  overview,
  loading = false,
  onOpenPlayground,
  onDownloadCsv,
  onDownloadPdf,
}: OverviewViewProps) {
  const chartData = useMemo<ChartDatum[]>(() => {
    if (!overview?.daily_series) return [];
    return overview.daily_series.map((d) => ({
      ...d,
      label: formatShortDate(d.date),
    }));
  }, [overview?.daily_series]);

  const isBootLoading = loading && !overview;
  const totalGuarded = (overview?.pii_events_guarded ?? 0) + (overview?.threats_blocked ?? 0);
  const chargebackRows = useMemo(() => {
    const raw = overview?.spend_by_app ?? [];
    const total = raw.reduce((acc, r) => acc + Number(r.spend_idr ?? 0), 0);
    return raw.map((r) => ({
      ...r,
      requests: Number(r.requests ?? 0),
      spend_idr: Number(r.spend_idr ?? 0),
      saved_idr: Number(r.saved_idr ?? 0),
      share_pct:
        typeof r.share_pct === "number" && Number.isFinite(r.share_pct)
          ? r.share_pct
          : total > 0
            ? (Number(r.spend_idr ?? 0) / total) * 100
            : 0,
    }));
  }, [overview?.spend_by_app]);

  const modelRows = useMemo(() => {
    const raw = overview?.usage_by_model ?? [];
    return raw.map((m) => {
      const cost =
        typeof m.cost_idr === "number" && Number.isFinite(m.cost_idr)
          ? m.cost_idr
          : Number((m as { spend_idr?: number }).spend_idr ?? 0);
      return {
        ...m,
        requests: Number(m.requests ?? 0),
        avg_latency_ms: Number(m.avg_latency_ms ?? 0),
        cost_idr: cost,
      };
    });
  }, [overview?.usage_by_model]);

  const maxModelCost = useMemo(
    () => Math.max(...modelRows.map((m) => m.cost_idr), 1),
    [modelRows]
  );

  return (
    <div className="space-y-5 pb-10">
      {/* Header Row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)] leading-tight">
            FinOps &amp; Security Overview
          </h1>
          <p className="mt-1 text-[13px] text-[var(--text-secondary)] flex flex-wrap items-center gap-2">
            <span>
              Sovereign spend ledger, UU PDP privacy telemetry, and multi-provider routing posture.
            </span>
            {overview && (
              <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]">
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: "var(--accent)" }}
                />
                <span className="tabular-nums">
                  {overview.active_upstreams} upstreams · {overview.active_keys} keys
                </span>
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onDownloadCsv}
            disabled={isBootLoading}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-[10px] px-3 py-2 text-[12.5px] font-medium whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={onDownloadPdf}
            disabled={isBootLoading}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-[10px] px-3 py-2 text-[12.5px] font-medium whitespace-nowrap"
          >
            <FileText className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            Compliance PDF
          </button>
          <button
            type="button"
            onClick={onOpenPlayground}
            className="btn-primary inline-flex items-center gap-1.5 rounded-[10px] px-3.5 py-2 text-[12.5px] font-medium whitespace-nowrap"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            Open Playground
          </button>
        </div>
      </div>

      {/* 4-Column Hairline-Divided KPI Strip */}
      <section className="surface-card overflow-hidden">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
          {/* KPI 1: Total Spend */}
          <div className="p-5 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-[var(--text-secondary)]">
                Total Spend
              </span>
              <Activity className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            </div>
            {isBootLoading ? (
              <div className="space-y-2 py-0.5">
                <SkeletonBlock className="h-7 w-32" />
                <SkeletonBlock className="h-3.5 w-24" />
              </div>
            ) : (
              <div>
                <div className="text-[24px] font-semibold tracking-[-0.025em] text-[var(--text-primary)] leading-tight tabular-nums">
                  <AnimatedNumber
                    value={overview?.total_spend_idr ?? 0}
                    format={(n) => formatIdr(Math.round(n))}
                  />
                </div>
                <p className="mt-1 text-[12px] text-[var(--text-muted)] tabular-nums">
                  {formatUsd(overview?.total_spend_usd ?? 0)} · {(overview?.total_requests ?? 0).toLocaleString()} requests
                </p>
              </div>
            )}
          </div>

          {/* KPI 2: Total Cost Saved */}
          <div className="p-5 flex flex-col justify-between gap-2 border-t sm:border-t-0 sm:border-l border-[var(--border-hairline)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-[var(--text-secondary)]">
                Total Cost Saved
              </span>
              <TrendingDown className="h-3.5 w-3.5 text-[var(--accent)]" />
            </div>
            {isBootLoading ? (
              <div className="space-y-2 py-0.5">
                <SkeletonBlock className="h-7 w-32" />
                <SkeletonBlock className="h-3.5 w-28" />
              </div>
            ) : (
              <div>
                <div className="text-[24px] font-semibold tracking-[-0.025em] text-[var(--status-ok)] leading-tight tabular-nums">
                  <AnimatedNumber
                    value={overview?.total_saved_idr ?? 0}
                    format={(n) => formatIdr(Math.round(n))}
                  />
                </div>
                <p className="mt-1 text-[12px] text-[var(--text-muted)] tabular-nums">
                  {(overview?.savings_pct ?? 0).toFixed(1)}% saved · {(overview?.cache_hit_rate_pct ?? 0).toFixed(1)}% cache
                </p>
              </div>
            )}
          </div>

          {/* KPI 3: UU PDP & Threats */}
          <div className="p-5 flex flex-col justify-between gap-2 border-t lg:border-t-0 lg:border-l border-[var(--border-hairline)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-[var(--text-secondary)]">
                UU PDP &amp; Threats
              </span>
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            </div>
            {isBootLoading ? (
              <div className="space-y-2 py-0.5">
                <SkeletonBlock className="h-7 w-20" />
                <SkeletonBlock className="h-3.5 w-28" />
              </div>
            ) : (
              <div>
                <div className="text-[24px] font-semibold tracking-[-0.025em] text-[var(--text-primary)] leading-tight tabular-nums">
                  <AnimatedNumber
                    value={totalGuarded}
                    format={(n) => Math.round(n).toLocaleString()}
                  />
                </div>
                <p className="mt-1 text-[12px] text-[var(--text-muted)] tabular-nums">
                  {(overview?.pii_events_guarded ?? 0).toLocaleString()} PII · {(overview?.threats_blocked ?? 0).toLocaleString()} blocked
                </p>
              </div>
            )}
          </div>

          {/* KPI 4: P95 Latency */}
          <div className="p-5 flex flex-col justify-between gap-2 border-t sm:border-l lg:border-t-0 border-[var(--border-hairline)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-[var(--text-secondary)]">
                P95 Latency
              </span>
              <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            </div>
            {isBootLoading ? (
              <div className="space-y-2 py-0.5">
                <SkeletonBlock className="h-7 w-24" />
                <SkeletonBlock className="h-3.5 w-28" />
              </div>
            ) : (
              <div>
                <div className="text-[24px] font-semibold tracking-[-0.025em] text-[var(--text-primary)] leading-tight tabular-nums">
                  <AnimatedNumber
                    value={overview?.p95_latency_ms ?? 0}
                    format={(n) => `${Math.round(n)} ms`}
                  />
                </div>
                <p className="mt-1 text-[12px] text-[var(--text-muted)] tabular-nums">
                  P50 {Math.round(overview?.p50_latency_ms ?? 0)} ms · {overview?.failover_saves ?? 0} failovers
                </p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Main Chart Row: 65% Spend vs Savings AreaChart / 35% Chargeback */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)] gap-5">
        {/* Left: 14-Day Spend vs Savings */}
        <section className="surface-card p-5 flex flex-col min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
            <div>
              <h2 className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                14-Day Spend vs Savings (IDR)
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                Daily billed upstream inference compared with cache and smart-routing savings.
              </p>
            </div>
            <div className="flex items-center gap-4 text-[12px] text-[var(--text-secondary)] shrink-0">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[var(--text-primary)]" />
                Spend
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />
                Savings
              </span>
            </div>
          </div>

          <div className="h-[276px] w-full min-w-0">
            {isBootLoading ? (
              <div className="h-full w-full flex flex-col justify-end gap-3 pb-6">
                <SkeletonBlock className="h-36 w-full rounded-xl" />
                <div className="flex justify-between gap-2">
                  <SkeletonBlock className="h-3 w-10" />
                  <SkeletonBlock className="h-3 w-10" />
                  <SkeletonBlock className="h-3 w-10" />
                  <SkeletonBlock className="h-3 w-10" />
                </div>
              </div>
            ) : chartData.length === 0 ? (
              <div className="h-full flex items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[12.5px] text-[var(--text-muted)]">
                No telemetry recorded yet. Run a request in the Playground to populate the ledger.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 8, right: 10, left: 4, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gwSpendFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--text-primary)" stopOpacity={0.14} />
                      <stop offset="100%" stopColor="var(--text-primary)" stopOpacity={0.01} />
                    </linearGradient>
                    <linearGradient id="gwSavedFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.22} />
                      <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    vertical={false}
                    stroke="var(--border-hairline)"
                    strokeDasharray="3 3"
                  />
                  <XAxis
                    dataKey="label"
                    axisLine={false}
                    tickLine={false}
                    tick={{ fontSize: 11, fill: "var(--text-muted)" }}
                    dy={8}
                    minTickGap={18}
                  />
                  <YAxis
                    axisLine={false}
                    tickLine={false}
                    width={72}
                    tick={{ fontSize: 11, fill: "var(--text-muted)" }}
                    tickFormatter={(v: unknown) => formatCompactIdr(Number(v) || 0)}
                  />
                  <Tooltip
                    content={<FinOpsTooltip />}
                    cursor={{ stroke: "var(--border-strong)", strokeDasharray: "3 3" }}
                  />
                  <Area
                    type="monotone"
                    dataKey="spend_idr"
                    name="Spend"
                    stroke="var(--text-primary)"
                    strokeWidth={1.75}
                    fill="url(#gwSpendFill)"
                    activeDot={{ r: 4, strokeWidth: 0, fill: "var(--text-primary)" }}
                  />
                  <Area
                    type="monotone"
                    dataKey="saved_idr"
                    name="Savings"
                    stroke="var(--accent)"
                    strokeWidth={1.75}
                    fill="url(#gwSavedFill)"
                    activeDot={{ r: 4, strokeWidth: 0, fill: "var(--accent)" }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>

        {/* Right: Suite App & Division Chargeback */}
        <section className="surface-card p-5 flex flex-col min-w-0">
          <div className="flex items-start justify-between gap-2 mb-4">
            <div>
              <h2 className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                Suite App &amp; Division Chargeback
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                Allocated spend share by virtual key tag.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenPlayground}
              aria-label="Test gateway routing"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <ArrowUpRight className="h-4 w-4" />
            </button>
          </div>

          {isBootLoading ? (
            <div className="space-y-4 mt-1">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="space-y-1.5">
                  <div className="flex justify-between">
                    <SkeletonBlock className="h-3.5 w-24" />
                    <SkeletonBlock className="h-3.5 w-20" />
                  </div>
                  <SkeletonBlock className="h-2 w-full rounded-full" />
                </div>
              ))}
            </div>
          ) : chargebackRows.length === 0 ? (
            <div className="flex-1 flex items-center justify-center rounded-xl bg-[var(--bg-subtle)] px-4 py-10 text-center text-[12.5px] text-[var(--text-muted)]">
              No division chargeback entries yet.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)] flex-1">
              {chargebackRows.map((item, idx) => {
                const clampedPct = Math.max(0, Math.min(100, item.share_pct));
                return (
                  <div key={item.app_tag} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex items-baseline justify-between gap-3">
                      <div className="min-w-0">
                        <span className="text-[13px] font-medium text-[var(--text-primary)] truncate block">
                          {item.app_tag}
                        </span>
                        <span className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
                          {item.requests.toLocaleString()} req
                          {item.saved_idr > 0 ? ` · ${formatIdr(item.saved_idr)} saved` : ""}
                        </span>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="font-mono text-[12.5px] font-medium tabular-nums text-[var(--text-primary)] block">
                          {formatIdr(item.spend_idr)}
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                          {(item.share_pct ?? 0).toFixed(1)}%
                        </span>
                      </div>
                    </div>
                    <div
                      className="mt-2 h-1.5 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: "var(--bg-subtle)" }}
                    >
                      <motion.div
                        initial={{ width: 0 }}
                        animate={{ width: `${Math.max(clampedPct, item.spend_idr > 0 ? 3 : 0)}%` }}
                        transition={{ duration: 0.5, delay: Math.min(idx * 0.05, 0.25), ease: FOCUS_EASE }}
                        className="h-full rounded-full"
                        style={{
                          backgroundColor: idx === 0 ? "var(--text-primary)" : "var(--text-secondary)",
                          opacity: idx === 0 ? 1 : Math.max(0.45, 0.85 - idx * 0.12),
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Bottom Card: Model & Provider Routing Mix */}
      <section className="surface-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-[var(--border-hairline)]">
          <div>
            <h2 className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
              Model &amp; Provider Routing Mix
            </h2>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              Observed distribution across configured upstream models and average response latency.
            </p>
          </div>
          {overview && (
            <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
              Avg latency {Math.round(overview.avg_latency_ms)} ms · {overview.cache_hits.toLocaleString()} cache hits
            </span>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] text-[11.5px] font-medium text-[var(--text-muted)]">
                <th className="py-2.5 pl-4 pr-3 font-medium whitespace-nowrap">Model</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Provider</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Requests</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Avg Latency</th>
                <th className="py-2.5 pl-3 pr-4 font-medium text-right whitespace-nowrap">Cost (IDR)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] text-[12.5px]">
              {isBootLoading ? (
                [0, 1, 2].map((i) => (
                  <tr key={i}>
                    <td className="py-3.5 pl-4 pr-3"><SkeletonBlock className="h-4 w-36" /></td>
                    <td className="py-3.5 px-3"><SkeletonBlock className="h-4 w-16" /></td>
                    <td className="py-3.5 px-3"><SkeletonBlock className="h-4 w-10 ml-auto" /></td>
                    <td className="py-3.5 px-3"><SkeletonBlock className="h-4 w-14 ml-auto" /></td>
                    <td className="py-3.5 pl-3 pr-4"><SkeletonBlock className="h-4 w-20 ml-auto" /></td>
                  </tr>
                ))
              ) : modelRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                    No model routing traffic recorded yet.
                  </td>
                </tr>
              ) : (
                modelRows.map((row) => {
                  const shareWidth = Math.max(4, Math.round((row.cost_idr / maxModelCost) * 100));
                  const isFast = row.avg_latency_ms > 0 && row.avg_latency_ms <= 900;
                  return (
                    <tr
                      key={`${row.provider}-${row.model}`}
                      className="transition-colors hover:bg-[var(--bg-subtle)]/60"
                    >
                      <td className="py-3 pl-4 pr-3 whitespace-nowrap">
                        <span className="font-mono text-[12px] font-medium text-[var(--text-primary)]">
                          {row.model}
                        </span>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{
                              backgroundColor: row.provider.toLowerCase().includes("cache")
                                ? "var(--accent)"
                                : "var(--text-muted)",
                            }}
                          />
                          {row.provider}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-[12px] tabular-nums text-[var(--text-secondary)] whitespace-nowrap">
                        {row.requests.toLocaleString()}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <span
                          className="font-mono text-[12px] tabular-nums"
                          style={{
                            color: isFast ? "var(--status-ok)" : "var(--text-secondary)",
                          }}
                        >
                          {Math.round(row.avg_latency_ms)} ms
                        </span>
                      </td>
                      <td className="py-3 pl-3 pr-4 whitespace-nowrap">
                        <div className="flex items-center justify-end gap-2.5">
                          <div
                            className="hidden md:block h-1.5 w-14 rounded-full overflow-hidden"
                            style={{ backgroundColor: "var(--bg-subtle)" }}
                          >
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${row.cost_idr > 0 ? shareWidth : 0}%`,
                                backgroundColor: "var(--text-primary)",
                                opacity: 0.75,
                              }}
                            />
                          </div>
                          <span className="font-mono text-[12px] font-medium tabular-nums text-[var(--text-primary)] text-right">
                            {formatIdr(row.cost_idr)}
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

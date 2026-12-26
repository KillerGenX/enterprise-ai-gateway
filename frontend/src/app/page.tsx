"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  LayoutDashboard,
  FlaskConical,
  KeyRound,
  ShieldCheck,
  Network,
  ScrollText,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sun,
  Moon,
  LogIn,
  LogOut,
  CheckCircle2,
  AlertCircle,
  Info,
  Copy,
  Check,
  ChevronRight,
  RefreshCw,
} from "lucide-react";
import {
  API_BASE,
  api,
  type AuditLogFilters,
  type GuardrailPolicyPayload,
  type UpstreamCreatePayload,
  type UpstreamModelScanPayload,
  type VirtualKeyCreatePayload,
  type VirtualKeyUpdatePayload,
} from "@/lib/api";
import { getSupabaseClient } from "@/lib/supabase";
import type {
  AuditLogItem,
  FinOpsOverview,
  GuardrailPolicy,
  ToastItem,
  UpstreamSummary,
  VirtualKeySummary,
} from "@/lib/types";
import {
  EXECUTIVE_SPRING,
  FOCUS_EASE,
  FocusStage,
} from "@/components/ui/MotionPrimitives";
import CommandPalette, { type GatewayNavId } from "@/components/CommandPalette";
import AuthModal from "@/components/AuthModal";
import { OverviewView } from "@/components/OverviewView";
import { PlaygroundView } from "@/components/PlaygroundView";
import VirtualKeysView from "@/components/VirtualKeysView";
import GuardrailsView from "@/components/GuardrailsView";
import UpstreamsView from "@/components/UpstreamsView";
import AuditLogsView from "@/components/AuditLogsView";

const NAV_ITEMS: Array<{
  id: GatewayNavId;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "overview", label: "Overview", shortLabel: "Overview", icon: LayoutDashboard },
  { id: "playground", label: "Playground", shortLabel: "Playground", icon: FlaskConical },
  { id: "keys", label: "Virtual Keys", shortLabel: "Keys", icon: KeyRound },
  { id: "guardrails", label: "UU PDP Guardrails", shortLabel: "Guardrails", icon: ShieldCheck },
  { id: "upstreams", label: "Upstreams", shortLabel: "Upstreams", icon: Network },
  { id: "audit", label: "Audit Logs", shortLabel: "Audit", icon: ScrollText },
];

export default function GatewayControlPlanePage() {
  const [nav, setNav] = useState<GatewayNavId>("overview");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isDark, setIsDark] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);

  const [token, setToken] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);

  const [overview, setOverview] = useState<FinOpsOverview | null>(null);
  const [upstreams, setUpstreams] = useState<UpstreamSummary[]>([]);
  const [keys, setKeys] = useState<VirtualKeySummary[]>([]);
  const [policies, setPolicies] = useState<GuardrailPolicy[]>([]);
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastTimers = useRef<Map<string, number>>(new Map());

  const notify = useCallback(
    (type: "success" | "error" | "info", message: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, type, message }]);
      const timer = window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
        toastTimers.current.delete(id);
      }, 3600);
      toastTimers.current.set(id, timer);
    },
    []
  );

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
    };
  }, []);

  // Theme initialization (light default)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("gw-theme");
      const dark = saved === "dark";
      setIsDark(dark);
      document.documentElement.classList.toggle("dark", dark);
    } catch {
      document.documentElement.classList.remove("dark");
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setIsDark((prev) => {
      const next = !prev;
      document.documentElement.classList.toggle("dark", next);
      try {
        window.localStorage.setItem("gw-theme", next ? "dark" : "light");
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  }, []);

  // Ctrl+K / Cmd+K global shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Supabase Auth session listener
  useEffect(() => {
    const sb = getSupabaseClient();
    if (!sb) return;
    let active = true;

    sb.auth.getSession().then(({ data }) => {
      if (!active) return;
      setToken(data.session?.access_token ?? null);
      setUserEmail(data.session?.user?.email ?? null);
    });

    const { data: listener } = sb.auth.onAuthStateChange((_event, session) => {
      if (!active) return;
      setToken(session?.access_token ?? null);
      setUserEmail(session?.user?.email ?? null);
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  const refreshAll = useCallback(async (activeToken?: string | null) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [ov, ups, ks, pols, aud] = await Promise.all([
        api.overview(activeToken),
        api.listUpstreams(activeToken),
        api.listKeys(activeToken),
        api.listPolicies(activeToken),
        api.listAuditLogs({ limit: 150 }, activeToken),
      ]);
      setOverview(ov);
      setUpstreams(ups);
      setKeys(ks);
      setPolicies(pols);
      setLogs(aud);
      setApiHealthy(true);
    } catch (err) {
      setApiHealthy(false);
      setLoadError(
        err instanceof Error
          ? err.message
          : "Unable to reach the gateway control plane."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll(token);
  }, [token, refreshAll]);

  const handleSignOut = async () => {
    const sb = getSupabaseClient();
    if (sb) {
      await sb.auth.signOut();
    }
    setToken(null);
    setUserEmail(null);
    notify("info", "Signed out. Viewing local sandbox.");
  };

  const handleDownloadCsv = useCallback(async () => {
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      await api.downloadFile(
        "/api/v1/export/audit.csv",
        `gateway-audit-ledger-${stamp}.csv`,
        token
      );
      notify("success", "Audit CSV exported.");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "CSV export failed");
    }
  }, [token, notify]);

  const handleDownloadPdf = useCallback(async () => {
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      await api.downloadFile(
        "/api/v1/export/compliance.pdf",
        `gateway-compliance-report-${stamp}.pdf`,
        token
      );
      notify("success", "Compliance PDF report downloaded.");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "PDF export failed");
    }
  }, [token, notify]);

  const handleCreateKey = useCallback(
    async (payload: VirtualKeyCreatePayload) => {
      const created = await api.createKey(payload, token);
      await refreshAll(token);
      return created;
    },
    [token, refreshAll]
  );

  const handleUpdateKey = useCallback(
    async (keyId: string, payload: VirtualKeyUpdatePayload) => {
      const updated = await api.updateKey(keyId, payload, token);
      await refreshAll(token);
      return updated;
    },
    [token, refreshAll]
  );

  const handleDeleteKey = useCallback(
    async (keyId: string) => {
      await api.deleteKey(keyId, token);
      await refreshAll(token);
    },
    [token, refreshAll]
  );

  const handleSavePolicy = useCallback(
    async (payload: GuardrailPolicyPayload) => {
      const saved = payload.policy_id
        ? await api.updatePolicy(payload.policy_id, payload, token)
        : await api.savePolicy(payload, token);
      await refreshAll(token);
      return saved;
    },
    [token, refreshAll]
  );

  const handleDeletePolicy = useCallback(
    async (policyId: string) => {
      await api.deletePolicy(policyId, token);
      await refreshAll(token);
    },
    [token, refreshAll]
  );

  const handleCreateUpstream = useCallback(
    async (payload: UpstreamCreatePayload) => {
      const created = await api.createUpstream(payload, token);
      await refreshAll(token);
      return created;
    },
    [token, refreshAll]
  );

  const handleDeleteUpstream = useCallback(
    async (upstreamId: string) => {
      await api.deleteUpstream(upstreamId, token);
      await refreshAll(token);
    },
    [token, refreshAll]
  );

  const handleTestUpstream = useCallback(
    async (upstreamId: string) => {
      const res = await api.testUpstream(upstreamId, token);
      await refreshAll(token);
      return res;
    },
    [token, refreshAll]
  );

  const handleScanModels = useCallback(
    async (payload: UpstreamModelScanPayload) => {
      return api.scanUpstreamModels(payload, token);
    },
    [token]
  );

  const handleImportSuite = useCallback(async () => {
    const res = await api.importSuiteVault(token);
    await refreshAll(token);
    return res;
  }, [token, refreshAll]);

  const handleFilterLogs = useCallback(
    async (filters: AuditLogFilters) => {
      const filtered = await api.listAuditLogs(filters, token);
      setLogs(filtered);
      return filtered;
    },
    [token]
  );

  const endpointDisplay = useMemo(() => {
    try {
      const u = new URL(API_BASE);
      return `:${u.port || (u.protocol === "https:" ? "443" : "80")}/v1`;
    } catch {
      return ":8004/v1";
    }
  }, []);

  const copyEndpoint = async () => {
    try {
      await navigator.clipboard.writeText(`${API_BASE}/v1`);
      setCopiedEndpoint(true);
      notify("info", `Copied ${API_BASE}/v1`);
      window.setTimeout(() => setCopiedEndpoint(false), 1800);
    } catch {
      notify("error", "Clipboard access unavailable.");
    }
  };

  const activeNavMeta = NAV_ITEMS.find((i) => i.id === nav) || NAV_ITEMS[0];

  return (
    <div className="flex min-h-screen w-full bg-[var(--bg-app)] text-[var(--text-primary)]">
      {/* Sticky Left Sidebar */}
      <aside
        className={`sticky top-0 flex h-screen shrink-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] transition-[width] duration-200 ease-out ${
          sidebarCollapsed ? "w-[68px]" : "w-[228px]"
        }`}
      >
        {/* Monogram + Top-Right Collapse Toggle */}
        <div className="flex h-14 items-center justify-between gap-2 px-3 border-b border-[var(--border-hairline)]">
          <button
            type="button"
            onClick={() => setNav("overview")}
            className="flex items-center gap-2.5 min-w-0 cursor-pointer text-left"
            title="Enterprise AI Gateway"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[var(--cta-bg)] text-[var(--cta-fg)] text-[12px] font-semibold tracking-tight">
              EG
            </span>
            {!sidebarCollapsed && (
              <div className="min-w-0 leading-tight">
                <div className="truncate text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                  AI Gateway
                </div>
                <div className="truncate text-[11px] text-[var(--text-muted)]">
                  Sovereign proxy
                </div>
              </div>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>

        {/* Navigation Links */}
        <nav
          aria-label="Gateway sections"
          className="flex-1 overflow-y-auto px-2.5 py-3 space-y-0.5"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = nav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setNav(item.id)}
                title={sidebarCollapsed ? item.label : undefined}
                aria-current={active ? "page" : undefined}
                className={`relative w-full flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13px] cursor-pointer transition-colors ${
                  sidebarCollapsed ? "justify-center" : ""
                } ${
                  active
                    ? "font-medium text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sidebar-active-pill"
                    transition={EXECUTIVE_SPRING}
                    className="absolute inset-0 -z-0 rounded-[10px] bg-[var(--bg-surface)] border border-[var(--border-hairline)]"
                    style={{ boxShadow: "0 1px 2px rgba(24,24,27,0.04)" }}
                  />
                )}
                <Icon
                  className={`relative z-10 h-4 w-4 shrink-0 ${
                    active ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                  }`}
                />
                {!sidebarCollapsed && (
                  <span className="relative z-10 truncate">{item.label}</span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom spacer keeps sidebar clean above dev overlays */}
        <div className="h-12 shrink-0" aria-hidden="true" />
      </aside>

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky Frosted Topbar */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-app)]/82 px-5 backdrop-blur-md">
          {/* Breadcrumbs */}
          <div className="flex items-center gap-1.5 min-w-0 text-[13px]">
            <span className="hidden sm:inline shrink-0 whitespace-nowrap text-[var(--text-muted)]">
              AI Gateway
            </span>
            <ChevronRight className="hidden sm:inline h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <span className="font-semibold tracking-[-0.01em] text-[var(--text-primary)] truncate">
              {activeNavMeta.label}
            </span>
          </div>

          {/* Right Utility Actions */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={copyEndpoint}
              title={`Copy OpenAI-compatible base URL: ${API_BASE}/v1`}
              className="btn-secondary hidden lg:inline-flex h-8 items-center gap-1.5 rounded-[9px] px-2.5 text-[11.5px] font-mono tabular-nums"
            >
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{
                  backgroundColor:
                    apiHealthy === true
                      ? "var(--status-ok)"
                      : apiHealthy === false
                      ? "var(--status-danger)"
                      : "var(--text-muted)",
                }}
              />
              <span className="text-[var(--text-primary)]">{endpointDisplay}</span>
              {copiedEndpoint ? (
                <Check className="h-3 w-3 text-[var(--accent)]" />
              ) : (
                <Copy className="h-3 w-3 text-[var(--text-muted)]" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="btn-secondary hidden md:inline-flex h-8 items-center gap-2 rounded-[9px] px-2.5 text-[12px] text-[var(--text-muted)]"
            >
              <Search className="h-3.5 w-3.5" />
              <span>Jump or run...</span>
              <kbd className="ml-2 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                Ctrl+K
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command palette"
              className="btn-secondary inline-flex md:hidden h-8 w-8 shrink-0 p-0 items-center justify-center rounded-[9px] text-[var(--text-secondary)]"
            >
              <Search className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => void refreshAll(token)}
              aria-label="Refresh telemetry"
              title="Refresh telemetry"
              className="btn-secondary inline-flex h-8 w-8 shrink-0 p-0 items-center justify-center rounded-[9px] text-[var(--text-secondary)]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
              title={isDark ? "Switch to light mode" : "Switch to dark mode"}
              className="btn-secondary inline-flex h-8 w-8 shrink-0 p-0 items-center justify-center rounded-[9px] text-[var(--text-secondary)]"
            >
              {isDark ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
            </button>

            {userEmail ? (
              <div className="flex items-center gap-1.5 pl-1">
                <span className="hidden lg:inline-flex items-center gap-1.5 rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 h-8 text-[12px] text-[var(--text-secondary)] max-w-[180px] truncate">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
                  <span className="truncate">{userEmail}</span>
                </span>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="btn-secondary inline-flex h-8 items-center gap-1.5 rounded-[9px] px-2.5 text-[12px] font-medium"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Sign out</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAuthOpen(true)}
                className="btn-primary inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[12px] font-medium"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>Sign in (Live Sync)</span>
              </button>
            )}
          </div>
        </header>

        {/* Active View Workspace */}
        <main className="mx-auto w-full max-w-[1440px] flex-1 px-5 py-6">
          {loadError && !loading && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--status-danger-bg)] px-4 py-3 text-[12.5px] text-[var(--status-danger)]">
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  Control plane unreachable ({API_BASE}): {loadError}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void refreshAll(token)}
                className="btn-secondary h-7 rounded-lg px-2.5 text-[12px] font-medium"
              >
                Retry
              </button>
            </div>
          )}

          <AnimatePresence mode="wait">
            <FocusStage stageKey={nav}>
              {nav === "overview" && (
                <OverviewView
                  overview={overview}
                  loading={loading}
                  onOpenPlayground={() => setNav("playground")}
                  onDownloadCsv={handleDownloadCsv}
                  onDownloadPdf={handleDownloadPdf}
                />
              )}

              {nav === "playground" && (
                <PlaygroundView
                  keysList={keys}
                  onRun={(payload) => api.runPlayground(payload, token)}
                  onAfterRun={() => {
                    void refreshAll(token);
                  }}
                  notify={notify}
                />
              )}

              {nav === "keys" && (
                <VirtualKeysView
                  keysList={keys}
                  policies={policies}
                  onCreate={handleCreateKey}
                  onUpdate={async (keyId, payload) => {
                    await handleUpdateKey(
                      keyId,
                      payload as unknown as VirtualKeyUpdatePayload
                    );
                  }}
                  onDelete={handleDeleteKey}
                  notify={notify}
                />
              )}

              {nav === "guardrails" && (
                <GuardrailsView
                  policies={policies}
                  onSave={async (policy) => {
                    await handleSavePolicy(
                      policy as unknown as GuardrailPolicyPayload
                    );
                  }}
                  onDelete={handleDeletePolicy}
                  notify={notify}
                />
              )}

              {nav === "upstreams" && (
                <UpstreamsView
                  upstreams={upstreams}
                  onCreate={async (payload) => {
                    await handleCreateUpstream(
                      payload as unknown as UpstreamCreatePayload
                    );
                  }}
                  onDelete={handleDeleteUpstream}
                  onTest={async (upstreamId) => {
                    const res = await handleTestUpstream(upstreamId);
                    return {
                      ok: Boolean(res.ok),
                      latency_ms: res.latency_ms ?? 0,
                      detail: res.detail || (res.ok ? "Connected" : "Failed"),
                    };
                  }}
                  onScan={async (payload) => {
                    const res = await handleScanModels(
                      payload as unknown as UpstreamModelScanPayload
                    );
                    const providerLabel = String(
                      (payload as Record<string, unknown>).provider || "provider"
                    );
                    return {
                      models: (res.models || []).map((id) => ({
                        id,
                        label: id,
                        meta: providerLabel,
                      })),
                    };
                  }}
                  onImportSuite={async () => {
                    await handleImportSuite();
                  }}
                  notify={notify}
                />
              )}

              {nav === "audit" && (
                <AuditLogsView
                  logs={logs}
                  keysList={keys}
                  onFilter={async (filters) => {
                    await handleFilterLogs({
                      ...filters,
                      status: filters.status as AuditLogFilters["status"],
                    });
                  }}
                  onDownloadCsv={handleDownloadCsv}
                  notify={notify}
                />
              )}
            </FocusStage>
          </AnimatePresence>
        </main>
      </div>

      {/* Command Palette */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={(view) => setNav(view)}
        onToggleTheme={toggleTheme}
        isDark={isDark}
      />

      {/* Auth Modal */}
      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onSuccess={(email) => {
          setUserEmail(email);
          notify("success", `Live sync connected as ${email}`);
        }}
        notify={notify}
      />

      {/* Animated Frosted Toast Stack */}
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-5 right-5 z-[110] flex w-full max-w-[360px] flex-col gap-2 px-4 sm:px-0"
      >
        <AnimatePresence>
          {toasts.map((t) => {
            const Icon =
              t.type === "success"
                ? CheckCircle2
                : t.type === "error"
                ? AlertCircle
                : Info;
            const iconColor =
              t.type === "success"
                ? "var(--status-ok)"
                : t.type === "error"
                ? "var(--status-danger)"
                : "var(--text-secondary)";
            return (
              <motion.div
                key={t.id}
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.96 }}
                transition={{ duration: 0.18, ease: FOCUS_EASE }}
                className="pointer-events-auto glass-panel flex items-center gap-2.5 rounded-[12px] px-3.5 py-2.5 text-[12.5px] font-medium text-[var(--text-primary)]"
              >
                <Icon
                  className="h-4 w-4 shrink-0"
                  style={{ color: iconColor }}
                />
                <span className="min-w-0 leading-snug">{t.message}</span>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </div>
  );
}

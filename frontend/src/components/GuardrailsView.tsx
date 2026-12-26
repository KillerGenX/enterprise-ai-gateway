"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  ShieldCheck,
  Plus,
  Trash2,
  X,
  Save,
  Loader2,
  Globe,
  Database,
  Lock,
  Check,
} from "lucide-react";
import {
  ALL_PII_ENTITIES,
  type GuardrailPolicy,
  type PiiAction,
  type PiiEntityType,
} from "@/lib/types";
import {
  ConfirmButton,
  SegmentedControl,
  StyledSelect,
} from "@/components/ui/MotionPrimitives";

export interface GuardrailsViewProps {
  policies: GuardrailPolicy[];
  onSave: (policy: GuardrailPolicy) => Promise<void>;
  onDelete: (policyId: string) => Promise<void>;
  notify: (type: "success" | "error" | "info", msg: string) => void;
}

const PII_ACTION_META: Record<
  PiiAction,
  { label: string; summary: string; detail: string }
> = {
  audit_only: {
    label: "Audit Only",
    summary: "Log without modifying",
    detail:
      "Prompts pass through unchanged to the upstream provider. Detected UU PDP entities are recorded in the immutable audit ledger for compliance monitoring.",
  },
  auto_redact: {
    label: "Auto-Redact",
    summary: "Mask before routing",
    detail:
      "Sensitive values are replaced with deterministic placeholders (such as [NIK_REDACTED] or [NPWP_REDACTED]) before leaving the gateway boundary.",
  },
  hard_block: {
    label: "Hard Block",
    summary: "Reject with HTTP 403",
    detail:
      "Requests containing any enabled PII entity are immediately rejected before calling an upstream model, with a full trace logged for CISO review.",
  },
};

const PII_ENTITY_META: Record<PiiEntityType, { label: string; hint: string }> = {
  NIK: { label: "NIK", hint: "16-digit ID" },
  NPWP: { label: "NPWP", hint: "Tax ID" },
  BANK_OR_CARD: { label: "BANK_OR_CARD", hint: "Account / card" },
  EMAIL: { label: "EMAIL", hint: "Email address" },
  PHONE_ID: { label: "PHONE_ID", hint: "+62 / 08 phone" },
  IPV4: { label: "IPV4", hint: "IPv4 address" },
  API_SECRET: { label: "API_SECRET", hint: "Tokens / keys" },
};

const CACHE_TTL_OPTIONS = [
  { value: "0", label: "Off" },
  { value: "300", label: "5 min" },
  { value: "600", label: "10 min" },
  { value: "900", label: "15 min" },
  { value: "1800", label: "30 min" },
  { value: "3600", label: "1 hour" },
  { value: "21600", label: "6 hours" },
  { value: "86400", label: "24 hours" },
];

const TOPIC_SUGGESTIONS = [
  "insider trading",
  "salary payroll dump",
  "credential harvesting",
  "regulatory evasion",
];

function makeNewDraft(): GuardrailPolicy {
  return {
    policy_id: "",
    name: "New Guardrail Policy",
    description: "",
    pii_action: "auto_redact",
    pii_entities: [...ALL_PII_ENTITIES],
    injection_guard: true,
    injection_threshold: 55,
    blocked_topics: [],
    require_sovereign_for_pii: false,
    cache_enabled: true,
    cache_ttl_sec: 3600,
    updated_at: "",
  };
}

function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-[var(--border-hairline)] transition-colors cursor-pointer"
      style={{
        backgroundColor: checked ? "var(--accent)" : "var(--bg-subtle)",
      }}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${
          checked ? "translate-x-[18px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}

export default function GuardrailsView({
  policies,
  onSave,
  onDelete,
  notify,
}: GuardrailsViewProps) {
  const [selectedId, setSelectedId] = useState<string>(
    () => policies[0]?.policy_id || "__new__"
  );
  const [draft, setDraft] = useState<GuardrailPolicy>(() =>
    policies[0] ? { ...policies[0] } : makeNewDraft()
  );
  const [topicInput, setTopicInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Sync selection if policies list changes externally
  useEffect(() => {
    if (selectedId === "__new__") return;
    const found = policies.find((p) => p.policy_id === selectedId);
    if (found) {
      setDraft({ ...found, pii_entities: [...found.pii_entities], blocked_topics: [...found.blocked_topics] });
    } else if (policies.length > 0) {
      setSelectedId(policies[0].policy_id);
      setDraft({
        ...policies[0],
        pii_entities: [...policies[0].pii_entities],
        blocked_topics: [...policies[0].blocked_topics],
      });
    } else {
      setSelectedId("__new__");
      setDraft(makeNewDraft());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [policies]);

  const selectPolicy = (policy: GuardrailPolicy) => {
    setSelectedId(policy.policy_id);
    setDraft({
      ...policy,
      pii_entities: [...policy.pii_entities],
      blocked_topics: [...policy.blocked_topics],
    });
    setTopicInput("");
  };

  const startNewPolicy = () => {
    setSelectedId("__new__");
    setDraft(makeNewDraft());
    setTopicInput("");
  };

  const original = useMemo(
    () => policies.find((p) => p.policy_id === selectedId) || null,
    [policies, selectedId]
  );

  const isDirty = useMemo(() => {
    if (selectedId === "__new__") return true;
    if (!original) return false;
    return JSON.stringify(draft) !== JSON.stringify(original);
  }, [draft, original, selectedId]);

  const toggleEntity = (entity: PiiEntityType) => {
    setDraft((prev) => {
      const exists = prev.pii_entities.includes(entity);
      const next = exists
        ? prev.pii_entities.filter((e) => e !== entity)
        : [...prev.pii_entities, entity];
      return { ...prev, pii_entities: next };
    });
  };

  const addTopic = (raw: string) => {
    const clean = raw.trim().toLowerCase();
    if (!clean) return;
    setDraft((prev) => {
      if (prev.blocked_topics.some((t) => t.toLowerCase() === clean)) {
        return prev;
      }
      return { ...prev, blocked_topics: [...prev.blocked_topics, clean] };
    });
    setTopicInput("");
  };

  const removeTopic = (topic: string) => {
    setDraft((prev) => ({
      ...prev,
      blocked_topics: prev.blocked_topics.filter((t) => t !== topic),
    }));
  };

  const handleSave = async () => {
    const cleanName = draft.name.trim();
    if (cleanName.length < 2) {
      notify("error", "Policy name must be at least 2 characters.");
      return;
    }
    setSaving(true);
    try {
      await onSave({
        ...draft,
        name: cleanName,
        description: draft.description.trim(),
        cache_ttl_sec: draft.cache_enabled ? draft.cache_ttl_sec : 0,
      });
      notify("success", `Guardrail policy "${cleanName}" saved.`);
      if (selectedId === "__new__") {
        // Parent will refresh policies; effect updates state once synced
        setSelectedId("");
      }
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to save policy."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (selectedId === "__new__") {
      if (policies[0]) selectPolicy(policies[0]);
      return;
    }
    if (policies.length <= 1) return;
    setDeleting(true);
    try {
      await onDelete(selectedId);
      notify("success", `Deleted policy "${draft.name}".`);
    } catch (err) {
      notify(
        "error",
        err instanceof Error ? err.message : "Failed to delete policy."
      );
    } finally {
      setDeleting(false);
    }
  };

  const thresholdTone =
    draft.injection_threshold <= 35
      ? "Strict"
      : draft.injection_threshold <= 65
      ? "Balanced"
      : "Permissive";

  const piiMeta = PII_ACTION_META[draft.pii_action];
  const deleteDisabled =
    deleting || (selectedId !== "__new__" && policies.length <= 1);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)]">
            UU PDP Guardrails
          </h1>
          <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
            Configure privacy enforcement, prompt injection defense, data residency locks, and semantic caching per policy.
          </p>
        </div>
        <button
          type="button"
          onClick={startNewPolicy}
          className="btn-secondary inline-flex items-center gap-1.5 shrink-0"
        >
          <Plus className="h-4 w-4" />
          New policy
        </button>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-[296px_1fr] gap-5 items-start">
        {/* Left Policy Selector Rail */}
        <div className="surface-card overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-hairline)]">
            <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
              Policies
            </span>
            <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
              {policies.length}
            </span>
          </div>

          <div className="divide-y divide-[var(--border-hairline)]">
            {policies.map((pol) => {
              const active = selectedId === pol.policy_id;
              const dotColor =
                pol.pii_action === "hard_block"
                  ? "#E11D48"
                  : pol.pii_action === "auto_redact"
                  ? "#D97706"
                  : "var(--accent)";
              return (
                <button
                  key={pol.policy_id}
                  type="button"
                  onClick={() => selectPolicy(pol)}
                  className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--bg-subtle)]"
                      : "hover:bg-[var(--bg-subtle)]/50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="h-2 w-2 rounded-full shrink-0"
                        style={{ backgroundColor: dotColor }}
                      />
                      <span
                        className={`text-[13px] truncate ${
                          active
                            ? "font-semibold text-[var(--text-primary)]"
                            : "font-medium text-[var(--text-secondary)]"
                        }`}
                      >
                        {pol.name}
                      </span>
                    </div>
                    {active && (
                      <Check className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                    )}
                  </div>
                  <div className="mt-1.5 pl-4 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
                    <span>{PII_ACTION_META[pol.pii_action]?.label || pol.pii_action}</span>
                    <span>·</span>
                    <span className="tabular-nums">
                      {pol.pii_entities.length} PII entities
                    </span>
                    {pol.require_sovereign_for_pii && (
                      <>
                        <span>·</span>
                        <span className="text-[var(--accent)]">SEA lock</span>
                      </>
                    )}
                  </div>
                </button>
              );
            })}

            {selectedId === "__new__" && (
              <div className="px-4 py-3.5 bg-[var(--bg-subtle)]">
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-[var(--accent)] shrink-0" />
                  <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                    {draft.name || "New Policy"}
                  </span>
                  <span className="ml-auto rounded-md bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                    Draft
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-[var(--border-hairline)] p-2.5">
            <button
              type="button"
              onClick={startNewPolicy}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              New policy
            </button>
          </div>
        </div>

        {/* Right Policy Editor */}
        <div className="surface-card overflow-hidden">
          {/* Identity */}
          <div className="p-5 border-b border-[var(--border-hairline)] space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
                <h2 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                  {selectedId === "__new__" ? "Create guardrail policy" : draft.name}
                </h2>
              </div>
              {isDirty && (
                <span className="rounded-full bg-[var(--status-warn-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-warn)]">
                  Unsaved changes
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                  Policy name
                </label>
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, name: e.target.value }))
                  }
                  placeholder="e.g. Strict UU PDP Banking"
                  className="input-field mt-1.5 w-full"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                  Description
                </label>
                <input
                  type="text"
                  value={draft.description}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      description: e.target.value,
                    }))
                  }
                  placeholder="Where and why this policy applies"
                  className="input-field mt-1.5 w-full"
                />
              </div>
            </div>
          </div>

          {/* UU PDP PII Action */}
          <div className="p-5 border-b border-[var(--border-hairline)] space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  UU PDP PII enforcement action
                </h3>
                <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                  Decide how the gateway responds when sensitive Indonesian personal data appears in a prompt.
                </p>
              </div>
              <SegmentedControl<PiiAction>
                layoutGroup="guardrail-pii-action"
                size="sm"
                value={draft.pii_action}
                onChange={(next) =>
                  setDraft((prev) => ({ ...prev, pii_action: next }))
                }
                options={[
                  { id: "audit_only", label: "Audit Only" },
                  { id: "auto_redact", label: "Auto-Redact" },
                  { id: "hard_block", label: "Hard Block" },
                ]}
              />
            </div>

            <div className="rounded-xl bg-[var(--bg-subtle)] px-4 py-3 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
              <span className="font-semibold text-[var(--text-primary)]">
                {piiMeta.label} — {piiMeta.summary}.
              </span>{" "}
              {piiMeta.detail}
            </div>
          </div>

          {/* 7 Indonesian UU PDP PII Entities */}
          <div className="p-5 border-b border-[var(--border-hairline)] space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  Protected PII entities
                </h3>
                <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                  Select which Indonesian UU PDP identifiers trigger inspection ({draft.pii_entities.length} of {ALL_PII_ENTITIES.length} active).
                </p>
              </div>
              <div className="flex items-center gap-2 text-[11.5px]">
                <button
                  type="button"
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      pii_entities: [...ALL_PII_ENTITIES],
                    }))
                  }
                  className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                >
                  Select all
                </button>
                <span className="text-[var(--border-strong)]">·</span>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, pii_entities: [] }))
                  }
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {ALL_PII_ENTITIES.map((entity) => {
                const active = draft.pii_entities.includes(entity);
                const meta = PII_ENTITY_META[entity];
                return (
                  <button
                    key={entity}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleEntity(entity)}
                    className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-[12px] transition-colors cursor-pointer ${
                      active
                        ? "bg-[var(--text-primary)] text-[var(--bg-surface)] border-[var(--text-primary)]"
                        : "bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-hairline)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    <span className="font-mono font-medium">{meta.label}</span>
                    <span
                      className={`text-[11px] ${
                        active ? "opacity-75" : "text-[var(--text-muted)]"
                      }`}
                    >
                      {meta.hint}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Prompt Injection Firewall & Sovereign Residency */}
          <div className="divide-y divide-[var(--border-hairline)] border-b border-[var(--border-hairline)]">
            {/* Injection Firewall */}
            <div className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-2.5">
                  <Lock className="h-4 w-4 mt-0.5 text-[var(--text-secondary)] shrink-0" />
                  <div>
                    <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      Prompt injection firewall
                    </h3>
                    <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                      Blocks jailbreaks, instruction overrides, and system prompt extraction attempts above the risk threshold.
                    </p>
                  </div>
                </div>
                <ToggleSwitch
                  checked={draft.injection_guard}
                  onChange={(next) =>
                    setDraft((prev) => ({ ...prev, injection_guard: next }))
                  }
                  label="Toggle prompt injection firewall"
                />
              </div>

              {draft.injection_guard && (
                <div className="pl-6.5 space-y-2">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-[var(--text-secondary)]">
                      Block threshold ({thresholdTone})
                    </span>
                    <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                      {draft.injection_threshold} / 100
                    </span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    step={5}
                    value={draft.injection_threshold}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        injection_threshold: Number(e.target.value),
                      }))
                    }
                    className="precision-slider w-full"
                  />
                  <div className="flex justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
                    <span>10 · Strictest</span>
                    <span>55 · Balanced</span>
                    <span>100 · High-confidence only</span>
                  </div>
                </div>
              )}
            </div>

            {/* Data Residency */}
            <div className="p-5 flex items-start justify-between gap-4">
              <div className="flex items-start gap-2.5">
                <Globe className="h-4 w-4 mt-0.5 text-[var(--text-secondary)] shrink-0" />
                <div>
                  <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                    Require Sovereign / SEA endpoint for PII
                  </h3>
                  <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                    When PII is detected in a request, route exclusively to{" "}
                    <code className="font-mono text-[11.5px] text-[var(--text-secondary)]">
                      asia_southeast
                    </code>{" "}
                    or{" "}
                    <code className="font-mono text-[11.5px] text-[var(--text-secondary)]">
                      sovereign_private
                    </code>{" "}
                    upstreams.
                  </p>
                </div>
              </div>
              <ToggleSwitch
                checked={draft.require_sovereign_for_pii}
                onChange={(next) =>
                  setDraft((prev) => ({
                    ...prev,
                    require_sovereign_for_pii: next,
                  }))
                }
                label="Require Sovereign or SEA endpoint for PII"
              />
            </div>
          </div>

          {/* Blocked Topics */}
          <div className="p-5 border-b border-[var(--border-hairline)] space-y-3">
            <div>
              <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                Blocked topics
              </h3>
              <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                Add keywords or compliance phrases that should be blocked before reaching an LLM. Press Enter to add.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={topicInput}
                onChange={(e) => setTopicInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addTopic(topicInput);
                  }
                }}
                placeholder="Type a blocked topic and press Enter..."
                className="input-field flex-1"
              />
              <button
                type="button"
                onClick={() => addTopic(topicInput)}
                className="btn-secondary shrink-0"
              >
                Add
              </button>
            </div>

            {draft.blocked_topics.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {draft.blocked_topics.map((topic) => (
                  <span
                    key={topic}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--bg-subtle)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)]"
                  >
                    <span>{topic}</span>
                    <button
                      type="button"
                      onClick={() => removeTopic(topic)}
                      aria-label={`Remove ${topic}`}
                      className="text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer transition-colors"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[11.5px] text-[var(--text-muted)] mr-1">
                  Quick add:
                </span>
                {TOPIC_SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => addTopic(s)}
                    className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                  >
                    + {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Semantic Prompt Cache */}
          <div className="p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              <Database className="h-4 w-4 mt-0.5 text-[var(--text-secondary)] shrink-0" />
              <div>
                <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  Semantic prompt cache
                </h3>
                <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                  Serve repeat prompts from cache at zero token cost and record avoided spend in FinOps.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="w-[126px]">
                <StyledSelect
                  ariaLabel="Cache TTL"
                  disabled={!draft.cache_enabled}
                  value={String(draft.cache_enabled ? draft.cache_ttl_sec : 0)}
                  onChange={(val) => {
                    const sec = Number(val);
                    setDraft((prev) => ({
                      ...prev,
                      cache_enabled: sec > 0,
                      cache_ttl_sec: sec,
                    }));
                  }}
                  options={CACHE_TTL_OPTIONS}
                />
              </div>
              <ToggleSwitch
                checked={draft.cache_enabled}
                onChange={(next) =>
                  setDraft((prev) => ({
                    ...prev,
                    cache_enabled: next,
                    cache_ttl_sec: next
                      ? prev.cache_ttl_sec > 0
                        ? prev.cache_ttl_sec
                        : 3600
                      : 0,
                  }))
                }
                label="Toggle semantic prompt cache"
              />
            </div>
          </div>

          {/* Action Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 bg-[var(--bg-subtle)]/55 border-t border-[var(--border-hairline)]">
            <ConfirmButton
              disabled={deleteDisabled}
              confirmLabel="Delete policy?"
              title={
                policies.length <= 1
                  ? "At least one policy must remain"
                  : "Delete this policy"
              }
              onConfirm={handleDelete}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-500/35 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {selectedId === "__new__" ? "Discard draft" : "Delete policy"}
            </ConfirmButton>

            <div className="flex items-center gap-2.5">
              {original && isDirty && (
                <button
                  type="button"
                  onClick={() => selectPolicy(original)}
                  className="btn-secondary"
                >
                  Revert
                </button>
              )}
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="btn-primary inline-flex items-center gap-1.5 disabled:opacity-60"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save policy
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

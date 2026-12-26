"use client";

import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import {
  Search,
  LayoutDashboard,
  FlaskConical,
  KeyRound,
  ShieldCheck,
  Network,
  ScrollText,
  Moon,
  Sun,
  CornerDownLeft,
} from "lucide-react";

export type GatewayNavId =
  | "overview"
  | "playground"
  | "keys"
  | "guardrails"
  | "upstreams"
  | "audit";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (view: GatewayNavId) => void;
  onToggleTheme: () => void;
  isDark: boolean;
}

interface PaletteAction {
  id: string;
  label: string;
  hint: string;
  icon: React.ReactNode;
  onSelect: () => void;
}

export default function CommandPalette({
  open,
  onClose,
  onNavigate,
  onToggleTheme,
  isDark,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
    }
  }, [open]);

  const actions = useMemo<PaletteAction[]>(() => {
    const items: PaletteAction[] = [
      {
        id: "overview",
        label: "Overview",
        hint: "FinOps spend, cache savings, latency & traffic mix",
        icon: <LayoutDashboard className="h-4 w-4" />,
        onSelect: () => onNavigate("overview"),
      },
      {
        id: "playground",
        label: "Playground",
        hint: "Interactive UU PDP firewall & routing trace simulator",
        icon: <FlaskConical className="h-4 w-4" />,
        onSelect: () => onNavigate("playground"),
      },
      {
        id: "keys",
        label: "Virtual Keys",
        hint: "Per-app API keys, Rupiah budgets & RPM limits",
        icon: <KeyRound className="h-4 w-4" />,
        onSelect: () => onNavigate("keys"),
      },
      {
        id: "guardrails",
        label: "UU PDP Guardrails",
        hint: "PII redaction, injection defense & sovereign rules",
        icon: <ShieldCheck className="h-4 w-4" />,
        onSelect: () => onNavigate("guardrails"),
      },
      {
        id: "upstreams",
        label: "Upstreams",
        hint: "Vertex, Gemini & OpenAI provider pool & failover",
        icon: <Network className="h-4 w-4" />,
        onSelect: () => onNavigate("upstreams"),
      },
      {
        id: "audit",
        label: "Audit Logs",
        hint: "Immutable request ledger, traces & CSV exports",
        icon: <ScrollText className="h-4 w-4" />,
        onSelect: () => onNavigate("audit"),
      },
      {
        id: "theme",
        label: `Switch to ${isDark ? "Light" : "Dark"} mode`,
        hint: isDark
          ? "Warm archival ivory appearance"
          : "Warm obsidian appearance",
        icon: isDark ? (
          <Sun className="h-4 w-4" />
        ) : (
          <Moon className="h-4 w-4" />
        ),
        onSelect: onToggleTheme,
      },
    ];

    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter(
      (a) =>
        a.label.toLowerCase().includes(needle) ||
        a.hint.toLowerCase().includes(needle)
    );
  }, [isDark, onNavigate, onToggleTheme, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) =>
          actions.length > 0 ? (prev + 1) % actions.length : 0
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) =>
          actions.length > 0 ? (prev - 1 + actions.length) % actions.length : 0
        );
      } else if (e.key === "Enter" && actions[activeIndex]) {
        e.preventDefault();
        actions[activeIndex].onSelect();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, actions, activeIndex]);

  if (!mounted) return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[100] flex items-start justify-center px-4 pt-[12vh]">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0"
            style={{
              backgroundColor: "var(--scrim)",
              backdropFilter: "blur(4px)",
            }}
            onClick={onClose}
          />
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
            initial={{ opacity: 0, scale: 0.97, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: -6 }}
            transition={{ type: "spring", stiffness: 420, damping: 34 }}
            className="relative z-10 w-full max-w-[520px] overflow-hidden rounded-[16px] glass-panel"
          >
            <div className="flex items-center gap-3 border-b border-[var(--border-hairline)] px-4 py-3">
              <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <input
                autoFocus
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Jump to view or toggle appearance..."
                className="flex-1 bg-transparent border-none text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              <kbd className="hidden sm:inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                Esc
              </kbd>
            </div>

            <div className="max-h-[340px] overflow-y-auto p-1.5">
              {actions.map((action, idx) => {
                const active = idx === activeIndex;
                return (
                  <button
                    key={action.id}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      action.onSelect();
                      onClose();
                    }}
                    className={`w-full flex items-center justify-between gap-3 rounded-[10px] px-3 py-2.5 text-left cursor-pointer transition-colors ${
                      active
                        ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`shrink-0 ${
                          active
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        {action.icon}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                          {action.label}
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)] truncate">
                          {action.hint}
                        </div>
                      </div>
                    </div>
                    {active && (
                      <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    )}
                  </button>
                );
              })}

              {actions.length === 0 && (
                <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">
                  No matching views or commands.
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/55 px-4 py-2 text-[11px] text-[var(--text-muted)]">
              <span>Navigate with arrow keys</span>
              <span className="font-mono">Ctrl + K</span>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
}

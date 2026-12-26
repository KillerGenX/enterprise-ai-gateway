"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  motion,
  AnimatePresence,
  useSpring,
  useTransform,
} from "framer-motion";
import { X, Check, ChevronDown } from "lucide-react";

export const EXECUTIVE_SPRING = {
  type: "spring" as const,
  stiffness: 400,
  damping: 34,
};

export const FOCUS_EASE = [0.22, 1, 0.36, 1] as const;

/* -------------------------------------------------------------------------- */
/* AnimatedNumber — 60fps rolling spring counter                              */
/* -------------------------------------------------------------------------- */
export function AnimatedNumber({
  value,
  format,
  className,
}: {
  value: number;
  format: (n: number) => string;
  className?: string;
}) {
  const safeVal = Number.isFinite(value) ? value : 0;
  const spring = useSpring(safeVal, { stiffness: 180, damping: 28, mass: 0.8 });
  const display = useTransform(spring, (latest) =>
    format(Number.isFinite(latest) ? latest : 0)
  );
  const [rendered, setRendered] = useState(() => format(safeVal));

  useEffect(() => {
    spring.set(safeVal);
  }, [safeVal, spring]);

  useEffect(() => {
    return display.on("change", (v) => setRendered(v));
  }, [display]);

  return <span className={`tabular-nums ${className || ""}`}>{rendered}</span>;
}

/* -------------------------------------------------------------------------- */
/* FocusStage — Optical blur-dissolve transition                              */
/* -------------------------------------------------------------------------- */
export function FocusStage({
  stageKey,
  children,
  className,
}: {
  stageKey: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <motion.div
      key={stageKey}
      initial={{ opacity: 0, y: 6, filter: "blur(4px)" }}
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      exit={{ opacity: 0, y: -4, filter: "blur(3px)" }}
      transition={{ duration: 0.22, ease: FOCUS_EASE }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

/* -------------------------------------------------------------------------- */
/* SegmentedControl — Shared-layout spring sliding pill                       */
/* -------------------------------------------------------------------------- */
export interface SegmentOption<T extends string> {
  id: T;
  label: string;
  badge?: string | number;
  icon?: React.ReactNode;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  layoutGroup,
  size = "md",
  className,
}: {
  options: Array<SegmentOption<T>>;
  value: T;
  onChange: (next: T) => void;
  layoutGroup: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const padCls =
    size === "sm" ? "px-2.5 py-1 text-[12px]" : "px-3.5 py-1.5 text-[12.5px]";
  return (
    <div
      role="tablist"
      className={`inline-flex items-center gap-0.5 rounded-[11px] bg-[var(--bg-subtle)] p-1 border border-[var(--border-hairline)] ${className || ""}`}
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(opt.id)}
            className={`relative z-10 inline-flex items-center justify-center gap-1.5 rounded-[8px] font-medium whitespace-nowrap cursor-pointer transition-colors ${padCls} ${
              active
                ? "text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
            }`}
          >
            {active && (
              <motion.span
                layoutId={`segment-pill-${layoutGroup}`}
                transition={EXECUTIVE_SPRING}
                className="absolute inset-0 -z-10 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-hairline)]"
                style={{ boxShadow: "0 1px 3px rgba(24,24,27,0.06)" }}
              />
            )}
            {opt.icon && <span className="shrink-0 opacity-80">{opt.icon}</span>}
            <span>{opt.label}</span>
            {opt.badge !== undefined && opt.badge !== "" && (
              <span
                className={`font-mono text-[10.5px] tabular-nums rounded-md px-1.5 py-0.5 ${
                  active
                    ? "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                    : "text-[var(--text-muted)]"
                }`}
              >
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* SlideOverDrawer — Portalized frosted right-hand inspector drawer           */
/* -------------------------------------------------------------------------- */
export function SlideOverDrawer({
  open,
  onClose,
  title,
  subtitle,
  widthClass = "max-w-[460px]",
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  widthClass?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!mounted) return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[60] flex justify-end">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={onClose}
            className="absolute inset-0"
            style={{ backgroundColor: "var(--scrim)", backdropFilter: "blur(3px)" }}
          />
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ x: "100%", opacity: 0.85 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: "100%", opacity: 0.85 }}
            transition={EXECUTIVE_SPRING}
            className={`relative z-10 flex h-full w-full ${widthClass} flex-col glass-panel border-y-0 border-r-0 rounded-l-[18px]`}
          >
            <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[var(--border-hairline)]">
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)] truncate">
                  {title}
                </h3>
                {subtitle && (
                  <p className="mt-0.5 text-[12px] text-[var(--text-muted)] line-clamp-2">
                    {subtitle}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close drawer"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && (
              <div className="border-t border-[var(--border-hairline)] px-5 py-3.5 bg-[var(--bg-surface)]/85">
                {footer}
              </div>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
}

/* -------------------------------------------------------------------------- */
/* StyledSelect — Portalized custom dropdown (zero native <select> arrows)    */
/* -------------------------------------------------------------------------- */
export interface StyledSelectOption {
  value: string;
  label: string;
  hint?: string;
}

export function StyledSelect({
  value,
  onChange,
  options,
  className = "",
  disabled = false,
  ariaLabel,
  placeholder,
}: {
  value: string;
  onChange: (next: string) => void;
  options: StyledSelectOption[];
  className?: string;
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 180,
  });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.value === value);

  const openMenu = () => {
    if (disabled) return;
    if (btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      const menuEstH = Math.min(264, options.length * 38 + 12);
      const flipUp =
        r.bottom + menuEstH > window.innerHeight - 12 && r.top > menuEstH;
      setCoords({
        top: flipUp ? Math.max(8, r.top - menuEstH - 4) : r.bottom + 4,
        left: Math.min(r.left, window.innerWidth - Math.max(r.width, 168) - 8),
        width: Math.max(r.width, 156),
      });
    }
    setOpen((prev) => !prev);
  };

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      setOpen(false);
    };
    window.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open]);

  return (
    <div className={`relative inline-flex w-full items-center ${className}`}>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={openMenu}
        className="w-full inline-flex items-center justify-between gap-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-2 pl-3 pr-2.5 text-[12.5px] font-medium text-[var(--text-primary)] outline-none transition-colors hover:border-[var(--border-strong)] focus-visible:border-[var(--accent-border)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer text-left"
      >
        <span className="truncate">{selected?.label || placeholder || "Select..."}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              width: coords.width,
              zIndex: 90,
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
              boxShadow: "0 18px 40px -14px rgba(24,24,27,0.24)",
            }}
            className="max-h-[264px] overflow-y-auto rounded-xl border p-1"
          >
            {options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-left cursor-pointer transition-colors ${
                    isSelected
                      ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block truncate">{opt.label}</span>
                    {opt.hint && (
                      <span className="block truncate text-[11px] font-normal text-[var(--text-muted)]">
                        {opt.hint}
                      </span>
                    )}
                  </span>
                  {isSelected && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  )}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* ConfirmButton — Safe 2-click inline confirmation for destructive actions   */
/* -------------------------------------------------------------------------- */
export function ConfirmButton({
  onConfirm,
  children,
  confirmLabel = "Confirm?",
  className = "",
  confirmClassName = "",
  title,
  disabled = false,
}: {
  onConfirm: () => void | Promise<void>;
  children: React.ReactNode;
  confirmLabel?: string;
  className?: string;
  confirmClassName?: string;
  title?: string;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 3200);
    return () => window.clearTimeout(t);
  }, [armed]);

  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        if (!armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        void onConfirm();
      }}
      className={
        armed
          ? `inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-[var(--status-danger-bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--status-danger)] cursor-pointer transition-colors ${confirmClassName}`
          : className
      }
    >
      {armed ? confirmLabel : children}
    </button>
  );
}

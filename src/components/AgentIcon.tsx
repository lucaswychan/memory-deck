import React from "react";
import {
  Terminal,
  Sparkles,
  Feather,
  Cpu,
  Code2,
  Layers,
  Box,
  Bot,
  Check,
  AlertTriangle,
  X,
  Minus,
} from "lucide-react";

export function AgentIcon({ icon, className = "w-4 h-4" }: { icon: string; className?: string }) {
  switch (icon) {
    case "terminal":
      return <Terminal className={className} strokeWidth={1.75} />;
    case "sparkles":
      return <Sparkles className={className} strokeWidth={1.75} />;
    case "feather":
      return <Feather className={className} strokeWidth={1.75} />;
    case "cpu":
      return <Cpu className={className} strokeWidth={1.75} />;
    case "code":
      return <Code2 className={className} strokeWidth={1.75} />;
    case "layers":
      return <Layers className={className} strokeWidth={1.75} />;
    case "box":
      return <Box className={className} strokeWidth={1.75} />;
    default:
      return <Bot className={className} strokeWidth={1.75} />;
  }
}

export function StatusIndicator({ status, label }: { status: string; label?: string }) {
  const isOk = status === "ok" || status === "green";
  const isWarn = status === "warn" || status === "amber";
  const isErr = status === "error" || status === "red";

  const color = isOk
    ? "var(--ok)"
    : isWarn
    ? "var(--warn)"
    : isErr
    ? "var(--err)"
    : "var(--ink-3)";

  return (
    <span className="inline-flex items-center gap-1.5 text-xs" style={{ color }}>
      {isOk && <Check className="w-3.5 h-3.5 shrink-0" strokeWidth={2.2} />}
      {isWarn && <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />}
      {isErr && <X className="w-3.5 h-3.5 shrink-0" strokeWidth={2.2} />}
      {!isOk && !isWarn && !isErr && <Minus className="w-3 h-3 shrink-0 opacity-60" />}
      {label && <span className="font-medium">{label}</span>}
    </span>
  );
}

export function StatusDot({ status }: { status: string }) {
  const bg =
    status === "green" || status === "ok"
      ? "var(--ok)"
      : status === "amber" || status === "warn"
      ? "var(--warn)"
      : status === "red" || status === "error"
      ? "var(--err)"
      : "var(--hairline-strong)";
  return (
    <span
      className="inline-block w-2 h-2 rounded-full shrink-0"
      style={{ backgroundColor: bg }}
    />
  );
}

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
  CheckCircle2,
  AlertTriangle,
  XCircle,
  MinusCircle,
} from "lucide-react";

export function AgentIcon({ icon, className = "w-4 h-4" }: { icon: string; className?: string }) {
  switch (icon) {
    case "terminal":
      return <Terminal className={className} />;
    case "sparkles":
      return <Sparkles className={className} />;
    case "feather":
      return <Feather className={className} />;
    case "cpu":
      return <Cpu className={className} />;
    case "code":
      return <Code2 className={className} />;
    case "layers":
      return <Layers className={className} />;
    case "box":
      return <Box className={className} />;
    default:
      return <Bot className={className} />;
  }
}

export function StatusPill({
  status,
  label,
}: {
  status: string;
  label: string;
}) {
  const styles: Record<string, string> = {
    ok: "bg-emerald-500/12 text-emerald-300 border-emerald-500/25",
    green: "bg-emerald-500/12 text-emerald-300 border-emerald-500/25",
    warn: "bg-amber-500/12 text-amber-300 border-amber-500/25",
    amber: "bg-amber-500/12 text-amber-300 border-amber-500/25",
    error: "bg-rose-500/12 text-rose-300 border-rose-500/25",
    red: "bg-rose-500/12 text-rose-300 border-rose-500/25",
    na: "bg-slate-800/70 text-slate-400 border-slate-700/60",
    disabled: "bg-slate-800/70 text-slate-400 border-slate-700/60",
  };
  const cls = styles[status] ?? styles.na;

  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${cls}`}>
      {(status === "ok" || status === "green") && <CheckCircle2 className="w-3 h-3" />}
      {(status === "warn" || status === "amber") && <AlertTriangle className="w-3 h-3" />}
      {(status === "error" || status === "red") && <XCircle className="w-3 h-3" />}
      {(status === "na" || status === "disabled") && <MinusCircle className="w-3 h-3" />}
      <span>{label}</span>
    </span>
  );
}

export function StatusDot({ status }: { status: string }) {
  const color =
    status === "green" || status === "ok"
      ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]"
      : status === "amber" || status === "warn"
      ? "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.65)]"
      : status === "red" || status === "error"
      ? "bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.65)]"
      : "bg-slate-600";
  return <span className={`inline-block w-2 h-2 rounded-full ${color}`} />;
}

export function formatDate(value: string): string {
  return value ? value.slice(0, 10) : "-";
}

export function sourceBadge(source: string): { label: string; className: string } {
  if (!source) return { label: "unknown", className: "border-zinc-700 bg-zinc-900 text-zinc-400" };
  if (source === "synthetic") {
    return { label: "synthetic", className: "border-amber-800 bg-amber-950/30 text-amber-300" };
  }
  return { label: source, className: "border-green-800 bg-green-950/30 text-green-300" };
}

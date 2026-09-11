"use client";

// Specs are the backend's `name:period` strings. The backend validates them and decides which
// pane each belongs in, so this list is the only indicator knowledge the frontend holds.
export const INDICATOR_PRESETS = [
  { key: "sma:20", label: "SMA 20" },
  { key: "sma:50", label: "SMA 50" },
  { key: "sma:200", label: "SMA 200" },
  { key: "ema:20", label: "EMA 20" },
  { key: "rsi:14", label: "RSI 14" },
] as const;

export default function IndicatorPicker({
  value,
  onChange,
}: {
  value: string[];
  onChange: (next: string[]) => void;
}) {
  function toggle(key: string) {
    const selected = new Set(value);
    if (selected.has(key)) selected.delete(key);
    else selected.add(key);
    // Keep preset order, so the same selection always requests the same URL.
    onChange(INDICATOR_PRESETS.map((preset) => preset.key).filter((k) => selected.has(k)));
  }

  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Indicators">
      {INDICATOR_PRESETS.map((preset) => {
        const active = value.includes(preset.key);
        return (
          <button
            key={preset.key}
            type="button"
            aria-pressed={active}
            onClick={() => toggle(preset.key)}
            className={`rounded border px-2.5 py-1 text-xs font-medium ${
              active
                ? "border-blue-600 bg-blue-950/40 text-blue-200"
                : "border-zinc-700 text-zinc-400 hover:bg-zinc-800"
            }`}
          >
            {preset.label}
          </button>
        );
      })}
    </div>
  );
}

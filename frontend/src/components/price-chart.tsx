"use client";

// The only file in the app that imports lightweight-charts. Everything outside it deals in
// plain bars, indicator series, and fill markers, so the imperative canvas stays contained.

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineSeries,
  createChart,
  createSeriesMarkers,
  type MouseEventParams,
  type SeriesMarker,
  type Time,
} from "lightweight-charts";
import type { Bar, FillMarker, IndicatorSeries } from "@/lib/types";

const LINE_COLORS = ["#60a5fa", "#f59e0b", "#c084fc", "#34d399", "#f472b6", "#94a3b8"];
const PRICE_PANE = 0;
const OSCILLATOR_PANE = 1;
const TOOLTIP_WIDTH = 208;

// A stable default. A fresh `[]` on every render would change the effect's dependencies each
// time, tear the chart down and rebuild it, and the hover state update would loop forever.
const NO_MARKERS: FillMarker[] = [];

type Hover = { fills: FillMarker[]; x: number; y: number; flip: boolean };

export default function PriceChart({
  bars,
  indicators,
  markers = NO_MARKERS,
}: {
  bars: Bar[];
  indicators: IndicatorSeries[];
  markers?: FillMarker[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Hover | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Created and removed in the same effect, so React's dev-mode double invocation builds
    // one chart, removes it, and builds one again — never two stacked charts.
    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#18181b" },
        textColor: "#a1a1aa",
        panes: { separatorColor: "#3f3f46" },
      },
      grid: { vertLines: { color: "#27272a" }, horzLines: { color: "#27272a" } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#3f3f46" },
      timeScale: { borderColor: "#3f3f46" },
    });

    const candles = chart.addSeries(CandlestickSeries, {
      upColor: "#22c55e",
      downColor: "#ef4444",
      borderVisible: false,
      wickUpColor: "#22c55e",
      wickDownColor: "#ef4444",
    });
    candles.setData(bars);

    let hasOscillator = false;
    indicators.forEach((series, index) => {
      const pane = series.kind === "oscillator" ? OSCILLATOR_PANE : PRICE_PANE;
      hasOscillator ||= pane === OSCILLATOR_PANE;
      const line = chart.addSeries(
        LineSeries,
        {
          color: LINE_COLORS[index % LINE_COLORS.length],
          lineWidth: 2,
          title: series.key,
          priceLineVisible: false,
          lastValueVisible: false,
        },
        pane
      );
      line.setData(series.values);
    });
    if (hasOscillator) {
      const panes = chart.panes();
      panes[PRICE_PANE]?.setStretchFactor(3);
      panes[OSCILLATOR_PANE]?.setStretchFactor(1);
    }

    // Only bars that exist can carry a marker. The caller is told about any it could not
    // place, so dropping them here is not silent.
    const barTimes = new Set(bars.map((bar) => bar.time));
    const placed = markers.filter((marker) => barTimes.has(marker.time));
    createSeriesMarkers(candles, toSeriesMarkers(placed));

    const fillsByTime = new Map<string, FillMarker[]>();
    for (const fill of placed) {
      fillsByTime.set(fill.time, [...(fillsByTime.get(fill.time) ?? []), fill]);
    }

    // An arrow function, not a `function` declaration: TypeScript keeps the `container`
    // null-check narrowing inside arrows, but not inside hoisted declarations.
    const onCrosshairMove = (param: MouseEventParams<Time>) => {
      const fills = param.time === undefined ? undefined : fillsByTime.get(timeKey(param.time));
      if (!param.point || !fills) {
        setHover(null);
        return;
      }
      const flip = param.point.x > container.clientWidth - TOOLTIP_WIDTH - 24;
      setHover({ fills, x: param.point.x, y: param.point.y, flip });
    };
    chart.subscribeCrosshairMove(onCrosshairMove);

    return () => {
      chart.unsubscribeCrosshairMove(onCrosshairMove);
      chart.remove();
    };
  }, [bars, indicators, markers]);

  return (
    <div className="relative h-[28rem] w-full">
      <div ref={containerRef} className="h-full w-full" />
      {hover ? (
        <div
          className="pointer-events-none absolute z-10 space-y-2 rounded border border-zinc-700 bg-zinc-950/95 p-3 text-xs text-zinc-200 shadow-lg"
          style={{
            width: TOOLTIP_WIDTH,
            top: hover.y + 12,
            left: hover.flip ? hover.x - TOOLTIP_WIDTH - 12 : hover.x + 12,
          }}
        >
          {hover.fills.map((fill) => (
            <div key={fill.id}>
              <p className={fill.side === "buy" ? "font-semibold text-green-400" : "font-semibold text-red-400"}>
                {fill.side.toUpperCase()} {fill.quantity.toLocaleString()} @ {formatMoney(fill.price)}
              </p>
              <p className="text-zinc-400">Fees {formatMoney(fill.fees)}</p>
              {fill.side === "sell" ? (
                <p className={fill.pnl >= 0 ? "text-green-400" : "text-red-400"}>
                  Realized P&amp;L {formatMoney(fill.pnl)}
                </p>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function toSeriesMarkers(fills: FillMarker[]): SeriesMarker<Time>[] {
  // Markers must be in time order. The caller's fetch already is, but the component should
  // not depend on that to draw correctly.
  return [...fills]
    .sort((a, b) => a.time.localeCompare(b.time))
    .map((fill) => ({
      id: fill.id,
      time: fill.time,
      position: fill.side === "buy" ? "belowBar" : "aboveBar",
      shape: fill.side === "buy" ? "arrowUp" : "arrowDown",
      color: fill.side === "buy" ? "#22c55e" : "#ef4444",
    }));
}

/** The crosshair reports time in whichever of the library's three forms it holds. */
function timeKey(time: Time): string {
  if (typeof time === "string") return time;
  if (typeof time === "number") return new Date(time * 1000).toISOString().slice(0, 10);
  const month = String(time.month).padStart(2, "0");
  const day = String(time.day).padStart(2, "0");
  return `${time.year}-${month}-${day}`;
}

function formatMoney(value: number): string {
  return value.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

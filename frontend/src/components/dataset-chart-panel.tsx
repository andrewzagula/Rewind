"use client";

import { useEffect, useState } from "react";
import IndicatorPicker from "@/components/indicator-picker";
import PriceChart from "@/components/price-chart";
import { InlineProgress, SkeletonBlock } from "@/components/progress";
import { apiFetch } from "@/lib/api";
import type { BarsResponse, FillMarker } from "@/lib/types";

/**
 * Fetches a dataset's bars and indicators and draws them. Shared by the dataset page and the
 * run page; the run page adds fill markers and a date range.
 *
 * `markers` must keep a stable identity between renders (state, or useMemo). A new array
 * every render rebuilds the chart every render.
 */
export default function DatasetChartPanel({
  datasetId,
  start,
  end,
  markers,
}: {
  datasetId: string;
  start?: string;
  end?: string;
  markers?: FillMarker[];
}) {
  const [indicators, setIndicators] = useState<string[]>([]);
  const [data, setData] = useState<BarsResponse | null>(null);
  const [error, setError] = useState("");
  const [loadedKey, setLoadedKey] = useState("");

  const query = new URLSearchParams();
  if (start) query.set("start", start);
  if (end) query.set("end", end);
  if (indicators.length > 0) query.set("indicators", indicators.join(","));
  const url = `/api/v1/datasets/${datasetId}/bars?${query.toString()}`;

  useEffect(() => {
    // Ignore a response that arrives after the user has already asked for something else.
    let current = true;
    apiFetch<BarsResponse>(url)
      .then((response) => {
        if (!current) return;
        setData(response);
        setError("");
      })
      .catch((err: unknown) => {
        if (!current) return;
        setData(null);
        setError(err instanceof Error ? err.message : "Failed to load price data");
      })
      .finally(() => {
        if (current) setLoadedKey(url);
      });
    return () => {
      current = false;
    };
  }, [url]);

  const loading = loadedKey !== url;
  const barTimes = new Set(data?.bars.map((bar) => bar.time) ?? []);
  const unplaced = (markers ?? []).filter((marker) => !barTimes.has(marker.time)).length;

  return (
    <div className="rounded border border-zinc-800 bg-zinc-900 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <IndicatorPicker value={indicators} onChange={setIndicators} />
        {loading && data ? <InlineProgress label="Updating..." className="text-xs" /> : null}
      </div>

      {error ? (
        <p className="mt-4 rounded border border-red-800 bg-red-950 px-3 py-2 text-sm text-red-300">
          {error}
        </p>
      ) : !data ? (
        <SkeletonBlock className="mt-4 h-[28rem] w-full" />
      ) : data.bars.length === 0 ? (
        <p className="mt-4 rounded border border-zinc-800 bg-zinc-950 p-6 text-center text-sm text-zinc-400">
          No bars in this date range.
        </p>
      ) : (
        <div className="mt-4">
          <PriceChart bars={data.bars} indicators={data.indicators} markers={markers} />
        </div>
      )}

      {data && markers && unplaced > 0 ? (
        <p className="mt-3 text-xs text-amber-300">
          {unplaced} of {markers.length} fills fall on dates with no bar in this dataset and are
          not drawn.
        </p>
      ) : null}
    </div>
  );
}

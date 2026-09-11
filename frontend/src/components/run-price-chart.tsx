"use client";

import { useEffect, useState } from "react";
import DatasetChartPanel from "@/components/dataset-chart-panel";
import { apiFetch } from "@/lib/api";
import type { Dataset, FillMarker, ListResponse, Run, Trade } from "@/lib/types";

// The endpoint's own default is 100, which truncates silently at a number that looks like a
// plausible trade count. Ask for this many explicitly, and say so when a run has more.
export const MAX_CHART_TRADES = 1000;

/**
 * The run page's price chart: bars over the run's range, with every fill marked.
 *
 * The fills get their own fetch. The page's `trades` state is one sorted page of the table
 * below, and drawing that would show 25 fills that change whenever the table is paged.
 */
export default function RunPriceChart({
  run,
  dataset,
  start,
  end,
}: {
  run: Run;
  dataset: Dataset | null;
  start?: string;
  end?: string;
}) {
  const [markers, setMarkers] = useState<FillMarker[] | null>(null);
  const [tradeTotal, setTradeTotal] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!run.dataset_id) return;
    let current = true;
    const query = new URLSearchParams({
      limit: String(MAX_CHART_TRADES),
      offset: "0",
      sort_by: "timestamp",
      sort_dir: "asc",
    });
    apiFetch<ListResponse<Trade>>(`/api/v1/runs/${run.id}/trades?${query.toString()}`)
      .then((response) => {
        if (!current) return;
        setMarkers(response.items.map(toFillMarker));
        setTradeTotal(response.total);
      })
      .catch((err: unknown) => {
        if (current) setError(err instanceof Error ? err.message : "Failed to load fills");
      });
    return () => {
      current = false;
    };
  }, [run.id, run.dataset_id]);

  if (!run.dataset_id) {
    return (
      <p className="rounded border border-zinc-800 bg-zinc-900 p-4 text-sm text-zinc-400">
        This run is not linked to a dataset, so there are no bars to chart.
      </p>
    );
  }

  const staleDataset =
    Boolean(run.dataset_version && dataset?.checksum) && run.dataset_version !== dataset?.checksum;

  return (
    <div className="space-y-3">
      {staleDataset ? (
        <p className="rounded border border-amber-800 bg-amber-950/30 px-3 py-2 text-sm text-amber-300">
          This dataset has been re-fetched since the run. The bars below may differ from the
          ones the run actually traded on.
        </p>
      ) : null}
      {markers && tradeTotal > markers.length ? (
        <p className="text-sm text-amber-300">
          Showing the first {markers.length.toLocaleString()} of {tradeTotal.toLocaleString()}{" "}
          fills, in time order.
        </p>
      ) : null}
      {error ? (
        <p className="rounded border border-red-800 bg-red-950 px-3 py-2 text-sm text-red-300">
          {error}
        </p>
      ) : null}
      <DatasetChartPanel
        datasetId={run.dataset_id}
        start={start}
        end={end}
        markers={markers ?? undefined}
      />
    </div>
  );
}

// Same normalization as the run page's local toDateKey (frontend/src/app/runs/[id]/page.tsx):
// parse as a Date and take the UTC calendar day, falling back to the raw string's first 10
// characters if it doesn't parse.
function toDateKey(value: unknown): string {
  if (!value) return "";
  const parsed = new Date(String(value));
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function toFillMarker(trade: Trade): FillMarker {
  // Decimal columns arrive from the API as strings ("136.418175") despite the Trade type
  // saying number. Convert here, once, so the chart only ever sees numbers.
  return {
    id: trade.id,
    time: toDateKey(trade.timestamp),
    side: trade.side,
    quantity: Number(trade.quantity),
    price: Number(trade.price),
    fees: Number(trade.fees ?? 0),
    pnl: Number(trade.pnl),
  };
}

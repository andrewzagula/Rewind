"use client";

import Link from "next/link";
import { useChatContext } from "@/components/chat/chat-provider";
import { use, useEffect, useMemo, useState } from "react";
import DatasetChartPanel from "@/components/dataset-chart-panel";
import { InlineProgress, LoadingPanel } from "@/components/progress";
import { apiFetch } from "@/lib/api";
import { formatDate, sourceBadge } from "@/lib/dataset-format";
import type { Dataset } from "@/lib/types";

export default function DatasetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  useChatContext(useMemo(() => ({ type: "dataset", dataset_id: id }) as const, [id]));
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    apiFetch<Dataset>(`/api/v1/datasets/${id}`)
      .then((response) => {
        if (current) setDataset(response);
      })
      .catch((err: unknown) => {
        if (current) setError(err instanceof Error ? err.message : "Failed to load dataset");
      });
    return () => {
      current = false;
    };
  }, [id]);

  if (!dataset) {
    return (
      <div className="mx-auto w-full max-w-6xl px-6 py-10">
        {error ? (
          <p className="rounded border border-red-800 bg-red-950 px-3 py-2 text-sm text-red-300">
            {error}
          </p>
        ) : (
          <LoadingPanel>
            <InlineProgress label="Loading dataset..." />
          </LoadingPanel>
        )}
      </div>
    );
  }

  const badge = sourceBadge(dataset.source);

  return (
    <div className="mx-auto w-full max-w-6xl px-6 py-10">
      <Link href="/datasets" className="text-sm text-zinc-400 hover:text-zinc-200">
        &larr; Datasets
      </Link>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">{dataset.name}</h1>
        <span className={`rounded border px-2 py-0.5 text-xs font-medium ${badge.className}`}>
          {badge.label}
        </span>
      </div>

      <dl className="mt-6 grid grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-5">
        <Fact label="Symbols" value={dataset.symbols.join(", ")} />
        <Fact label="Timeframe" value={dataset.timeframe} />
        <Fact
          label="Range"
          value={`${formatDate(dataset.start_date)} to ${formatDate(dataset.end_date)}`}
        />
        <Fact label="Bars" value={dataset.row_count.toLocaleString()} />
        <Fact label="Checksum" value={dataset.checksum.slice(0, 12) || "-"} />
      </dl>

      <section className="mt-8">
        <DatasetChartPanel datasetId={dataset.id} />
      </section>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd className="mt-1 break-words font-medium text-zinc-100">{value}</dd>
    </div>
  );
}

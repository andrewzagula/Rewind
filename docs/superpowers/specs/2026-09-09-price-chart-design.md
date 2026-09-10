# Price Chart Design

Date: 2026-09-09
Status: Draft, awaiting review

## Goal

Give Rewind a price chart: candlesticks for any fetched dataset, SMA and EMA overlays with
an RSI pane below, and — when viewed in the context of a run — your actual fills marked on
the bars.

Rewind today has no front door. Every screen is post-hoc analysis of a run that already
happened: equity curves, drawdowns, metric tables, trade lists. You cannot look at a
symbol. You cannot see where your strategy bought. The execution model is the most careful
thing in the repo — next-open fills, slippage, SEC and FINRA fees, rejected orders — and
all of it is currently a table of numbers. This puts it on a chart.

Two goals fall out that are worth naming on their own:

1. **The chart and the engine share one definition of an indicator.** Not two that happen
   to agree.
2. **The execution model becomes visible.** A fill drawn on the bar after the signal is a
   one-glance explanation of `fill_mode: next_open` that no metrics table gives you.

## Non-goals

- Symbol search, screening, or watchlists. That is the other half of the research surface
  and gets its own spec.
- Intraday timeframes. `TIMEFRAME = "1d"` stays hardcoded.
- Drawing tools: trendlines, Fibonacci retracements, Gann fans.
- Indicators beyond SMA, EMA, and RSI.
- Replacing Recharts, which keeps rendering equity and drawdown.

## Background

The four shipped sample strategies are `BuyAndHoldStrategy`, `SMACrossoverStrategy`,
`RSIMeanReversionStrategy`, and `MomentumStrategy`. SMA and RSI are therefore both already
in use, and they are different animals: SMA overlays on price, RSI is a 0-100 oscillator
that needs its own pane. A chart without that second pane cannot explain a single trade
`RSIMeanReversionStrategy` makes.

Three pieces of the existing codebase make this cheaper than it looks:

- `engine/data_loader.load_bars` already reads Parquet through DuckDB with start and end
  filtering, ordered by timestamp. No new Parquet-reading code is needed.
- The backend already imports from `engine` in `backend/worker.py:65` and
  `backend/app/services/strategy_validation_service.py:27`. That boundary is established
  precedent, not a new decision.
- `Trade` stores `timestamp`, `side`, `price`, `quantity`, `pnl`, and `fees`, and
  `GET /api/v1/runs/{run_id}/trades` already serves them. Trade markers are a prop, not a
  feature.

What does not exist: anything that serves bars. `GET /api/v1/datasets` and
`GET /api/v1/datasets/{id}` return metadata only — source, date range, row count,
checksum. The OHLCV never leaves the backend.

## Design

### Indicators live in the engine

New module `engine/indicators.py`. Pure functions over a bars DataFrame:

```text
sma(series, period) -> series
ema(series, period) -> series
rsi(series, period) -> series
```

The placement is the point. `engine/` rather than `backend/app/services/` means strategies
can import them too, so the same `sma()` that draws the line on the chart is the one the
strategy calls to decide. Every sample strategy currently hand-rolls its own rolling mean,
which makes "the chart agrees with the engine" a hope rather than a guarantee. A shared
function makes it structural.

If the chart drew SMA(10) with one windowing convention while the strategy computed it with
another, the two would disagree by a bar, and the chart would quietly lie about your own
entries. That is the failure this module exists to prevent, and it is the reason indicators
are computed in the backend rather than by the charting library.

Each function returns null for its warm-up period — the first `period - 1` bars for a
moving average — never zero. Zero is a price, and a line that dives to the bottom of the
pane makes every early trade look insane.

**Migrating the four sample strategies to import from `engine.indicators`** is what turns
the parity from available to actual. It is four small files and it is separable; the module
ships either way.

### Bars API

```text
GET /api/v1/datasets/{dataset_id}/bars?start=&end=&indicators=sma:20,sma:50,rsi:14
```

One endpoint rather than two, so the indicator series are guaranteed aligned to the same
bars the chart is drawing. It resolves the dataset row, then delegates to
`engine.data_loader.load_bars`.

Response shape:

```json
{
  "dataset_id": "...",
  "symbol": "AAPL",
  "timeframe": "1d",
  "bars": [
    {"time": "2024-01-02", "open": 187.15, "high": 188.44, "low": 183.89,
     "close": 185.64, "volume": 82488700}
  ],
  "indicators": [
    {"key": "sma:20", "kind": "overlay", "values": [{"time": "...", "value": 185.1}]},
    {"key": "rsi:14", "kind": "oscillator", "values": [{"time": "...", "value": 61.2}]}
  ]
}
```

**The backend owns the `overlay` / `oscillator` classification.** The frontend never needs
to know that RSI belongs in a different pane than SMA — it reads `kind` and routes. Adding
an indicator later touches one file, not two.

Three things this endpoint must get right.

**`start` and `end` parse as `date` in Pydantic before reaching `load_bars`.**
`load_bars` interpolates them straight into SQL with f-strings
(`engine/data_loader.py:26-31`). That is fine today because the values come from internal
job params; exposing the function over HTTP makes them user-controlled. Parsing to real
date objects at the schema boundary closes it — the values can no longer be strings by the
time they reach the query. `load_bars` itself is left alone; it is called correctly from
one more place.

**Indicator specs are whitelisted and bounded.** A spec is `name:period`, where `name` is
one of `sma`, `ema`, `rsi` and `period` is an integer from 2 to 500. At most six specs per
request. Anything else is a 422. Without these bounds, `sma:99999999` is an open invitation
to burn CPU.

`time` on both bars and indicator values is an ISO date string (`YYYY-MM-DD`) for the daily
timeframe, which is what `lightweight-charts` accepts directly as a business day. When
intraday timeframes arrive later they will need UNIX timestamps instead; that conversion
belongs with that work, not here.

**A dataset row can exist while its Parquet file does not**, because `data/market` is
gitignored and a fresh clone has rows for nothing. That is a 404 whose message names the
missing file, not a 500.

### Chart component

`frontend/src/components/price-chart.tsx` exports `PriceChart`, wrapping
`lightweight-charts` — TradingView's own library, Apache-2.0, roughly 40KB gzipped, canvas
rendered. It ships no technical indicators, which is correct here: the series arrive
already computed by the engine.

Props are plain data:

```text
bars: Bar[]
indicators: IndicatorSeries[]
markers?: TradeMarker[]
```

The component creates the chart in `useEffect`, disposes it on unmount, observes its
container for resize, routes `overlay` series onto the price pane and `oscillator` series
into a second pane with a synced time scale, and applies markers to the candlestick series.

**This is the only imperative, canvas-backed component in an otherwise declarative
frontend, so it is isolated strictly.** Nothing else imports `lightweight-charts`.
Everything outside it deals in bars, indicator series, and markers.

Pages fetch; the component is pure presentation. That is what lets one component serve both
placements without either page knowing about the other.

### Placements

**`/datasets/[id]` — new page.** `/datasets` is a list today with nowhere to go. The detail
page shows the provenance already available from `GET /datasets/{id}` — source, date range,
row count, checksum — above the chart and an indicator picker. This is the exploration
surface. Rows on the list page link to it.

**`/runs/[id]` — chart added to the existing page.** It resolves `run.dataset_id`, requests
bars over the run's date range, fetches `GET /runs/{id}/trades`, and passes them as markers:
buys below the bar, sells above, each with quantity, fill price, fees, and realized P&L in
its tooltip.

The chart goes above the existing equity and drawdown charts. Price and fills first — what
happened — then equity, the consequence. Recharts is untouched.

Indicators default to none on the run page. Rewind does not record which indicators a
strategy used, and parsing the code to guess would be fragile and sometimes wrong, which is
worse than empty. The picker is the same one the dataset page uses.

`Run.dataset_id` is nullable (`backend/app/models/run.py:14`), so a run may have no dataset
to chart. That run shows its existing metrics and a short note, and makes no bars request.

## Error handling

| Case | Behavior |
| --- | --- |
| Unknown `dataset_id` | 404 |
| Dataset row exists, Parquet file missing | 404, message names the file |
| Unparseable date, or `start` after `end` | 422 from Pydantic |
| Unknown indicator name, period out of bounds, too many indicators | 422 naming the offending spec |
| Valid range containing no bars | 200 with empty `bars`; the chart renders an empty state, not an endless spinner |
| Run has no `dataset_id` | Run page shows a note; no request made |

## Testing

| File | Covers |
| --- | --- |
| `engine/tests/test_indicators.py` | `sma`, `ema`, `rsi` against hand-computed fixtures; warm-up returns null, not zero; a series shorter than the period |
| `backend/tests/test_datasets_bars_api.py` | Happy path; unknown dataset; missing file; malformed and reversed dates; a SQL string in `start`; unknown indicator; period out of bounds; too many indicators; empty range |

**The frontend has no test runner.** `frontend/package.json` has `dev`, `build`, `start`,
and `lint` and no testing dependency at all. Standing up Vitest and Testing Library to
assert on a canvas element — which exposes almost nothing to query — would be a large
detour for a weak assertion. So the chart component is verified by the manual render check
named under Risks, and adding a frontend test stack stays out of scope. If it is added
later for other reasons, the first test worth writing is that the component mounts and
unmounts without leaking a chart instance.

Two tests matter more than the others.

The **warm-up test** on `rsi` and the moving averages. An indicator that silently returns 0
for its first N bars still renders — the chart looks fine, the line just dives to the floor
and makes every early trade look insane. It is the failure most likely to ship unnoticed,
precisely because nothing breaks.

The **injection test** — a SQL string passed as `start` — is the mechanical proof that the
date-parsing decision above actually holds, and it keeps holding if someone later loosens
the schema.

## Documentation

`README.md` gains a Charts section: what the dataset detail page shows, what the run page
adds, which indicators exist, and a note that indicators are computed by `engine.indicators`
so strategies and charts agree.

## Risks

**lightweight-charts API drift.** Series creation and marker APIs moved between recent
majors — `addCandlestickSeries` and `setMarkers` are not stable across v4 and v5, and
native multi-pane support is recent. Pin an exact version and read the installed package's
own types rather than reproducing the API from memory.

Because there is no frontend test runner, verification is manual and explicit: with the
stack running, open a dataset detail page for a real fetched symbol, confirm candlesticks
render with an SMA overlay and an RSI pane, then open a completed run and confirm the fill
markers land on the bars the trades table names. Implementation is not done until that has
been seen, not merely until the backend tests pass.

**React 19 strict mode double-invokes effects in development.** A create/dispose lifecycle
that is not idempotent produces two stacked charts. This is common, easy to miss, and shows
up only in dev — which is exactly where the manual check above runs, so it will be caught
if the check is actually performed.

**The synced second pane is the fiddliest part of the build.** If native pane support in
the pinned version disappoints, the fallback is two chart instances with a subscribed
time-scale sync. Decide this against the installed version, not in advance.

## Out of scope, recorded for later

- Symbol search and a screener over a universe of symbols — the other half of the research
  surface.
- Intraday timeframes. Unpinning `TIMEFRAME = "1d"` is the prerequisite for live-price
  paper trading and belongs with that work.
- Drawing tools.
- Indicators beyond SMA, EMA, and RSI, including anything needing a third pane.
- Consolidating Recharts and lightweight-charts into one library.

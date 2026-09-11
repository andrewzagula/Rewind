# Price Chart Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Candlestick charts for any dataset, with SMA/EMA overlays and an RSI pane computed by the same `engine.indicators` functions strategies call, and a run's actual fills marked on the bars.

**Architecture:** A new `engine/indicators.py` exposes each indicator in two shapes over one per-bar computation — a whole series for the chart, a `_last` value for a strategy's `next()` — so the two cannot disagree. A new `GET /api/v1/datasets/{id}/bars` endpoint returns bars and indicator series aligned to them. On the frontend, one isolated component wraps `lightweight-charts`; everything else passes it plain data.

**Tech Stack:** Python 3.12, FastAPI, DuckDB/Parquet via `engine.data_loader`, pytest; Next.js 16, React 19, TypeScript, `lightweight-charts` **5.2.1** (exact).

**Spec:** `docs/superpowers/specs/2026-09-09-price-chart-design.md`

## Global Constraints

- Indicators are exactly `sma`, `ema`, `rsi`. Conventions are pinned in the spec and are not a matter of taste: `sma`/`ema` are `None` for the first `period - 1` bars; `ema` seeds with the SMA of the first `period` values and uses `alpha = 2 / (period + 1)`; `rsi` is the **simple-average** form, `None` until `period + 1` values exist — **not Wilder's smoothing**.
- Warm-up is `None`, never `0`.
- API indicator specs are `name:period`, period **2–500**, at most **6** per request. Anything else is a 422 naming the offending spec.
- `start`/`end` are typed `date` at the HTTP boundary. `engine/data_loader.load_bars` is **not modified**.
- `time` is a `YYYY-MM-DD` string. `TIMEFRAME = "1d"` stays hardcoded.
- `lightweight-charts` is pinned to exactly `5.2.1`, and **only** `frontend/src/components/price-chart.tsx` imports it.
- Recharts is untouched. No frontend test runner is added.
- No database migration. No new environment variable.
- Decimal trade fields (`quantity`, `price`, `pnl`, `fees`) arrive from the API as **strings** (`"136.418175"`), despite the `Trade` type saying `number`. Convert with `Number()` before use.
- Python tests: `docker compose exec backend pytest tests engine/tests llm/tests` (after Task 1 Step 1 makes that command work).
- **Lint only the files you touch.** The codebase has pre-existing lint failures you must not "fix" as part of this work: 13 ruff findings under `backend/`, 5 under `engine/`, and 3 `react-hooks/set-state-in-effect` errors in `frontend/src/app/runs/[id]/page.tsx` (two) and `frontend/src/app/datasets/page.tsx` (one). A repo-wide lint run fails before you start.
- Commit after every task.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `docker-compose.yml` | **Modified** — backend mounts `frontend/src/lib` read-only so the engine sample-strategy test can find its data |
| `engine/indicators.py` | **New** — `sma`, `ema`, `rsi` and their `_last` forms |
| `engine/tests/test_indicators.py` | **New** — hand-computed fixtures, warm-up, bounds, and the chart/strategy agreement test |
| `frontend/src/lib/sample-strategies.json` | **Modified** — two `code` strings now import from `engine.indicators` |
| `engine/tests/test_sample_strategy_library.py` | **Modified** — migrated samples must trade exactly as before |
| `backend/app/services/bars_service.py` | **New** — indicator-spec parsing, bar loading, indicator computation |
| `backend/app/schemas/dataset.py` | **Modified** — `Bar`, `IndicatorPoint`, `IndicatorSeries`, `BarsResponse` |
| `backend/app/api/v1/datasets.py` | **Modified** — `GET /{dataset_id}/bars` |
| `backend/tests/test_datasets_bars_api.py` | **New** — endpoint behavior, against the real sample Parquet file |
| `frontend/package.json`, `frontend/pnpm-lock.yaml` | **Modified** — `lightweight-charts` 5.2.1 |
| `frontend/src/lib/types.ts` | **Modified** — `Bar`, `IndicatorPoint`, `IndicatorSeries`, `BarsResponse`, `FillMarker` |
| `frontend/src/components/price-chart.tsx` | **New** — the only `lightweight-charts` importer; pure presentation |
| `frontend/src/components/indicator-picker.tsx` | **New** — preset indicator toggles |
| `frontend/src/components/dataset-chart-panel.tsx` | **New** — fetches bars for a dataset and draws them; shared by both pages |
| `frontend/src/lib/dataset-format.ts` | **New** — `formatDate` and `sourceBadge`, moved out of the datasets list so the detail page can share them |
| `frontend/src/app/datasets/[id]/page.tsx` | **New** — dataset provenance above its chart |
| `frontend/src/app/datasets/page.tsx` | **Modified** — rows link to the detail page |
| `frontend/src/components/run-price-chart.tsx` | **New** — the run page's chart: its own unpaginated fill fetch, and the notes |
| `frontend/src/app/runs/[id]/page.tsx` | **Modified** — "Price & Fills" section above the equity curve |
| `README.md` | **Modified** — Charts section, and the new endpoint in API Surface |

---

## Task 1: `engine.indicators`

The module the rest of the plan hangs off. It ships whether or not the sample strategies are ever migrated.

**Files:**
- Modify: `docker-compose.yml` (backend `volumes`)
- Create: `engine/indicators.py`
- Test: `engine/tests/test_indicators.py`

**Interfaces:**
- Consumes: nothing.
- Produces (all in `engine.indicators`):
  - `sma(values: Sequence[float], period: int) -> list[float | None]`
  - `ema(values: Sequence[float], period: int) -> list[float | None]`
  - `rsi(values: Sequence[float], period: int) -> list[float | None]`
  - `sma_last(values, period) -> float | None`, `ema_last(...)`, `rsi_last(...)` — the value at the final input, or `None`
  - Every function raises `ValueError` (message contains `"period"`) for a period that is not a positive `int` (`bool` rejected).

- [ ] **Step 1: Make the documented test command actually run**

`docker compose exec backend pytest tests engine/tests llm/tests` — the command in the README — currently runs **zero tests**. `engine/tests/test_sample_strategy_library.py` reads `frontend/src/lib/sample-strategies.json` via `Path(__file__).parents[2]`, which inside the backend container is `/app`, and nothing mounts `frontend/` there. That file fails to collect, and pytest aborts the whole session on any collection error:

```text
!!!!!!!!!!!!!!!!!!! Interrupted: 1 error during collection !!!!!!!!!!!!!!!!!!!!
```

Add one read-only mount to the `backend` service in `docker-compose.yml`, after `- ./scripts:/app/scripts`:

```yaml
      - ./frontend/src/lib:/app/frontend/src/lib:ro
```

Mount the directory, not the single file: a single-file bind mount goes stale when an editor saves by replacing the file.

```bash
docker compose up -d backend
docker compose exec backend pytest tests engine/tests llm/tests -q
```

Expected: a pass count (145 at the time of writing), not "Interrupted". Every later full-suite step in this plan depends on this.

- [ ] **Step 2: Write the failing tests**

Create `engine/tests/test_indicators.py`:

```python
from pathlib import Path

import pytest

from engine.data_loader import load_bars
from engine.indicators import ema, ema_last, rsi, rsi_last, sma, sma_last

AAPL_SAMPLE = Path(__file__).resolve().parents[2] / "data" / "sample" / "AAPL_1d.parquet"


def _aapl_closes() -> list[float]:
    return [float(bar["close"]) for bar in load_bars("AAPL", file_path=AAPL_SAMPLE)]


def test_sma_matches_hand_computed_values() -> None:
    assert sma([1.0, 2.0, 3.0, 4.0, 5.0], 3) == [None, None, 2.0, 3.0, 4.0]


def test_ema_seeds_with_the_sma_then_smooths() -> None:
    # alpha = 2 / (3 + 1) = 0.5. Seed = mean(2, 4, 6) = 4.
    # Then 0.5 * 8 + 0.5 * 4 = 6, and 0.5 * 20 + 0.5 * 6 = 13. (An SMA would give 11.33.)
    assert ema([2.0, 4.0, 6.0, 8.0, 20.0], 3) == [None, None, 4.0, 6.0, 13.0]


def test_rsi_uses_the_simple_average_not_wilders_smoothing() -> None:
    # Period 2. At index 2 the changes are +1, -1: gain 0.5, loss 0.5, RS 1, RSI 50.
    # At index 3 they are -1, +2: gain 1.0, loss 0.5, RS 2, RSI 66.67.
    #   (Wilder's smoothing would give 83.33 here; this fixture is what tells them apart.)
    # At index 4 they are +2, +1: no losses, so RSI is pinned at 100.
    result = rsi([10.0, 11.0, 10.0, 12.0, 13.0], 2)

    assert result[:3] == [None, None, 50.0]
    assert result[3] == pytest.approx(200.0 / 3.0)
    assert result[4] == 100.0


@pytest.mark.parametrize(
    ("indicator", "values", "period", "warmup"),
    [
        (sma, [5.0, 6.0, 7.0, 8.0], 3, 2),
        (ema, [5.0, 6.0, 7.0, 8.0], 3, 2),
        (rsi, [5.0, 6.0, 7.0, 8.0], 3, 3),
    ],
)
def test_warm_up_is_none_never_zero(indicator, values, period, warmup) -> None:
    result = indicator(values, period)

    assert result[:warmup] == [None] * warmup
    assert all(value is not None for value in result[warmup:])


@pytest.mark.parametrize("indicator", [sma, ema, rsi])
def test_a_series_shorter_than_the_period_is_all_none(indicator) -> None:
    assert indicator([1.0, 2.0], 5) == [None, None]


@pytest.mark.parametrize("last", [sma_last, ema_last, rsi_last])
def test_last_of_an_empty_series_is_none(last) -> None:
    assert last([], 3) is None


@pytest.mark.parametrize("indicator", [sma, ema, rsi, sma_last, ema_last, rsi_last])
@pytest.mark.parametrize("period", [0, -1, 2.5, True])
def test_a_non_positive_or_non_integer_period_is_rejected(indicator, period) -> None:
    with pytest.raises(ValueError, match="period"):
        indicator([1.0, 2.0, 3.0], period)


@pytest.mark.parametrize(
    ("series", "last", "period"),
    [
        (sma, sma_last, 20),
        (sma, sma_last, 50),
        (ema, ema_last, 20),
        (rsi, rsi_last, 14),
        (rsi, rsi_last, 2),
    ],
)
def test_chart_and_strategy_forms_agree_at_every_bar(series, last, period) -> None:
    """The chart draws `series`; a strategy calls `last` bar by bar. They must be identical.

    Exact equality, not approx: a rounding-level drift here is exactly the bug this module
    exists to prevent, and the two forms share arithmetic, so there is no excuse for any.
    """
    closes = _aapl_closes()

    drawn = series(closes, period)

    for index in range(len(closes)):
        assert drawn[index] == last(closes[: index + 1], period), f"diverged at bar {index}"
```

What each test is for, so nobody "simplifies" one away:

- The three hand-computed fixtures pin the **definitions**. The RSI fixture is chosen so Wilder's smoothing gives 83.33 where the simple form gives 66.67 — it is the test that stops a well-meaning switch to the textbook RSI.
- `test_chart_and_strategy_forms_agree_at_every_bar` pins the **parity** the module exists for, over 1,305 real bars, with exact equality. It does not check the definitions (both forms share arithmetic) — that is the fixtures' job. The two catch different bugs.

- [ ] **Step 3: Run them and watch them fail**

```bash
docker compose exec backend pytest engine/tests/test_indicators.py -q
```

Expected: collection error, `ModuleNotFoundError: No module named 'engine.indicators'`.

- [ ] **Step 4: Write the module**

Create `engine/indicators.py`:

```python
"""Technical indicators shared by the price chart and by strategies.

Each indicator comes in two shapes built on one per-bar computation:

* ``sma(values, period)`` returns one entry per input value, ``None`` through the warm-up.
  The bars API uses this form to draw a whole line.
* ``sma_last(values, period)`` returns only the value at the final input, or ``None``.
  Strategies call this form from ``next()``, which only ever sees the bars so far.

Because both shapes run the same arithmetic in the same order, the chart and a strategy
cannot disagree about a value. Warm-up is always ``None``, never zero: zero is a price.

``rsi`` is the simple-average form ``RSIMeanReversionStrategy`` has always used, not
Wilder's smoothing. See docs/superpowers/specs/2026-09-09-price-chart-design.md.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Sequence


def sma(values: Sequence[float], period: int) -> list[float | None]:
    _check_period(period)
    return [_sma_at(values, end, period) for end in range(len(values))]


def sma_last(values: Sequence[float], period: int) -> float | None:
    _check_period(period)
    return _sma_at(values, len(values) - 1, period) if values else None


def ema(values: Sequence[float], period: int) -> list[float | None]:
    """Exponential moving average seeded with the SMA of the first ``period`` values."""
    _check_period(period)
    result: list[float | None] = [None] * len(values)
    current = _sma_at(values, period - 1, period) if len(values) >= period else None
    if current is None:
        return result
    alpha = 2.0 / (period + 1)
    result[period - 1] = current
    for index in range(period, len(values)):
        current = alpha * values[index] + (1.0 - alpha) * current
        result[index] = current
    return result


def ema_last(values: Sequence[float], period: int) -> float | None:
    """Final EMA value. EMA depends on the whole history, so this walks all of it."""
    series = ema(values, period)
    return series[-1] if series else None


def rsi(values: Sequence[float], period: int) -> list[float | None]:
    _check_period(period)
    return [_rsi_at(values, end, period) for end in range(len(values))]


def rsi_last(values: Sequence[float], period: int) -> float | None:
    _check_period(period)
    return _rsi_at(values, len(values) - 1, period) if values else None


def _sma_at(values: Sequence[float], end: int, period: int) -> float | None:
    if end < period - 1:
        return None
    return sum(values[end - period + 1 : end + 1]) / period


def _rsi_at(values: Sequence[float], end: int, period: int) -> float | None:
    # Needs `period` changes, so `period + 1` values: index `end` must be at least `period`.
    if end < period:
        return None
    gains: list[float] = []
    losses: list[float] = []
    for index in range(end - period + 1, end + 1):
        change = values[index] - values[index - 1]
        if change >= 0:
            gains.append(change)
        else:
            losses.append(abs(change))
    average_gain = sum(gains) / period
    average_loss = sum(losses) / period
    if average_loss == 0:
        return 100.0
    return 100.0 - (100.0 / (1.0 + average_gain / average_loss))


def _check_period(period: int) -> None:
    if isinstance(period, bool) or not isinstance(period, int) or period < 1:
        raise ValueError(f"period must be a positive integer, got {period!r}")
```

Design notes for the reviewer:

- `sma_last` and `rsi_last` do `O(period)` work — they touch only the trailing window — because strategies call them once per bar. A `_last` implemented as `series(values)[-1]` would be `O(n)` per bar and `O(n²)` per backtest, which the worker's 15-second timeout will not survive on long datasets.
- `ema_last` is `O(n)` per call. EMA genuinely depends on the whole history; there is no trailing-window shortcut that stays exactly equal to the series form.
- `Sequence` is imported under `TYPE_CHECKING` because ruff's `TC003` requires it with `from __future__ import annotations`.

- [ ] **Step 5: Run the tests and watch them pass**

```bash
docker compose exec backend pytest engine/tests/test_indicators.py -q
docker compose exec backend ruff check engine/indicators.py engine/tests/test_indicators.py
```

Expected: `41 passed`; ruff `All checks passed!`

- [ ] **Step 6: Mutation check**

Before committing, break the module on purpose and confirm a test fails each time. Revert after each.

| Mutation | Must fail |
| --- | --- |
| `_sma_at`: `if end < period - 1` → `if end < period - 2` | warm-up and agreement tests |
| `_sma_at`: `return None` → `return 0.0` | `test_warm_up_is_none_never_zero` |
| `_rsi_at`: `average_loss = sum(losses) / period` → `/ max(1, len(losses))` | the RSI fixture |
| `ema`: `alpha = 2.0 / (period + 1)` → `1.0 / period` | the EMA fixture |

If any mutation survives, a test is not testing what it claims. Fix the test, not the mutation.

- [ ] **Step 7: Commit**

```bash
git add docker-compose.yml engine/indicators.py engine/tests/test_indicators.py
git commit -m "add engine.indicators with chart and strategy forms

sma, ema and rsi each come as a whole series for the chart and a _last
value for a strategy's next(), built on one per-bar computation so the
two cannot disagree. RSI is the simple-average form the sample strategy
already uses, not Wilder's.

Also mounts frontend/src/lib into the backend container: the documented
pytest command was aborting at collection and running zero tests."
```

---

## Task 2: Migrate the sample strategies

Turns the parity from available to actual. Only two samples are affected — `BuyAndHoldStrategy` computes no indicator and `MomentumStrategy` computes a lookback return, which none of the three functions covers.

**Files:**
- Modify: `frontend/src/lib/sample-strategies.json` (two `code` strings)
- Test: `engine/tests/test_sample_strategy_library.py`

**Interfaces:**
- Consumes: `engine.indicators.sma_last`, `engine.indicators.rsi_last` (Task 1).
- Produces: nothing code-facing.

Strategy code runs under a restricted set of builtins (`engine/strategy_runner.py`), but imports go through `_safe_import`, and `engine` is not on the validator's denylist — so `from engine.indicators import sma_last` both validates and loads. The imported function executes with its own module's full builtins.

Existing strategies already saved in a user's database are copies of the old code and are unaffected. This changes what new strategies start from.

- [ ] **Step 1: Write the failing equivalence test**

In `engine/tests/test_sample_strategy_library.py`, add `load_bars` to the imports:

```python
from engine.data_loader import load_bars
from engine.executor import run_backtest
```

Then append:

```python
# The sample strategies as they were before they imported engine.indicators, copied verbatim
# from sample-strategies.json. The migration is only safe if it changes no trade at all.
PRE_INDICATORS_CODE = {
    "sma-crossover": """from engine import Strategy, Signal


class SMACrossoverStrategy(Strategy):
    def init(self, params):
        self.fast_window = max(1, int(params.get("fast_window", 20)))
        self.slow_window = max(self.fast_window + 1, int(params.get("slow_window", 50)))
        self.quantity = float(params.get("quantity", 10))
        self.closes = []

    def next(self, row, portfolio):
        symbol = row["symbol"]
        close = float(row["close"])
        self.closes.append(close)

        if len(self.closes) < self.slow_window:
            return None

        fast_average = sum(self.closes[-self.fast_window:]) / self.fast_window
        slow_average = sum(self.closes[-self.slow_window:]) / self.slow_window
        position = portfolio.get_position(symbol)

        if fast_average > slow_average and position.quantity <= 0:
            return Signal(
                symbol=symbol,
                side="buy",
                quantity=self.quantity,
                reason="Fast SMA crossed above slow SMA",
            )

        if fast_average < slow_average and position.quantity > 0:
            return Signal(
                symbol=symbol,
                side="sell",
                quantity=position.quantity,
                reason="Fast SMA crossed below slow SMA",
            )

        return None
""",
    "rsi-mean-reversion": """from engine import Strategy, Signal


class RSIMeanReversionStrategy(Strategy):
    def init(self, params):
        self.period = max(2, int(params.get("period", 14)))
        self.oversold = float(params.get("oversold", 30))
        self.overbought = float(params.get("overbought", 70))
        self.quantity = float(params.get("quantity", 10))
        self.closes = []

    def next(self, row, portfolio):
        symbol = row["symbol"]
        close = float(row["close"])
        self.closes.append(close)

        if len(self.closes) <= self.period:
            return None

        gains = []
        losses = []
        start = len(self.closes) - self.period
        for index in range(start, len(self.closes)):
            change = self.closes[index] - self.closes[index - 1]
            if change >= 0:
                gains.append(change)
            else:
                losses.append(abs(change))

        average_gain = sum(gains) / self.period
        average_loss = sum(losses) / self.period
        rsi = 100.0 if average_loss == 0 else 100.0 - (100.0 / (1.0 + average_gain / average_loss))
        position = portfolio.get_position(symbol)

        if rsi < self.oversold and position.quantity <= 0:
            return Signal(
                symbol=symbol,
                side="buy",
                quantity=self.quantity,
                reason="RSI moved below oversold threshold",
            )

        if rsi > self.overbought and position.quantity > 0:
            return Signal(
                symbol=symbol,
                side="sell",
                quantity=position.quantity,
                reason="RSI moved above overbought threshold",
            )

        return None
""",
}

AAPL_SAMPLE = Path(__file__).resolve().parents[2] / "data" / "sample" / "AAPL_1d.parquet"


@pytest.mark.parametrize(
    ("sample_id", "params"),
    [
        ("sma-crossover", {}),
        ("sma-crossover", {"fast_window": 5, "slow_window": 12}),
        ("rsi-mean-reversion", {}),
        ("rsi-mean-reversion", {"period": 2}),
    ],
)
def test_migrated_sample_trades_exactly_as_before(sample_id: str, params: dict) -> None:
    """Moving indicator math into engine.indicators must not move a single fill."""
    samples = {sample["id"]: sample for sample in _load_samples()}
    assert "engine.indicators" in samples[sample_id]["code"], "sample was not migrated"
    bars = load_bars("AAPL", file_path=AAPL_SAMPLE)

    before = run_backtest(
        load_strategy_class(PRE_INDICATORS_CODE[sample_id])(), bars, params=params
    ).trades
    after = run_backtest(
        load_strategy_class(samples[sample_id]["code"])(), bars, params=params
    ).trades

    assert before, "no trades on the sample data; this comparison would prove nothing"
    assert after == before
```

`PRE_INDICATORS_CODE` is the current code of those two samples, **verbatim**. Do not retype it — copy it out of the current JSON (e.g. `python -c "import json; print(json.load(open('frontend/src/lib/sample-strategies.json'))[1]['code'])"`) or the comparison is against something that never shipped.

- [ ] **Step 2: Run it and watch it fail**

```bash
docker compose exec backend pytest engine/tests/test_sample_strategy_library.py -q
```

Expected: the four new cases FAIL on `sample was not migrated`; the four existing cases pass.

- [ ] **Step 3: Swap in the migrated code**

The new `SMACrossoverStrategy` — only the import and the two average lines change:

```python
from engine import Strategy, Signal
from engine.indicators import sma_last


class SMACrossoverStrategy(Strategy):
    def init(self, params):
        self.fast_window = max(1, int(params.get("fast_window", 20)))
        self.slow_window = max(self.fast_window + 1, int(params.get("slow_window", 50)))
        self.quantity = float(params.get("quantity", 10))
        self.closes = []

    def next(self, row, portfolio):
        symbol = row["symbol"]
        close = float(row["close"])
        self.closes.append(close)

        if len(self.closes) < self.slow_window:
            return None

        fast_average = sma_last(self.closes, self.fast_window)
        slow_average = sma_last(self.closes, self.slow_window)
        position = portfolio.get_position(symbol)

        if fast_average > slow_average and position.quantity <= 0:
            return Signal(
                symbol=symbol,
                side="buy",
                quantity=self.quantity,
                reason="Fast SMA crossed above slow SMA",
            )

        if fast_average < slow_average and position.quantity > 0:
            return Signal(
                symbol=symbol,
                side="sell",
                quantity=position.quantity,
                reason="Fast SMA crossed below slow SMA",
            )

        return None
```

The new `RSIMeanReversionStrategy` — the import, and the inline RSI block replaced by one call:

```python
from engine import Strategy, Signal
from engine.indicators import rsi_last


class RSIMeanReversionStrategy(Strategy):
    def init(self, params):
        self.period = max(2, int(params.get("period", 14)))
        self.oversold = float(params.get("oversold", 30))
        self.overbought = float(params.get("overbought", 70))
        self.quantity = float(params.get("quantity", 10))
        self.closes = []

    def next(self, row, portfolio):
        symbol = row["symbol"]
        close = float(row["close"])
        self.closes.append(close)

        rsi = rsi_last(self.closes, self.period)
        if rsi is None:
            return None

        position = portfolio.get_position(symbol)

        if rsi < self.oversold and position.quantity <= 0:
            return Signal(
                symbol=symbol,
                side="buy",
                quantity=self.quantity,
                reason="RSI moved below oversold threshold",
            )

        if rsi > self.overbought and position.quantity > 0:
            return Signal(
                symbol=symbol,
                side="sell",
                quantity=position.quantity,
                reason="RSI moved above overbought threshold",
            )

        return None
```

**Replace only the two `code` strings in place.** Re-serializing the whole file with `json.dump` reflows every `"tags"` array onto multiple lines and buries a two-line change in noise. Save the two blocks above as `new_sma.py` and `new_rsi.py` in the repo root, then:

```bash
python - <<'EOF'
import json
from pathlib import Path

path = Path("frontend/src/lib/sample-strategies.json")
raw = path.read_text()
samples = {sample["id"]: sample for sample in json.loads(raw)}
for sample_id, new_file in (("sma-crossover", "new_sma.py"), ("rsi-mean-reversion", "new_rsi.py")):
    old_literal = json.dumps(samples[sample_id]["code"], ensure_ascii=False)
    assert raw.count(old_literal) == 1, sample_id
    raw = raw.replace(old_literal, json.dumps(Path(new_file).read_text(), ensure_ascii=False))
path.write_text(raw)
EOF
rm new_sma.py new_rsi.py
git diff --stat frontend/src/lib/sample-strategies.json
```

Expected: `1 file changed, 2 insertions(+), 2 deletions(-)`.

- [ ] **Step 4: Run the tests and watch them pass**

```bash
docker compose exec backend pytest engine/tests -q
docker compose exec backend ruff check engine/tests/test_sample_strategy_library.py
```

Expected: all pass (90 at the time of writing). On the AAPL sample, the four cases compare 34, 118, 25 and 343 trades respectively, and every one is identical.

- [ ] **Step 5: Mutation check**

Change `_rsi_at`'s `average_loss = sum(losses) / period` to `/ max(1, len(losses))` and re-run: both RSI cases must fail. That is the proof this test catches the indicator drifting away from what the strategy computed — the drift the agreement test in Task 1 cannot see. Revert.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/lib/sample-strategies.json engine/tests/test_sample_strategy_library.py
git commit -m "sample strategies import their indicators from the engine

SMACrossoverStrategy calls sma_last and RSIMeanReversionStrategy calls
rsi_last, so the chart draws the same values these strategies trade on.
A test replays the pre-migration code on the AAPL sample and requires
every trade to match."
```

---

## Task 3: Bars API

**Files:**
- Create: `backend/app/services/bars_service.py`
- Modify: `backend/app/schemas/dataset.py`
- Modify: `backend/app/api/v1/datasets.py`
- Test: `backend/tests/test_datasets_bars_api.py`

**Interfaces:**
- Consumes: `engine.data_loader.load_bars` (unchanged), `engine.indicators.sma/ema/rsi` (Task 1), `dataset_service.resolve_dataset_path`.
- Produces:
  - `GET /api/v1/datasets/{dataset_id}/bars?start=YYYY-MM-DD&end=YYYY-MM-DD&indicators=sma:20,rsi:14`
  - Response: `{"dataset_id", "symbol", "timeframe", "bars": [{"time", "open", "high", "low", "close", "volume"}], "indicators": [{"key": "sma:20", "kind": "overlay" | "oscillator", "values": [{"time", "value"}]}]}`
  - Warm-up points are **omitted** from `values`, not sent as `null` or `0`; a line simply starts at its first real value.
  - `bars_service.INDICATOR_KINDS` is the only place pane routing is decided.

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_datasets_bars_api.py`:

```python
import uuid
from datetime import UTC, date, datetime
from types import SimpleNamespace

import pytest
from httpx import AsyncClient

from app.services import dataset_service

NOW = datetime(2026, 5, 5, tzinfo=UTC)


def _dataset(file_path: str = "data/sample/AAPL_1d.parquet") -> SimpleNamespace:
    # Points at the real sample file checked into the repo, so the happy path exercises the
    # actual Parquet read rather than a stub of it.
    return SimpleNamespace(
        id=uuid.uuid4(),
        name="AAPL Sample Daily",
        symbols=["AAPL"],
        timeframe="1d",
        start_date=date(2020, 1, 1),
        end_date=date(2024, 12, 31),
        row_count=1305,
        file_path=file_path,
        checksum="abc123",
        source="synthetic",
        created_at=NOW,
    )


def _serve(monkeypatch: pytest.MonkeyPatch, dataset: SimpleNamespace | None) -> None:
    async def get_dataset(_db: object, _dataset_id: uuid.UUID):
        return dataset

    monkeypatch.setattr(dataset_service, "get_dataset", get_dataset)


@pytest.mark.asyncio
async def test_bars_returns_the_requested_range_with_aligned_indicators(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    dataset = _dataset()
    _serve(monkeypatch, dataset)

    response = await client.get(
        f"/api/v1/datasets/{dataset.id}/bars",
        params={"start": "2023-03-01", "end": "2023-03-10", "indicators": "sma:3,rsi:2"},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["symbol"] == "AAPL"
    assert body["timeframe"] == "1d"
    assert [bar["time"] for bar in body["bars"]] == [
        "2023-03-01", "2023-03-02", "2023-03-03", "2023-03-06",
        "2023-03-07", "2023-03-08", "2023-03-09", "2023-03-10",
    ]
    assert body["bars"][0] == {
        "time": "2023-03-01", "open": 170.45, "high": 172.21, "low": 167.6,
        "close": 171.61, "volume": 47103449,
    }

    sma, rsi = body["indicators"]
    assert (sma["key"], sma["kind"]) == ("sma:3", "overlay")
    assert (rsi["key"], rsi["kind"]) == ("rsi:2", "oscillator")
    # Warm-up bars are omitted, not sent as zero: SMA(3) starts on the 3rd bar.
    assert sma["values"][0]["time"] == "2023-03-03"
    assert len(sma["values"]) == 6
    # (171.61 + 171.94 + 171.29) / 3, by hand.
    assert sma["values"][0]["value"] == pytest.approx(171.61333, abs=1e-4)
    # RSI(2) needs 3 values. Changes +0.33, -0.65 -> gain 0.165, loss 0.325 -> 33.67.
    assert rsi["values"][0]["time"] == "2023-03-03"
    assert rsi["values"][0]["value"] == pytest.approx(33.6735, abs=1e-3)


@pytest.mark.asyncio
async def test_bars_without_indicators_or_dates_returns_the_whole_file(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    dataset = _dataset()
    _serve(monkeypatch, dataset)

    response = await client.get(f"/api/v1/datasets/{dataset.id}/bars")

    assert response.status_code == 200, response.text
    body = response.json()
    assert len(body["bars"]) == 1305
    assert body["indicators"] == []


@pytest.mark.asyncio
async def test_an_empty_range_is_an_empty_200_not_an_error(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    dataset = _dataset()
    _serve(monkeypatch, dataset)

    response = await client.get(
        f"/api/v1/datasets/{dataset.id}/bars",
        params={"start": "2030-01-01", "end": "2030-02-01", "indicators": "sma:20"},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["bars"] == []
    assert body["indicators"] == [{"key": "sma:20", "kind": "overlay", "values": []}]


@pytest.mark.asyncio
async def test_an_unknown_dataset_is_404(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _serve(monkeypatch, None)

    response = await client.get(f"/api/v1/datasets/{uuid.uuid4()}/bars")

    assert response.status_code == 404
    assert response.json()["detail"] == "Dataset not found"


@pytest.mark.asyncio
async def test_a_missing_parquet_file_is_a_404_naming_the_file(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    dataset = _dataset(file_path="data/market/NOPE_1d.parquet")
    _serve(monkeypatch, dataset)

    response = await client.get(f"/api/v1/datasets/{dataset.id}/bars")

    assert response.status_code == 404
    assert "data/market/NOPE_1d.parquet" in response.json()["detail"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "start",
    [
        "not-a-date",
        "2024-13-01",
        # The injection test. load_bars builds SQL with f-strings; this must never reach it.
        "2024-01-01' OR '1'='1",
        "2024-01-01'; DROP TABLE x; --",
    ],
)
async def test_a_start_that_is_not_a_date_is_rejected_before_any_query(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, start: str
) -> None:
    dataset = _dataset()
    _serve(monkeypatch, dataset)

    response = await client.get(f"/api/v1/datasets/{dataset.id}/bars", params={"start": start})

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_start_after_end_is_rejected(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    dataset = _dataset()
    _serve(monkeypatch, dataset)

    response = await client.get(
        f"/api/v1/datasets/{dataset.id}/bars",
        params={"start": "2024-02-01", "end": "2024-01-01"},
    )

    assert response.status_code == 422
    assert "start" in response.json()["detail"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("indicators", "named"),
    [
        ("macd:12", "macd"),
        ("sma", "sma"),
        ("sma:twenty", "sma:twenty"),
        ("sma:1", "sma:1"),
        ("sma:501", "sma:501"),
        ("sma:99999999", "sma:99999999"),
        ("sma:2,sma:3,sma:4,sma:5,sma:6,sma:7,sma:8", "At most 6"),
    ],
)
async def test_bad_indicator_specs_are_422_naming_the_offender(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, indicators: str, named: str
) -> None:
    dataset = _dataset()
    _serve(monkeypatch, dataset)

    response = await client.get(
        f"/api/v1/datasets/{dataset.id}/bars", params={"indicators": indicators}
    )

    assert response.status_code == 422
    assert named in response.json()["detail"]


@pytest.mark.asyncio
async def test_duplicate_indicator_specs_are_served_once(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    dataset = _dataset()
    _serve(monkeypatch, dataset)

    response = await client.get(
        f"/api/v1/datasets/{dataset.id}/bars",
        params={"start": "2023-03-01", "end": "2023-03-10", "indicators": "sma:3, SMA:3"},
    )

    assert response.status_code == 200, response.text
    assert [series["key"] for series in response.json()["indicators"]] == ["sma:3"]
```

The happy path reads the real `data/sample/AAPL_1d.parquet` — mounted at `/app/data` in the container — so it exercises the actual Parquet read, not a stub of it. The expected values are hand-derived from these bars:

```text
2023-03-01  close 171.61     2023-03-02  close 171.94     2023-03-03  close 171.29
```

- [ ] **Step 2: Run them and watch them fail**

```bash
docker compose exec backend pytest tests/test_datasets_bars_api.py -q
```

Expected: FAIL — `404 Not Found` for every request, since the route does not exist yet. (The 422 cases fail too: a missing route is a 404, not a 422.)

- [ ] **Step 3: Add the response schemas**

In `backend/app/schemas/dataset.py`, add `from typing import Literal` to the imports and append:

```python
class Bar(BaseModel):
    time: str
    open: float
    high: float
    low: float
    close: float
    volume: int


class IndicatorPoint(BaseModel):
    time: str
    value: float


class IndicatorSeries(BaseModel):
    key: str
    kind: Literal["overlay", "oscillator"]
    values: list[IndicatorPoint]


class BarsResponse(BaseModel):
    dataset_id: uuid.UUID
    symbol: str
    timeframe: str
    bars: list[Bar]
    indicators: list[IndicatorSeries]
```

- [ ] **Step 4: Write the service**

Create `backend/app/services/bars_service.py`:

```python
"""A dataset's daily bars, with indicator series computed by ``engine.indicators``.

Indicators are computed here, from the same functions strategies call, rather than by the
charting library. That is what lets the chart and a strategy agree about every value.
"""

from __future__ import annotations

import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

import pandas as pd

from app.services.dataset_service import resolve_dataset_path

if TYPE_CHECKING:
    from datetime import date

    from app.models.dataset import Dataset

MIN_PERIOD = 2
MAX_PERIOD = 500
MAX_INDICATORS = 6

# The backend owns which pane an indicator belongs in; the frontend only reads `kind`.
INDICATOR_KINDS: dict[str, str] = {"sma": "overlay", "ema": "overlay", "rsi": "oscillator"}

_SPEC_PATTERN = re.compile(r"^([a-z]+):(\d+)$")


class IndicatorSpecError(ValueError):
    """An indicator spec that is malformed, unknown, out of bounds, or one too many."""


class DatasetFileMissingError(Exception):
    """The dataset row exists but its Parquet file does not, e.g. on a fresh clone."""


@dataclass(frozen=True)
class IndicatorSpec:
    name: str
    period: int

    @property
    def key(self) -> str:
        return f"{self.name}:{self.period}"

    @property
    def kind(self) -> str:
        return INDICATOR_KINDS[self.name]


def parse_indicator_specs(raw: str) -> list[IndicatorSpec]:
    """Parse ``"sma:20,rsi:14"``. Every rejection names the offending spec."""
    tokens = [token.strip().lower() for token in raw.split(",") if token.strip()]
    specs: list[IndicatorSpec] = []
    for token in tokens:
        match = _SPEC_PATTERN.match(token)
        if match is None:
            raise IndicatorSpecError(
                f"Indicator {token!r} must look like name:period, for example sma:20."
            )
        name, period = match.group(1), int(match.group(2))
        if name not in INDICATOR_KINDS:
            raise IndicatorSpecError(
                f"Unknown indicator {name!r} in {token!r}; expected one of sma, ema, rsi."
            )
        if not MIN_PERIOD <= period <= MAX_PERIOD:
            raise IndicatorSpecError(
                f"Period in {token!r} must be between {MIN_PERIOD} and {MAX_PERIOD}."
            )
        spec = IndicatorSpec(name=name, period=period)
        if spec not in specs:
            specs.append(spec)
    if len(specs) > MAX_INDICATORS:
        raise IndicatorSpecError(
            f"At most {MAX_INDICATORS} indicators per request; got {len(specs)}."
        )
    return specs


def build_bars_payload(
    dataset: Dataset, start: date | None, end: date | None, specs: list[IndicatorSpec]
) -> dict[str, Any]:
    """Load bars and compute indicators. Synchronous: call it from a thread, not the loop."""
    load_bars, indicators = _engine()
    symbol = dataset.symbols[0] if dataset.symbols else ""
    try:
        rows = load_bars(
            symbol,
            dataset.timeframe,
            # start and end arrive as `date` objects, validated at the HTTP boundary. That,
            # not anything inside load_bars, is what keeps its f-string SQL safe.
            start=start.isoformat() if start else None,
            end=end.isoformat() if end else None,
            file_path=resolve_dataset_path(dataset.file_path),
        )
    except FileNotFoundError as exc:
        raise DatasetFileMissingError(dataset.file_path) from exc

    bars = [
        {
            "time": pd.Timestamp(row["timestamp"]).date().isoformat(),
            "open": float(row["open"]),
            "high": float(row["high"]),
            "low": float(row["low"]),
            "close": float(row["close"]),
            "volume": int(row["volume"]),
        }
        for row in rows
    ]
    closes = [bar["close"] for bar in bars]
    functions = {"sma": indicators.sma, "ema": indicators.ema, "rsi": indicators.rsi}

    series = []
    for spec in specs:
        values = functions[spec.name](closes, spec.period)
        series.append(
            {
                "key": spec.key,
                "kind": spec.kind,
                # Warm-up bars are None. They are dropped rather than sent, so the line starts
                # at the first bar the indicator actually has a value for.
                "values": [
                    {"time": bar["time"], "value": value}
                    for bar, value in zip(bars, values, strict=True)
                    if value is not None
                ],
            }
        )

    return {
        "dataset_id": dataset.id,
        "symbol": symbol,
        "timeframe": dataset.timeframe,
        "bars": bars,
        "indicators": series,
    }


def _engine() -> tuple[Any, Any]:
    """Import the engine, adding the repo root to sys.path when running outside Docker.

    The same fallback run_service._engine_execution_module uses.
    """
    try:
        from engine import indicators
        from engine.data_loader import load_bars
    except ModuleNotFoundError:
        current = Path(__file__).resolve()
        for candidate in (Path.cwd(), Path.cwd().parent, current.parents[3]):
            engine_file = candidate / "engine" / "indicators.py"
            if engine_file.exists() and str(candidate) not in sys.path:
                sys.path.insert(0, str(candidate))
        from engine import indicators
        from engine.data_loader import load_bars
    return load_bars, indicators
```

Why each non-obvious choice:

- **`start.isoformat()`** — `load_bars` is typed `start: str | None` and interpolates it into SQL. The value is a `date` until the last moment, so the string it becomes can only ever be `YYYY-MM-DD`. The safety is the type at the HTTP boundary, not anything in `load_bars`, which stays untouched.
- **Duplicates are dropped** (`sma:3, SMA:3` → one series), before the count check, so a repeated spec cannot push a legitimate request over the limit.
- **`_engine()`** repeats the `sys.path` fallback `run_service._engine_execution_module` already uses. Inside Docker `engine` imports directly; the fallback is for running outside it.
- **Synchronous** — `build_bars_payload` does DuckDB I/O and up to six `O(n·period)` indicator passes. The worst legal request (six indicators at period ~500 over 1,305 bars) measured 0.31 s: fine for a request, too long to block the event loop. Step 5 runs it in a thread.

- [ ] **Step 5: Add the route**

In `backend/app/api/v1/datasets.py`, extend the imports:

```python
import uuid
from datetime import date

from fastapi import APIRouter, HTTPException
from starlette.concurrency import run_in_threadpool

from app.core.deps import DbSession
from app.schemas.dataset import BarsResponse, DatasetFetchRequest, DatasetResponse
from app.services import bars_service, dataset_service, market_data_service
```

And append, after `get_dataset`:

```python
@router.get("/{dataset_id}/bars", response_model=BarsResponse)
async def get_dataset_bars(
    dataset_id: uuid.UUID,
    db: DbSession,
    start: date | None = None,
    end: date | None = None,
    indicators: str = "",
) -> BarsResponse:
    """Daily bars plus indicator series, aligned to the same bars.

    `start` and `end` are typed `date`, so FastAPI rejects anything else with a 422 before
    this body runs. That is the guard for the f-string SQL inside engine.data_loader.
    """
    if start is not None and end is not None and start > end:
        raise HTTPException(status_code=422, detail="start must be on or before end")
    try:
        specs = bars_service.parse_indicator_specs(indicators)
    except bars_service.IndicatorSpecError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    dataset = await dataset_service.get_dataset(db, dataset_id)
    if dataset is None:
        raise HTTPException(status_code=404, detail="Dataset not found")

    try:
        payload = await run_in_threadpool(
            bars_service.build_bars_payload, dataset, start, end, specs
        )
    except bars_service.DatasetFileMissingError as exc:
        raise HTTPException(
            status_code=404,
            detail=f"Data file for this dataset is missing: {exc}. Fetch the symbol again.",
        ) from exc
    return BarsResponse.model_validate(payload)
```

Validation happens before the database lookup on purpose: a malformed request is rejected without a query.

- [ ] **Step 6: Run the tests and watch them pass**

```bash
docker compose exec backend pytest tests/test_datasets_bars_api.py -q
docker compose exec backend pytest tests engine/tests llm/tests -q
docker compose exec backend ruff check app/services/bars_service.py app/api/v1/datasets.py app/schemas/dataset.py tests/test_datasets_bars_api.py
```

Expected: `18 passed`; the full suite passes; ruff clean on those four files.

- [ ] **Step 7: Commit**

```bash
git add backend/app/services/bars_service.py backend/app/schemas/dataset.py backend/app/api/v1/datasets.py backend/tests/test_datasets_bars_api.py
git commit -m "serve dataset bars with engine-computed indicators

GET /api/v1/datasets/{id}/bars returns daily bars and indicator series
aligned to them. start and end are typed date, which is what keeps
load_bars' f-string SQL safe; indicator specs are whitelisted, bounded
to periods 2-500, and capped at six. The backend decides which pane an
indicator belongs in."
```

---

## Task 4: Price chart on the dataset page

The chart component, and the exploration surface that uses it.

**There is no frontend test runner, and adding one is out of scope** (spec, Testing). This task is verified by the type checker, the linter on touched files, a production build, and a manual render check that is **mandatory, not optional** — the spec is explicit that the work is not done until the chart has been seen.

**Files:**
- Modify: `frontend/package.json`, `frontend/pnpm-lock.yaml`
- Modify: `frontend/src/lib/types.ts`
- Create: `frontend/src/components/price-chart.tsx`
- Create: `frontend/src/components/indicator-picker.tsx`
- Create: `frontend/src/components/dataset-chart-panel.tsx`
- Create: `frontend/src/lib/dataset-format.ts`
- Create: `frontend/src/app/datasets/[id]/page.tsx`
- Modify: `frontend/src/app/datasets/page.tsx`

**Interfaces:**
- Consumes: `GET /api/v1/datasets/{id}/bars` (Task 3).
- Produces:
  - `PriceChart({ bars: Bar[], indicators: IndicatorSeries[], markers?: FillMarker[] })` — default export of `price-chart.tsx`
  - `DatasetChartPanel({ datasetId: string, start?: string, end?: string, markers?: FillMarker[] })` — default export of `dataset-chart-panel.tsx`
  - `FillMarker = { id, time, side, quantity, price, fees, pnl }` in `@/lib/types`, all numbers real numbers

- [ ] **Step 1: Add the dependency**

```bash
docker compose exec frontend pnpm add lightweight-charts@5.2.1 --save-exact
```

That updates `package.json` and `pnpm-lock.yaml` on the host through the bind mount. Then rebuild — **with `--renew-anon-volumes`**:

```bash
docker compose build frontend
docker compose up -d --renew-anon-volumes frontend
docker compose exec frontend grep '"version"' node_modules/lightweight-charts/package.json
```

Expected: `"version": "5.2.1",`. The compose file keeps `node_modules` in an anonymous volume; without `--renew-anon-volumes` the old volume survives the rebuild and the new package silently never appears. The Dockerfile installs with `--frozen-lockfile`, so the lockfile must be committed alongside `package.json`.

The API below was checked against 5.2.1's own `typings.d.ts`, per the spec's warning that series and marker APIs moved between v4 and v5: `chart.addSeries(CandlestickSeries | LineSeries, options, paneIndex)`, `createSeriesMarkers(series, markers)`, `chart.panes()[i].setStretchFactor(n)`, and `autoSize: true` (a `ResizeObserver`, so the component needs none of its own). `addCandlestickSeries` and `series.setMarkers` are v4 and do not exist here.

- [ ] **Step 2: Add the types**

Append to `frontend/src/lib/types.ts`:

```ts
/** One daily bar. `time` is a YYYY-MM-DD business day. */
export interface Bar {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface IndicatorPoint {
  time: string;
  value: number;
}

/** An indicator line. The backend decides the pane: overlays share the price pane. */
export interface IndicatorSeries {
  key: string;
  kind: "overlay" | "oscillator";
  values: IndicatorPoint[];
}

export interface BarsResponse {
  dataset_id: string;
  symbol: string;
  timeframe: string;
  bars: Bar[];
  indicators: IndicatorSeries[];
}

/** A trade drawn on the price chart. Numbers here are real numbers, not API strings. */
export interface FillMarker {
  id: string;
  time: string;
  side: "buy" | "sell";
  quantity: number;
  price: number;
  fees: number;
  pnl: number;
}
```

- [ ] **Step 3: Write the chart component**

Create `frontend/src/components/price-chart.tsx`:

```tsx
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
```

The details that were each found the hard way while verifying this code:

- **`NO_MARKERS`**, not `markers = []`. A default of `[]` is a new array every render, so the effect re-runs every render and rebuilds the chart; the hover `setHover` then triggers another render, and it loops.
- **The crosshair handler is an arrow function.** As a `function` declaration, TypeScript loses the `container` null-check narrowing and `tsc` fails with `TS18047: 'container' is possibly 'null'`.
- **Both pane stretch factors are set, 3 and 1.** Setting only the RSI pane to `0.35` — which the library's docs suggest yields ~26% — rendered it at 62px of 419 (15%). The docs contradict themselves on the semantics; setting both explicitly gives the intended 3:1.
- **`timeKey`** normalizes all three of the library's time forms. With `YYYY-MM-DD` data, 5.2.1 reports `param.time` as that same string, but the type admits a timestamp or a `BusinessDay` object too.
- Create and `chart.remove()` live in the same effect, so React 19 dev-mode double invocation builds, removes, and rebuilds one chart. Step 8 checks this.

- [ ] **Step 4: Write the indicator picker and the shared panel**

Create `frontend/src/components/indicator-picker.tsx`:

```tsx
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
```

Create `frontend/src/components/dataset-chart-panel.tsx`:

```tsx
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
```

`loading` is derived (`loadedKey !== url`) rather than set with `setLoading(true)` at the top of the effect. A synchronous `setState` in an effect body is an error under this project's `react-hooks/set-state-in-effect` rule — it is exactly what the three pre-existing lint errors are.

- [ ] **Step 5: Share the dataset formatting helpers**

Create `frontend/src/lib/dataset-format.ts` — these two functions move here, unchanged, from `frontend/src/app/datasets/page.tsx`:

```ts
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
```

In `frontend/src/app/datasets/page.tsx`, replace the imports and the two local functions at the top of the file:

```tsx
import { FormEvent, useCallback, useEffect, useState } from "react";
import { InlineProgress, SkeletonBlock } from "@/components/progress";
import { apiFetch } from "@/lib/api";
import type { Dataset, DatasetFetchRequest, ListResponse } from "@/lib/types";

function formatDate(value: string): string {
  return value ? value.slice(0, 10) : "-";
}

function sourceBadge(source: string): { label: string; className: string } {
  if (!source) return { label: "unknown", className: "border-zinc-700 bg-zinc-900 text-zinc-400" };
  if (source === "synthetic") {
    return { label: "synthetic", className: "border-amber-800 bg-amber-950/30 text-amber-300" };
  }
  return { label: source, className: "border-green-800 bg-green-950/30 text-green-300" };
}
```

with:

```tsx
import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";
import { InlineProgress, SkeletonBlock } from "@/components/progress";
import { apiFetch } from "@/lib/api";
import { formatDate, sourceBadge } from "@/lib/dataset-format";
import type { Dataset, DatasetFetchRequest, ListResponse } from "@/lib/types";
```

And link each row's name — replace:

```tsx
                      <td className="px-4 py-3 font-medium text-zinc-100">{dataset.name}</td>
```

with:

```tsx
                      <td className="px-4 py-3 font-medium">
                        <Link
                          href={`/datasets/${dataset.id}`}
                          className="text-blue-400 hover:text-blue-300 hover:underline"
                        >
                          {dataset.name}
                        </Link>
                      </td>
```

- [ ] **Step 6: Write the dataset detail page**

Create `frontend/src/app/datasets/[id]/page.tsx`:

```tsx
"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import DatasetChartPanel from "@/components/dataset-chart-panel";
import { InlineProgress, LoadingPanel } from "@/components/progress";
import { apiFetch } from "@/lib/api";
import { formatDate, sourceBadge } from "@/lib/dataset-format";
import type { Dataset } from "@/lib/types";

export default function DatasetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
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
```

- [ ] **Step 7: Type-check, lint, and build**

```bash
docker compose exec frontend pnpm exec tsc --noEmit
docker compose exec frontend pnpm exec eslint src/components/price-chart.tsx src/components/indicator-picker.tsx src/components/dataset-chart-panel.tsx "src/app/datasets/[id]/page.tsx" src/lib/dataset-format.ts src/lib/types.ts
docker compose run --rm frontend pnpm build
```

Expected: `tsc` silent; eslint clean on those files; the build lists `ƒ /datasets/[id]`. Build in a one-off container so it does not fight the running dev server over `.next`.

Linting `src/app/datasets/page.tsx` still reports **one** error, at the `void loadDatasets()` effect. It was there before this task; confirm it is that line and no other, and leave it.

- [ ] **Step 8: See it render (mandatory)**

With the stack running, fetch a real symbol on the Datasets page, then click its name.

1. Candlesticks render, with provenance above them.
2. Toggle **SMA 50**: a line over the price. Toggle **RSI 14**: a second pane below, about a quarter of the chart's height.
3. In the browser console: `document.querySelectorAll('.tv-lightweight-charts').length` must be `1`. Two means the create/dispose lifecycle is not idempotent under React dev-mode double invocation.
4. The network tab shows `.../bars?indicators=sma%3A50%2Crsi%3A14` — exactly the selected specs.
5. Open a dataset whose file is missing (a registered symbol after deleting its `data/market/*.parquet`): a red message names the file, not a spinner and not a 500.

Record what you saw in the commit message. If any of these fails, the task is not done.

- [ ] **Step 9: Commit**

```bash
git add frontend/package.json frontend/pnpm-lock.yaml frontend/src/lib/types.ts frontend/src/lib/dataset-format.ts frontend/src/components/price-chart.tsx frontend/src/components/indicator-picker.tsx frontend/src/components/dataset-chart-panel.tsx "frontend/src/app/datasets/[id]/page.tsx" frontend/src/app/datasets/page.tsx
git commit -m "price chart on a new dataset detail page

lightweight-charts 5.2.1, pinned, imported only by PriceChart. Overlays
draw on the price pane and oscillators on a second one, as the backend
classifies them. Dataset rows now link to the page.

Manual check: <what you saw in Step 8>"
```

---

## Task 5: Fills on the run page

**Files:**
- Create: `frontend/src/components/run-price-chart.tsx`
- Modify: `frontend/src/app/runs/[id]/page.tsx`
- Modify: `README.md`

**Interfaces:**
- Consumes: `DatasetChartPanel`, `FillMarker` (Task 4); `GET /api/v1/runs/{id}/trades` (existing).
- Produces: `RunPriceChart({ run: Run, dataset: Dataset | null, start?: string, end?: string })`, and `MAX_CHART_TRADES = 1000`.

- [ ] **Step 1: Write the run chart container**

Create `frontend/src/components/run-price-chart.tsx`:

```tsx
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
  }, [run.id]);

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

function toFillMarker(trade: Trade): FillMarker {
  // Decimal columns arrive from the API as strings ("136.418175") despite the Trade type
  // saying number. Convert here, once, so the chart only ever sees numbers.
  return {
    id: trade.id,
    time: String(trade.timestamp).slice(0, 10),
    side: trade.side,
    quantity: Number(trade.quantity),
    price: Number(trade.price),
    fees: Number(trade.fees ?? 0),
    pnl: Number(trade.pnl),
  };
}
```

- **The fills get their own fetch.** The page's `trades` state is one page of the table — `TRADE_PAGE_SIZE = 25`, refetched on every page and sort change. Drawing it would show 25 of a run's fills and swap them as the table is paged.
- **`limit` is explicit.** The endpoint defaults to 100 (`run_service.py:111`), which truncates without saying so.
- **`toFillMarker` converts with `Number()`.** Decimal columns arrive as strings. Leave it out and `fill.price.toLocaleString(...)` formats a string, and the P&L color test compares a string to `0`.
- **The stale-dataset note** is an addition to the spec. `register_dataset` overwrites a dataset's file when its symbol is fetched again, so a run's bars can change under it; `run.dataset_version` holds the checksum the run saw. Comparing the two costs nothing and stops the chart from quietly showing different bars from the ones the run traded on — the failure the spec's whole indicator section exists to prevent.

- [ ] **Step 2: Put it on the run page**

In `frontend/src/app/runs/[id]/page.tsx`, add the import next to `RunStatusBadge`:

```tsx
import RunPriceChart from "@/components/run-price-chart";
import RunStatusBadge from "@/components/run-status-badge";
```

Then, directly above the Equity Curve section, replace:

```tsx
      {run.status === "completed" && chartData.length > 0 ? (
        <section className="mt-8">
          <h2 className="text-lg font-semibold">Equity Curve</h2>
```

with:

```tsx
      {run.status === "completed" ? (
        <section className="mt-8">
          <h2 className="text-lg font-semibold">Price &amp; Fills</h2>
          <div className="mt-4">
            <RunPriceChart
              run={run}
              dataset={dataset}
              start={chartData[0]?.timestamp.slice(0, 10) || undefined}
              end={chartData[chartData.length - 1]?.timestamp.slice(0, 10) || undefined}
            />
          </div>
        </section>
      ) : null}

      {run.status === "completed" && chartData.length > 0 ? (
        <section className="mt-8">
          <h2 className="text-lg font-semibold">Equity Curve</h2>
```

Price and fills first — what happened — then equity, the consequence. The range comes from the run's equity points, which are exactly the bars the worker fed the strategy; with no equity points, `start` and `end` are omitted and the whole dataset is drawn. Indicators start off: Rewind does not record which indicators a strategy used, and guessing from its code would sometimes be wrong.

- [ ] **Step 3: Document it**

In `README.md`, add a section after `## Market Data` and before `## Execution Model`:

```markdown
## Charts

Every dataset has a page, linked from the Datasets list: its provenance — source, date range, bar count, checksum — above a candlestick chart. Toggle SMA 20, 50 and 200, EMA 20, and RSI 14. Moving averages draw over price; RSI gets its own pane.

A completed run's page adds the same chart over the dates the run traded, with every fill marked: buys below the bar, sells above. Hover a marker for quantity, fill price, fees, and realized P&L. With the default `next_open` fill mode a marker sits on the bar *after* the one that produced the signal — the execution model, visible. Runs with more than 1,000 fills show the first 1,000 and say so.

Indicators are computed by `engine.indicators`, the same functions strategies call from `next()` (`sma_last`, `ema_last`, `rsi_last`), so the chart and a strategy cannot disagree about a value. RSI is the simple-average form the sample RSI strategy uses, not Wilder's smoothing.
```

And in the `## API Surface` list, after `GET /api/v1/datasets/{dataset_id}`:

```markdown
- `GET /api/v1/datasets/{dataset_id}/bars?start=&end=&indicators=sma:20,rsi:14`
```

- [ ] **Step 4: Type-check, lint, and build**

```bash
docker compose exec frontend pnpm exec tsc --noEmit
docker compose exec frontend pnpm exec eslint src/components/run-price-chart.tsx "src/app/runs/[id]/page.tsx"
docker compose run --rm frontend pnpm build
```

Expected: `tsc` silent, build succeeds. `src/app/runs/[id]/page.tsx` reports **two** eslint errors, both `react-hooks/set-state-in-effect`, in the dataset-fetch effect and the `loadTrades` effect — both pre-existing, one line lower than before because of the added import. Confirm those are the only two and leave them; `run-price-chart.tsx` must be clean.

- [ ] **Step 5: See the fills land (mandatory)**

Run the SMA Crossover sample on a real dataset and open the completed run.

1. **Price & Fills** appears above **Equity Curve**.
2. The network tab shows one trades request with `limit=1000&offset=0&sort_by=timestamp&sort_dir=asc`, separate from the table's `limit=25` request.
3. Pick a row in the trades table. Find that date on the chart and hover the bar: the tooltip's side, quantity, fill price and fees match the row exactly, and for a sell, the realized P&L too. Hovering a bar with no fill shows no tooltip.
4. Sort the trades table by P&L and page through it: the markers on the chart do not change.
5. Open a run with no dataset: a note appears and no bars request is made.

This check was performed against the prototype of this code: on the AAPL sample the Nov 12 2024 marker read "BUY 10 @ $176.43, Fees $0.00" and the Nov 20 marker "SELL 10 @ $182.69, Fees $0.05, Realized P&L $62.55", both matching their trade records exactly. Do it again against the real stack.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/run-price-chart.tsx "frontend/src/app/runs/[id]/page.tsx" README.md
git commit -m "draw a run's fills on its price chart

The chart fetches every fill itself, up to 1000 and in time order,
instead of reusing the trades table's 25-row page. Markers show side,
quantity, price, fees and realized P&L. Notes flag a truncated run and
a dataset re-fetched since the run.

Manual check: <what you saw in Step 5>"
```

---

## Self-Review

**Spec coverage.** Indicators in the engine, their conventions, and the two-shape design → Task 1. Migrating the samples, and the corrected claim that only two of four are affected → Task 2. Bars API: one endpoint, `date`-typed `start`/`end`, whitelisted and bounded specs, the six-spec cap, backend-owned `kind`, `YYYY-MM-DD` time, missing file as a 404 naming it → Task 3. Chart component, strict isolation of `lightweight-charts`, pure presentation → Task 4 Step 3. `/datasets/[id]` with provenance, and list rows linking to it → Task 4. `/runs/[id]` chart above equity, the separate unpaginated fetch, `MAX_CHART_TRADES`, indicators off by default, the no-dataset note → Task 5. Every row of the spec's error table has a test (Task 3) or a manual check (Tasks 4–5). Testing table: `test_indicators.py`, the extended `test_sample_strategy_library.py`, and `test_datasets_bars_api.py`, including all three tests the spec singles out — agreement, warm-up, injection. README → Task 5. Risks: exact version pinned and the API read from its own typings (Task 4 Step 1); manual render check mandatory (Tasks 4–5); strict-mode double chart checked explicitly (Task 4 Step 8); native panes in 5.2.1 worked, so the two-chart fallback is not needed.

**Additions beyond the spec, each small and argued in place:** the `docker-compose.yml` mount that makes the documented test command run at all (Task 1 Step 1); the stale-dataset note (Task 5 Step 1); the unplaced-fill note in `DatasetChartPanel`; dropping duplicate indicator specs; running the bars computation in a thread.

**How this plan was checked.** Every code block above was run before it was written down, in a scratch copy of the repo, and each one is verbatim in a file that passed: the 41 indicator tests and 4 equivalence tests against the real AAPL sample, the 18 endpoint tests, and the full backend (93) and engine (90) suites with every change applied — plus ruff on every touched file, `tsc`, eslint, and `next build` against an install of `lightweight-charts` 5.2.1, and a rendered check in a browser of both pages with real bars and real fills. The Task 2 swap script was run as written and produced a byte-identical file. The Task 1 mount was checked by reproducing the container's directory layout: the documented command went from "Interrupted" to 145 passing. Five realistic mutations were each caught by at least one test.

**What that check could not cover.** It ran without Docker and without Postgres: database lookups were stubbed and the backend ran directly under Python 3.13. The Docker-specific steps — the compose mount, `pnpm add` inside the container, `--renew-anon-volumes`, and the in-container commands — are written from the compose file and Dockerfile but were not executed. The manual checks in Tasks 4 and 5 against the real stack are the first time they run.

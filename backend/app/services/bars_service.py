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

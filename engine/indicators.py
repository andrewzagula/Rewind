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

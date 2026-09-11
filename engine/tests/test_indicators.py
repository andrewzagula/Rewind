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

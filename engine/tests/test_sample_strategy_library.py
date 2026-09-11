import json
from pathlib import Path

import pytest

from engine.data_loader import load_bars
from engine.executor import run_backtest
from engine.strategy_runner import load_strategy_class
from engine.strategy_validator import validate_strategy_code

SAMPLES_PATH = (
    Path(__file__).resolve().parents[2] / "frontend" / "src" / "lib" / "sample-strategies.json"
)


def _load_samples() -> list[dict]:
    return json.loads(SAMPLES_PATH.read_text())


def _sample_rows() -> list[dict]:
    closes = (
        [100.0 + index * 0.8 for index in range(30)]
        + [124.0 - index * 1.8 for index in range(25)]
        + [79.0 + index * 2.2 for index in range(45)]
    )
    return [
        {
            "symbol": "TEST",
            "timestamp": f"2024-01-{index + 1:02d}",
            "open": close * 0.99,
            "high": close * 1.01,
            "low": close * 0.98,
            "close": close,
            "volume": 1_000_000 + index,
        }
        for index, close in enumerate(closes)
    ]


@pytest.mark.parametrize("sample", _load_samples(), ids=lambda sample: sample["id"])
def test_sample_strategy_validates_loads_and_runs(sample: dict) -> None:
    validation = validate_strategy_code(sample["code"])
    assert validation.valid, validation.errors

    strategy_class = load_strategy_class(sample["code"])
    result = run_backtest(strategy_class(), _sample_rows(), params={})

    assert len(result.equity_curve) == len(_sample_rows())
    assert len(result.equity_points) == len(_sample_rows())
    assert result.metrics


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

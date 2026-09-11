import uuid
from datetime import UTC, datetime
from types import SimpleNamespace

import pandas as pd
import pytest

try:
    import worker
except ModuleNotFoundError:
    from backend import worker


class _FakeSessionCM:
    """Async context manager standing in for ``async_session()``."""

    def __init__(self, db: "_FakeDb") -> None:
        self._db = db

    async def __aenter__(self) -> "_FakeDb":
        return self._db

    async def __aexit__(self, *exc_info: object) -> bool:
        return False


class _FakeDb:
    """Fake AsyncSession recording calls in order.

    ``fail_after_add`` controls whether the first ``commit()`` that happens
    after a trade was ``add()``-ed should raise, simulating the results
    save failing.
    """

    def __init__(
        self,
        run: SimpleNamespace,
        strategy: SimpleNamespace,
        *,
        fail_after_add: bool = False,
    ) -> None:
        self.run = run
        self.strategy = strategy
        self.fail_after_add = fail_after_add
        self._trades_added = False
        self._raised_once = False
        self.added: list[object] = []
        self.log: list[str] = []

    async def get(self, model: type, _ident: object) -> object:
        self.log.append(f"get:{model.__name__}")
        if model is worker.Run:
            return self.run
        if model is worker.Strategy:
            return self.strategy
        raise AssertionError(f"unexpected get() for {model!r}")

    def add(self, obj: object) -> None:
        self.log.append("add")
        self.added.append(obj)
        if isinstance(obj, worker.Trade):
            self._trades_added = True

    async def commit(self) -> None:
        self.log.append("commit")
        if self.fail_after_add and self._trades_added and not self._raised_once:
            self._raised_once = True
            raise RuntimeError("simulated commit failure")

    async def rollback(self) -> None:
        self.log.append("rollback")


def _make_run() -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid.uuid4(),
        strategy_id=uuid.uuid4(),
        dataset_id=None,
        params={},
        status="pending",
        started_at=None,
        completed_at=None,
        metrics={},
        artifacts={},
        error=None,
    )


def _make_strategy() -> SimpleNamespace:
    return SimpleNamespace(code="class Dummy: ...")


def _canned_result(trades: list[dict]) -> dict:
    return {
        "trades": trades,
        "metrics": {"total_return": 0.1},
        "equity_curve": [100_000, 100_100],
        "equity_points": [{"index": 0, "value": 100_000}],
        "execution": {},
        "rejected_orders": [],
    }


def _patch_session(monkeypatch: pytest.MonkeyPatch, db: _FakeDb) -> None:
    monkeypatch.setattr(worker, "async_session", lambda: _FakeSessionCM(db))


@pytest.mark.asyncio
async def test_run_backtest_stores_tz_aware_utc_timestamp_for_naive_pandas_timestamp(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run = _make_run()
    strategy = _make_strategy()
    db = _FakeDb(run, strategy)
    _patch_session(monkeypatch, db)

    trade = {
        "symbol": "AAPL",
        "side": "buy",
        "quantity": 1,
        "price": 100.0,
        "timestamp": pd.Timestamp("2021-11-22 00:00:00"),
        "pnl": 0,
        "fees": 0,
    }
    monkeypatch.setattr(
        worker, "execute_backtest_with_timeout", lambda **_kwargs: _canned_result([trade])
    )

    result = await worker.run_backtest({}, str(run.id))

    assert result["status"] == "completed"
    saved_trades = [obj for obj in db.added if isinstance(obj, worker.Trade)]
    assert len(saved_trades) == 1
    saved_timestamp = saved_trades[0].timestamp
    assert saved_timestamp.tzinfo is not None
    assert saved_timestamp == datetime(2021, 11, 22, tzinfo=UTC)


@pytest.mark.asyncio
async def test_run_backtest_rolls_back_before_recording_a_failed_save(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run = _make_run()
    strategy = _make_strategy()
    db = _FakeDb(run, strategy, fail_after_add=True)
    _patch_session(monkeypatch, db)

    trade = {
        "symbol": "AAPL",
        "side": "buy",
        "quantity": 1,
        "price": 100.0,
        "timestamp": pd.Timestamp("2021-11-22 00:00:00"),
        "pnl": 0,
        "fees": 0,
    }
    monkeypatch.setattr(
        worker, "execute_backtest_with_timeout", lambda **_kwargs: _canned_result([trade])
    )

    result = await worker.run_backtest({}, str(run.id))

    assert result["status"] == "failed"
    assert result["error"]

    # The commit that raised must be followed by a rollback, and only then
    # by the commit that records the failure.
    commit_and_rollback = [entry for entry in db.log if entry in ("commit", "rollback")]
    failing_commit_index = commit_and_rollback.index("commit", 1)
    assert commit_and_rollback[failing_commit_index + 1] == "rollback"
    assert commit_and_rollback[failing_commit_index + 2] == "commit"

    assert run.status == "failed"
    assert run.error


@pytest.mark.asyncio
async def test_run_backtest_falls_back_to_now_utc_when_trade_has_no_timestamp(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run = _make_run()
    strategy = _make_strategy()
    db = _FakeDb(run, strategy)
    _patch_session(monkeypatch, db)

    trade = {
        "symbol": "AAPL",
        "side": "buy",
        "quantity": 1,
        "price": 100.0,
        "pnl": 0,
        "fees": 0,
    }
    monkeypatch.setattr(
        worker, "execute_backtest_with_timeout", lambda **_kwargs: _canned_result([trade])
    )

    before = datetime.now(UTC)
    result = await worker.run_backtest({}, str(run.id))
    after = datetime.now(UTC)

    assert result["status"] == "completed"
    saved_trades = [obj for obj in db.added if isinstance(obj, worker.Trade)]
    assert len(saved_trades) == 1
    saved_timestamp = saved_trades[0].timestamp
    assert saved_timestamp.tzinfo is not None
    assert before <= saved_timestamp <= after


@pytest.mark.asyncio
async def test_run_backtest_falls_back_to_now_utc_when_trade_timestamp_is_empty_string(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run = _make_run()
    strategy = _make_strategy()
    db = _FakeDb(run, strategy)
    _patch_session(monkeypatch, db)

    trade = {
        "symbol": "AAPL",
        "side": "buy",
        "quantity": 1,
        "price": 100.0,
        "timestamp": "",
        "pnl": 0,
        "fees": 0,
    }
    monkeypatch.setattr(
        worker, "execute_backtest_with_timeout", lambda **_kwargs: _canned_result([trade])
    )

    before = datetime.now(UTC)
    result = await worker.run_backtest({}, str(run.id))
    after = datetime.now(UTC)

    assert result["status"] == "completed"
    saved_trades = [obj for obj in db.added if isinstance(obj, worker.Trade)]
    assert len(saved_trades) == 1
    saved_timestamp = saved_trades[0].timestamp
    assert saved_timestamp.tzinfo is not None
    assert before <= saved_timestamp <= after

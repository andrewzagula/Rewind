import logging
import multiprocessing
import sys
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path
from queue import Empty
from typing import Any

import pandas as pd
from arq.connections import RedisSettings

from app.core.config import settings
from app.core.database import async_session
from app.models.dataset import Dataset
from app.models.run import Run
from app.models.strategy import Strategy
from app.models.trade import Trade
from app.services.dataset_service import resolve_dataset_path

logger = logging.getLogger(__name__)

BACKTEST_TIMEOUT_SECONDS = 15
DATA_DIR = next(
    (
        candidate
        for candidate in (
            Path(__file__).resolve().parent / "data" / "sample",
            Path(__file__).resolve().parent.parent / "data" / "sample",
            Path.cwd() / "data" / "sample",
            Path.cwd().parent / "data" / "sample",
        )
        if candidate.exists()
    ),
    Path(__file__).resolve().parent.parent / "data" / "sample",
)


def _add_repo_roots_to_path() -> None:
    current = Path(__file__).resolve()
    candidates = [
        Path.cwd(),
        Path.cwd().parent,
        current.parent,
        current.parent.parent,
    ]
    for candidate in candidates:
        if (candidate / "engine" / "strategy_runner.py").exists():
            candidate_str = str(candidate)
            if candidate_str not in sys.path:
                sys.path.insert(0, candidate_str)


def _execute_backtest_payload(
    strategy_code: str,
    params: dict[str, Any],
    symbol: str,
    timeframe: str,
    initial_cash: float,
    data_dir: str,
    data_file_path: str,
) -> dict[str, Any]:
    _add_repo_roots_to_path()

    from engine.data_loader import load_bars
    from engine.executor import run_backtest as execute
    from engine.strategy_runner import load_strategy_class

    strategy_cls = load_strategy_class(strategy_code)
    strategy_instance = strategy_cls()
    bars = load_bars(
        symbol,
        timeframe,
        data_dir=Path(data_dir),
        file_path=Path(data_file_path) if data_file_path else None,
    )
    result = execute(
        strategy=strategy_instance,
        data=bars,
        params=params,
        initial_cash=initial_cash,
    )
    return {
        "metrics": result.metrics,
        "equity_curve": result.equity_curve,
        "equity_points": result.equity_points,
        "trades": result.trades,
        "rejected_orders": result.rejected_orders,
        "execution": result.execution,
    }


def _execute_backtest_child(
    queue: multiprocessing.Queue,
    strategy_code: str,
    params: dict[str, Any],
    symbol: str,
    timeframe: str,
    initial_cash: float,
    data_dir: str,
    data_file_path: str,
) -> None:
    try:
        queue.put(
            {
                "ok": True,
                "result": _execute_backtest_payload(
                    strategy_code,
                    params,
                    symbol,
                    timeframe,
                    initial_cash,
                    data_dir,
                    data_file_path,
                ),
            }
        )
    except Exception as exc:
        queue.put({"ok": False, "error": str(exc)})


def execute_backtest_with_timeout(
    strategy_code: str,
    params: dict[str, Any],
    symbol: str,
    timeframe: str,
    initial_cash: float,
    data_dir: Path = DATA_DIR,
    data_file_path: Path | None = None,
    timeout_seconds: float = BACKTEST_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    queue: multiprocessing.Queue = multiprocessing.Queue(maxsize=1)
    process = multiprocessing.Process(
        target=_execute_backtest_child,
        args=(
            queue,
            strategy_code,
            params,
            symbol,
            timeframe,
            initial_cash,
            str(data_dir),
            str(data_file_path) if data_file_path is not None else "",
        ),
        daemon=True,
    )
    process.start()
    deadline = time.monotonic() + timeout_seconds
    payload: dict[str, Any] | None = None
    while time.monotonic() < deadline:
        try:
            payload = queue.get(timeout=0.05)
            break
        except Empty:
            if not process.is_alive():
                process.join()
                try:
                    payload = queue.get_nowait()
                except Empty:
                    payload = None
                break

    if payload is None:
        if process.is_alive():
            process.terminate()
            process.join(1)
            raise TimeoutError(
                f"Strategy execution timed out after {timeout_seconds:g} seconds."
            )
        raise RuntimeError(
            "Strategy execution failed without returning a result "
            f"(exit code {process.exitcode})."
        )

    process.join(1)

    if not payload["ok"]:
        raise RuntimeError(payload["error"])

    return payload["result"]


def _trade_timestamp(raw: Any) -> datetime:
    """Coerce a trade timestamp to a tz-aware UTC ``datetime``.

    ``engine.data_loader`` returns tz-naive ``pandas.Timestamp`` values (a
    bar's calendar date at midnight, DuckDB -> pandas), which asyncpg
    refuses for the ``TIMESTAMP WITH TIME ZONE`` trades.timestamp column.
    A naive value carries no timezone information, so treat it as UTC;
    that keeps the same calendar date the frontend reads from the stored
    instant. Accepts a ``pandas.Timestamp``, a ``datetime``, or an ISO
    string; falls back to now (UTC) when missing (``None`` or an empty
    string -- ``pd.Timestamp("")`` is ``NaT``, not a usable timestamp).
    """
    if not raw:
        return datetime.now(UTC)
    if isinstance(raw, str):
        raw = pd.Timestamp(raw)
    if isinstance(raw, pd.Timestamp):
        raw = raw.to_pydatetime()
    if raw.tzinfo is None:
        return raw.replace(tzinfo=UTC)
    return raw.astimezone(UTC)


def _trade_metadata(trade: dict[str, Any]) -> dict[str, Any]:
    """Execution details worth keeping per trade, in JSON-safe form."""
    keys = (
        "requested_quantity",
        "reference_price",
        "signal_timestamp",
        "commission",
        "regulatory_fees",
        "slippage",
        "reason",
    )
    metadata: dict[str, Any] = {}
    for key in keys:
        value = trade.get(key)
        if value is None or value == "":
            continue
        metadata[key] = value.isoformat() if hasattr(value, "isoformat") else value
    return metadata


async def run_backtest(ctx: dict, run_id: str) -> dict:
    async with async_session() as db:
        run = await db.get(Run, uuid.UUID(run_id))
        if run is None:
            logger.error("Run %s not found", run_id)
            return {"run_id": run_id, "status": "failed", "error": "Run not found"}

        run.status = "running"
        run.started_at = datetime.now(UTC)
        await db.commit()

        try:
            strategy_model = await db.get(Strategy, run.strategy_id)
            if strategy_model is None:
                raise ValueError(f"Strategy {run.strategy_id} not found")

            dataset = None
            data_file_path = None
            if run.dataset_id is not None:
                dataset = await db.get(Dataset, run.dataset_id)
                if dataset is None:
                    raise ValueError(f"Dataset {run.dataset_id} not found")
                data_file_path = resolve_dataset_path(dataset.file_path)

            symbol = run.params.get("symbol", "AAPL")
            timeframe = run.params.get("timeframe", "1d")
            if dataset is not None:
                symbol = symbol or (dataset.symbols[0] if dataset.symbols else "")
                timeframe = timeframe or dataset.timeframe
            result = execute_backtest_with_timeout(
                strategy_code=strategy_model.code,
                params=run.params,
                symbol=symbol,
                timeframe=timeframe,
                initial_cash=run.params.get("initial_cash", 100_000.0),
                data_file_path=data_file_path,
            )

            for t in result["trades"]:
                trade = Trade(
                    run_id=run.id,
                    symbol=t["symbol"],
                    side=t["side"],
                    quantity=t["quantity"],
                    price=t["price"],
                    timestamp=_trade_timestamp(t.get("timestamp")),
                    pnl=t.get("pnl", 0),
                    fees=t.get("fees", 0),
                    metadata_=_trade_metadata(t),
                )
                db.add(trade)

            run.status = "completed"
            run.metrics = result["metrics"]
            run.artifacts = {
                "equity_curve": result["equity_curve"],
                "equity_points": result["equity_points"],
                "execution": result.get("execution", {}),
                "rejected_orders": result.get("rejected_orders", []),
            }
            run.completed_at = datetime.now(UTC)
            await db.commit()

            logger.info("Run %s completed: %s", run_id, result["metrics"])
            return {"run_id": run_id, "status": "completed"}

        except Exception as e:
            logger.exception("Run %s failed", run_id)
            await db.rollback()
            run.status = "failed"
            run.error = str(e)
            run.completed_at = datetime.now(UTC)
            await db.commit()
            return {"run_id": run_id, "status": "failed", "error": str(e)}


class WorkerSettings:
    functions = [run_backtest]
    redis_settings = RedisSettings.from_dsn(settings.redis_url)

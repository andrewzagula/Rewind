import uuid
from types import SimpleNamespace
from typing import Any

from sqlalchemy.sql.dml import Delete, Update

from app.services import strategy_service


class RecordingDb:
    """Records the writes delete_strategy issues, in order.

    Postgres enforces three foreign keys that point at a strategy's runs: runs.strategy_id,
    trades.run_id, and messages.linked_run_id. None cascade, so the order of these writes is
    the whole fix, and it is what these tests pin.
    """

    def __init__(self, strategy: Any) -> None:
        self.strategy = strategy
        self.steps: list[tuple[str, str, Any]] = []

    async def get(self, _model: object, _ident: uuid.UUID) -> Any:
        return self.strategy

    async def execute(self, statement: Any) -> None:
        kind = "update" if isinstance(statement, Update) else "delete"
        assert isinstance(statement, Update | Delete), f"unexpected statement: {statement}"
        params = statement.compile().params
        self.steps.append((kind, statement.table.name, params))

    async def delete(self, obj: Any) -> None:
        self.steps.append(("delete-object", type(obj).__name__, obj))

    async def commit(self) -> None:
        self.steps.append(("commit", "", None))


async def test_delete_strategy_clears_dependents_before_the_strategy() -> None:
    strategy_id = uuid.uuid4()
    strategy = SimpleNamespace(id=strategy_id)
    db = RecordingDb(strategy)

    deleted = await strategy_service.delete_strategy(db, strategy_id)  # type: ignore[arg-type]

    assert deleted is True
    assert [(kind, table) for kind, table, _ in db.steps] == [
        ("update", "messages"),
        ("delete", "trades"),
        ("delete", "runs"),
        ("delete-object", "SimpleNamespace"),
        ("commit", ""),
    ]
    # Every write is scoped to this strategy's runs, not the whole table.
    for kind, table, params in db.steps[:3]:
        assert strategy_id in params.values(), f"{kind} on {table} is not scoped to the strategy"
    # Chat history survives: messages are unlinked from the run, never deleted.
    assert db.steps[0][2]["linked_run_id"] is None
    assert db.steps[3][2] is strategy


async def test_delete_strategy_reports_a_missing_strategy_without_writing() -> None:
    db = RecordingDb(strategy=None)

    deleted = await strategy_service.delete_strategy(db, uuid.uuid4())  # type: ignore[arg-type]

    assert deleted is False
    assert db.steps == []

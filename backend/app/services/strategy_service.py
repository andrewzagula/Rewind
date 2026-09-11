import uuid

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.message import Message
from app.models.run import Run
from app.models.strategy import Strategy
from app.models.trade import Trade
from app.schemas.strategy import StrategyCreate, StrategyUpdate
from app.services.strategy_validation_service import validate_strategy_code_for_api


async def create_strategy(db: AsyncSession, data: StrategyCreate) -> Strategy:
    validate_strategy_code_for_api(data.code)
    strategy = Strategy(**data.model_dump())
    db.add(strategy)
    await db.commit()
    await db.refresh(strategy)
    return strategy


async def get_strategy(db: AsyncSession, strategy_id: uuid.UUID) -> Strategy | None:
    return await db.get(Strategy, strategy_id)


async def list_strategies(
    db: AsyncSession, limit: int = 20, offset: int = 0
) -> tuple[list[Strategy], int]:
    total = await db.scalar(select(func.count()).select_from(Strategy))
    result = await db.execute(
        select(Strategy).order_by(Strategy.created_at.desc()).limit(limit).offset(offset)
    )
    return list(result.scalars().all()), total or 0


async def update_strategy(
    db: AsyncSession, strategy_id: uuid.UUID, data: StrategyUpdate
) -> Strategy | None:
    strategy = await db.get(Strategy, strategy_id)
    if strategy is None:
        return None
    updates = data.model_dump(exclude_unset=True)
    if updates:
        if "code" in updates:
            validate_strategy_code_for_api(updates["code"])
            strategy.version += 1
        for key, value in updates.items():
            setattr(strategy, key, value)
        await db.commit()
        await db.refresh(strategy)
    return strategy


async def delete_strategy(db: AsyncSession, strategy_id: uuid.UUID) -> bool:
    """Delete a strategy along with its runs and their trades, in one transaction.

    None of the foreign keys pointing at a strategy's runs cascade, so dependents are
    cleared first. Chat messages are unlinked from those runs rather than deleted, so
    conversations survive the strategy they discussed.
    """
    strategy = await db.get(Strategy, strategy_id)
    if strategy is None:
        return False
    run_ids = select(Run.id).where(Run.strategy_id == strategy_id)
    await db.execute(
        update(Message).where(Message.linked_run_id.in_(run_ids)).values(linked_run_id=None)
    )
    await db.execute(delete(Trade).where(Trade.run_id.in_(run_ids)))
    await db.execute(delete(Run).where(Run.strategy_id == strategy_id))
    await db.delete(strategy)
    await db.commit()
    return True

import uuid
from datetime import date

from fastapi import APIRouter, HTTPException
from starlette.concurrency import run_in_threadpool

from app.core.deps import DbSession
from app.schemas.dataset import BarsResponse, DatasetFetchRequest, DatasetResponse
from app.services import bars_service, dataset_service, market_data_service

router = APIRouter(prefix="/datasets", tags=["datasets"])


@router.get("", response_model=dict)
async def list_datasets(
    db: DbSession,
    limit: int = 100,
    offset: int = 0,
) -> dict:
    items, total = await dataset_service.list_datasets(db, limit, offset)
    return {"items": [DatasetResponse.model_validate(dataset) for dataset in items], "total": total}


@router.post("/fetch", response_model=DatasetResponse, status_code=201)
async def fetch_dataset(data: DatasetFetchRequest, db: DbSession) -> DatasetResponse:
    """Download real daily bars for a symbol, store them as Parquet, and register a dataset."""
    try:
        dataset = await market_data_service.fetch_and_register(
            db, data.symbol, data.start_date, data.end_date
        )
    except market_data_service.MarketDataValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except market_data_service.MarketDataError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return DatasetResponse.model_validate(dataset)


@router.get("/{dataset_id}", response_model=DatasetResponse)
async def get_dataset(dataset_id: uuid.UUID, db: DbSession) -> DatasetResponse:
    dataset = await dataset_service.get_dataset(db, dataset_id)
    if dataset is None:
        raise HTTPException(status_code=404, detail="Dataset not found")
    return DatasetResponse.model_validate(dataset)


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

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
@pytest.mark.parametrize("param", ["start", "end"])
@pytest.mark.parametrize(
    "value",
    [
        "not-a-date",
        "2024-13-01",
        # The injection test. load_bars builds SQL with f-strings; this must never reach it.
        "2024-01-01' OR '1'='1",
        "2024-01-01'; DROP TABLE x; --",
    ],
)
async def test_a_date_param_that_is_not_a_date_is_rejected_before_any_query(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, param: str, value: str
) -> None:
    dataset = _dataset()
    _serve(monkeypatch, dataset)

    response = await client.get(f"/api/v1/datasets/{dataset.id}/bars", params={param: value})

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
async def test_indicator_cap_is_enforced_before_parsing_later_specs(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Seven valid, distinct specs followed by a malformed token. If the cap were only
    # checked after the whole string is parsed, the malformed token would be reached first
    # and its own error would win. The cap must fire as soon as the 7th spec is appended.
    dataset = _dataset()
    _serve(monkeypatch, dataset)

    response = await client.get(
        f"/api/v1/datasets/{dataset.id}/bars",
        params={"indicators": "sma:2,sma:3,sma:4,sma:5,sma:6,sma:7,sma:8,not-a-spec"},
    )

    assert response.status_code == 422
    assert "At most 6" in response.json()["detail"]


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

# Chat Sidebar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move Rewind's chat from its own `/chat` page into a sidebar that sits beside every page and knows which run, comparison, strategy, or dataset you are looking at.

**Architecture:** A `ChatProvider` in the root layout holds open/closed state, the current conversation id, and the context the current page registered via `useChatContext()`. `ChatSidebar` renders beside the page in the same layout, so it survives navigation and keeps streaming. The existing 1,256-line `app/chat/page.tsx` is dismantled into `components/chat/` in refactor-only steps before the sidebar consumes it — the app must work at every commit. The backend gains two context types, makes each message's context authoritative, and reports a deleted context object as a stream event instead of a 404.

**Tech Stack:** FastAPI + SQLAlchemy 2 async + Pydantic v2 + pytest (backend); Next.js 16 App Router + React 19 + TypeScript + Tailwind (frontend); Docker Compose for both.

**Spec:** `docs/superpowers/specs/2026-09-11-chat-sidebar-design.md`

## Global Constraints

- **Backend tests run in Docker:** `docker compose exec backend pytest tests engine/tests llm/tests`. A bare `pytest` from the host collects nothing.
- **Docker is not on PATH.** Every PowerShell block must prefix it: `$env:PATH = "C:\Users\andre\AppData\Local\Programs\DockerDesktop\resources\bin;$env:PATH"`.
- **The app is served on host port 3001, not 3000** — port 3000 belongs to the user's other project. The compose override that does this lives in the session scratchpad and is not in the repo.
- **The frontend container does not hot-reload host edits** on this Docker-on-Windows setup. Run `docker compose restart frontend` before any browser check.
- **There is no frontend test runner.** Frontend verification is `pnpm exec tsc --noEmit`, `pnpm exec eslint <touched files>`, `pnpm build`, and the browser checklist in Task 12.
- **No attribution lines** in commit messages.
- **Sidebar width is 420px**; it overlays the page below the `lg` breakpoint (1024px).
- **`localStorage` keys** are exactly `rewind.chat.open` and `rewind.chat.sessionId`.
- **The generated-strategy draft key** is exactly `rewind.generatedStrategyDraft.v1` and it uses `sessionStorage`, not `localStorage`.
- **Moved, not redesigned.** Action execution, run polling, and action auditing are moved verbatim. Anything rewritten instead of moved is a review finding.

---

### Task 1: Strategy chat context (backend)

**Files:**
- Modify: `backend/app/services/chat_context_service.py`
- Modify: `backend/app/schemas/chat.py:13-22`
- Test: `backend/tests/test_chat_context_service.py`

**Interfaces:**
- Consumes: `run_service.list_runs(db, strategy_id, limit, offset) -> tuple[list[Run], int]`, `strategy_service.get_strategy(db, strategy_id) -> Strategy | None`, the module-private `_strategy_payload`, `_isoformat`.
- Produces: `normalize_context_selector` accepts `{"type": "strategy", "strategy_id": "<uuid>"}` and returns it with the id stringified; `build_prompt_context` returns a dict with `context_type == "strategy"` and keys `strategy`, `recent_runs`, `limitations`. Schema class `StrategyChatContext`. Module constant `MAX_CONTEXT_STRATEGY_RUNS = 5`.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_chat_context_service.py`:

```python
def test_normalize_context_selector_accepts_strategy_context() -> None:
    strategy_id = uuid.uuid4()

    assert chat_context_service.normalize_context_selector(
        {"type": "strategy", "strategy_id": str(strategy_id)}
    ) == {"type": "strategy", "strategy_id": str(strategy_id)}

    with pytest.raises(chat_context_service.ChatContextValidationError):
        chat_context_service.normalize_context_selector({"type": "strategy", "strategy_id": "bad"})


@pytest.mark.asyncio
async def test_build_prompt_context_for_strategy_includes_code_and_recent_runs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    strategy_id = uuid.uuid4()
    strategy = _strategy(strategy_id)
    runs = [_run(uuid.uuid4(), strategy_id) for _ in range(5)]

    async def get_strategy(_db: object, current_id: uuid.UUID) -> SimpleNamespace | None:
        return strategy if current_id == strategy_id else None

    async def list_runs(
        _db: object,
        current_strategy_id: uuid.UUID | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> tuple[list[SimpleNamespace], int]:
        assert current_strategy_id == strategy_id
        assert limit == chat_context_service.MAX_CONTEXT_STRATEGY_RUNS
        return runs, 12

    monkeypatch.setattr(chat_context_service.strategy_service, "get_strategy", get_strategy)
    monkeypatch.setattr(chat_context_service.run_service, "list_runs", list_runs)

    context = await chat_context_service.build_prompt_context(
        object(), {"type": "strategy", "strategy_id": str(strategy_id)}
    )

    assert context["context_type"] == "strategy"
    assert context["strategy"]["code"] == strategy.code
    assert context["recent_runs"]["total"] == 12
    assert context["recent_runs"]["included"] == 5
    first = context["recent_runs"]["items"][0]
    assert first["status"] == "completed"
    assert first["metrics"] == {"total_return": -0.12, "total_trades": 1}


@pytest.mark.asyncio
async def test_build_prompt_context_for_missing_strategy_raises_not_found(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def get_strategy(_db: object, _id: uuid.UUID) -> None:
        return None

    monkeypatch.setattr(chat_context_service.strategy_service, "get_strategy", get_strategy)

    with pytest.raises(chat_context_service.ChatContextNotFoundError):
        await chat_context_service.build_prompt_context(
            object(), {"type": "strategy", "strategy_id": str(uuid.uuid4())}
        )
```

- [ ] **Step 2: Run the tests to verify they fail**

```bash
docker compose exec backend pytest tests/test_chat_context_service.py -k strategy -v
```

Expected: FAIL — `ChatContextValidationError: context.type must be either run or compare`, and `AttributeError: module ... has no attribute 'MAX_CONTEXT_STRATEGY_RUNS'`.

- [ ] **Step 3: Implement the strategy context**

In `backend/app/services/chat_context_service.py`, add the constant beside `MAX_CONTEXT_TRADES`:

```python
MAX_CONTEXT_STRATEGY_RUNS = 5

HEADLINE_METRIC_KEYS = (
    "total_return",
    "sharpe_ratio",
    "max_drawdown",
    "total_trades",
    "win_rate",
)
```

In `normalize_context_selector`, before the final `raise`:

```python
    if context_type == "strategy":
        strategy_id = _parse_uuid(context.get("strategy_id"), "context.strategy_id")
        return {"type": "strategy", "strategy_id": str(strategy_id)}
```

Change that final raise's message:

```python
    raise ChatContextValidationError("context.type must be one of run, compare, strategy, dataset")
```

In `build_prompt_context`, before the fallthrough:

```python
    if normalized.get("type") == "strategy":
        return await _build_strategy_context(db, uuid.UUID(normalized["strategy_id"]))
```

Add the builder beside `_build_compare_context`:

```python
async def _build_strategy_context(db: AsyncSession, strategy_id: uuid.UUID) -> dict[str, Any]:
    strategy = await strategy_service.get_strategy(db, strategy_id)
    if strategy is None:
        raise ChatContextNotFoundError("Strategy not found")

    runs, total = await run_service.list_runs(db, strategy_id, limit=MAX_CONTEXT_STRATEGY_RUNS)

    limitations: list[str] = []
    if total > len(runs):
        limitations.append(f"Only the {len(runs)} most recent of {total} runs are included.")
    if not runs:
        limitations.append("This strategy has never been run.")

    return {
        "context_type": "strategy",
        "strategy": _strategy_payload(strategy),
        "recent_runs": {
            "total": total,
            "included": len(runs),
            "items": [
                {
                    "id": str(run.id),
                    "status": run.status,
                    "params": run.params or {},
                    "metrics": _headline_metrics(run.metrics or {}),
                    "error": run.error,
                    "created_at": _isoformat(run.created_at),
                    "completed_at": _isoformat(run.completed_at),
                }
                for run in runs
            ],
        },
        "limitations": limitations,
    }


def _headline_metrics(metrics: dict[str, Any]) -> dict[str, Any]:
    """The five metrics people ask about first. The rest are dropped to keep the prompt small."""
    return {key: metrics[key] for key in HEADLINE_METRIC_KEYS if key in metrics}
```

- [ ] **Step 4: Add the request schema**

In `backend/app/schemas/chat.py`, after `CompareChatContext`, and replacing the existing `ChatContextSelector` assignment (do not leave two):

```python
class StrategyChatContext(BaseModel):
    type: Literal["strategy"]
    strategy_id: uuid.UUID


ChatContextSelector = RunChatContext | CompareChatContext | StrategyChatContext
```

- [ ] **Step 5: Run the tests to verify they pass**

```bash
docker compose exec backend pytest tests/test_chat_context_service.py -v
```

Expected: PASS, including the pre-existing run and compare tests.

- [ ] **Step 6: Commit**

```bash
git add backend/app/services/chat_context_service.py backend/app/schemas/chat.py backend/tests/test_chat_context_service.py
git commit -m "chat context for a strategy and its recent runs"
```

---

### Task 2: Dataset chat context (backend)

**Files:**
- Modify: `backend/app/services/chat_context_service.py`
- Modify: `backend/app/schemas/chat.py`
- Test: `backend/tests/test_chat_context_service.py`

**Interfaces:**
- Consumes: `dataset_service.get_dataset(db, dataset_id) -> Dataset | None`, `market_data_service.dataset_payload(dataset) -> dict`, `bars_service.build_bars_payload(dataset, start, end, specs) -> dict` (synchronous, raises `bars_service.DatasetFileMissingError`).
- Produces: `normalize_context_selector` accepts `{"type": "dataset", "dataset_id": "<uuid>"}`; `build_prompt_context` returns `context_type == "dataset"` with keys `dataset`, `price_summary` (dict or `None`), `limitations`. Schema class `DatasetChatContext`.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_chat_context_service.py`:

```python
def _dataset(dataset_id: uuid.UUID) -> SimpleNamespace:
    return SimpleNamespace(
        id=dataset_id,
        name="AAPL Daily",
        symbols=["AAPL"],
        timeframe="1d",
        start_date=NOW.date(),
        end_date=NOW.date(),
        row_count=1305,
        source="yfinance",
        file_path="market_data/AAPL_1d.parquet",
    )


@pytest.mark.asyncio
async def test_build_prompt_context_for_dataset_includes_price_summary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dataset_id = uuid.uuid4()
    dataset = _dataset(dataset_id)

    async def get_dataset(_db: object, current_id: uuid.UUID) -> SimpleNamespace | None:
        return dataset if current_id == dataset_id else None

    def build_bars_payload(
        _dataset: object, _start: object, _end: object, specs: list[object]
    ) -> dict[str, Any]:
        assert specs == []
        return {
            "bars": [
                {"time": "2026-01-02", "close": 100.0},
                {"time": "2026-01-03", "close": 150.0},
                {"time": "2026-01-04", "close": 80.0},
                {"time": "2026-01-05", "close": 120.0},
            ]
        }

    monkeypatch.setattr(chat_context_service.dataset_service, "get_dataset", get_dataset)
    monkeypatch.setattr(
        chat_context_service.bars_service, "build_bars_payload", build_bars_payload
    )

    context = await chat_context_service.build_prompt_context(
        object(), {"type": "dataset", "dataset_id": str(dataset_id)}
    )

    assert context["context_type"] == "dataset"
    assert context["dataset"]["name"] == "AAPL Daily"
    summary = context["price_summary"]
    assert summary["first_close"] == 100.0
    assert summary["last_close"] == 120.0
    assert summary["highest_close"] == 150.0
    assert summary["lowest_close"] == 80.0
    assert summary["total_return"] == 0.2
    assert context["limitations"] == []


@pytest.mark.asyncio
async def test_build_prompt_context_for_dataset_notes_a_missing_file(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dataset = _dataset(uuid.uuid4())

    async def get_dataset(_db: object, _id: uuid.UUID) -> SimpleNamespace:
        return dataset

    def build_bars_payload(*_args: object) -> dict[str, Any]:
        raise chat_context_service.bars_service.DatasetFileMissingError(dataset.file_path)

    monkeypatch.setattr(chat_context_service.dataset_service, "get_dataset", get_dataset)
    monkeypatch.setattr(
        chat_context_service.bars_service, "build_bars_payload", build_bars_payload
    )

    context = await chat_context_service.build_prompt_context(
        object(), {"type": "dataset", "dataset_id": str(dataset.id)}
    )

    assert context["dataset"]["name"] == "AAPL Daily"
    assert context["price_summary"] is None
    assert context["limitations"] == [
        "The data file for this dataset is missing, so no price summary is available."
    ]


@pytest.mark.asyncio
async def test_build_prompt_context_for_missing_dataset_raises_not_found(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def get_dataset(_db: object, _id: uuid.UUID) -> None:
        return None

    monkeypatch.setattr(chat_context_service.dataset_service, "get_dataset", get_dataset)

    with pytest.raises(chat_context_service.ChatContextNotFoundError):
        await chat_context_service.build_prompt_context(
            object(), {"type": "dataset", "dataset_id": str(uuid.uuid4())}
        )
```

- [ ] **Step 2: Run the tests to verify they fail**

```bash
docker compose exec backend pytest tests/test_chat_context_service.py -k dataset -v
```

Expected: FAIL — `ChatContextValidationError: context.type must be one of run, compare, strategy, dataset` (the type is rejected because no branch handles it yet).

- [ ] **Step 3: Implement the dataset context**

Merge the new services into the existing `from app.services import ...` line at the top of `chat_context_service.py` (do not add a second import line):

```python
from app.services import bars_service, dataset_service, market_data_service
```

and add:

```python
from starlette.concurrency import run_in_threadpool
```

In `normalize_context_selector`, before the final `raise`:

```python
    if context_type == "dataset":
        dataset_id = _parse_uuid(context.get("dataset_id"), "context.dataset_id")
        return {"type": "dataset", "dataset_id": str(dataset_id)}
```

In `build_prompt_context`, before the fallthrough:

```python
    if normalized.get("type") == "dataset":
        return await _build_dataset_context(db, uuid.UUID(normalized["dataset_id"]))
```

Add the builder:

```python
async def _build_dataset_context(db: AsyncSession, dataset_id: uuid.UUID) -> dict[str, Any]:
    dataset = await dataset_service.get_dataset(db, dataset_id)
    if dataset is None:
        raise ChatContextNotFoundError("Dataset not found")

    limitations: list[str] = []
    try:
        # Reading Parquet blocks; keep it off the event loop the way the bars endpoint does.
        payload = await run_in_threadpool(bars_service.build_bars_payload, dataset, None, None, [])
    except bars_service.DatasetFileMissingError:
        price_summary = None
        limitations.append(
            "The data file for this dataset is missing, so no price summary is available."
        )
    else:
        price_summary = _price_summary([bar["close"] for bar in payload["bars"]])
        if price_summary is None:
            limitations.append("This dataset has no bars, so no price summary is available.")

    return {
        "context_type": "dataset",
        "dataset": market_data_service.dataset_payload(dataset),
        "price_summary": price_summary,
        "limitations": limitations,
    }


def _price_summary(closes: list[float]) -> dict[str, Any] | None:
    if not closes:
        return None
    first, last = closes[0], closes[-1]
    return {
        "first_close": first,
        "last_close": last,
        "highest_close": max(closes),
        "lowest_close": min(closes),
        "total_return": round(last / first - 1, 6) if first else None,
    }
```

- [ ] **Step 4: Add the request schema**

In `backend/app/schemas/chat.py`:

```python
class DatasetChatContext(BaseModel):
    type: Literal["dataset"]
    dataset_id: uuid.UUID


ChatContextSelector = (
    RunChatContext | CompareChatContext | StrategyChatContext | DatasetChatContext
)
```

- [ ] **Step 5: Run the tests to verify they pass**

```bash
docker compose exec backend pytest tests/test_chat_context_service.py -v
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/app/services/chat_context_service.py backend/app/schemas/chat.py backend/tests/test_chat_context_service.py
git commit -m "chat context for a dataset and its price summary"
```

---

### Task 3: Each message's context is authoritative (backend)

**Files:**
- Modify: `backend/app/services/chat_service.py:50-66`
- Modify: `backend/app/api/v1/chat.py:192-206`
- Test: `backend/tests/test_chat_api.py`

**Interfaces:**
- Consumes: `ChatRequest.context: dict`, `chat_service.get_or_create_session`.
- Produces: `get_or_create_session` stores `data.context` on an existing session unconditionally, including `{}`. `send_message` no longer falls back to the session's stored context.

**Why:** today a message with no context reuses whatever the conversation last had. With a sidebar that follows you around, that means the assistant answers about a run you left five pages ago. This frontend is the only caller of the endpoint, so nothing else depends on the old behavior.

- [ ] **Step 1: Write the failing test**

Read `backend/tests/test_chat_api.py` first and reuse its existing storage-patching and scripted-LLM helpers; match their call style rather than inventing new ones. Append:

```python
@pytest.mark.asyncio
async def test_empty_context_clears_the_stored_session_context(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id = uuid.uuid4()
    session = SimpleNamespace(
        id=uuid.uuid4(),
        context={"type": "run", "run_id": str(run_id)},
        created_at=NOW,
        updated_at=NOW,
    )

    async def get_or_create_session(_db: object, data: ChatRequest) -> SimpleNamespace:
        session.context = data.context
        return session

    monkeypatch.setattr(chat_service, "get_or_create_session", get_or_create_session)

    response = await _send_message(
        client, monkeypatch, session_id=str(session.id), message="hi", context={}
    )

    assert response.status_code == 200
    assert session.context == {}
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
docker compose exec backend pytest tests/test_chat_api.py -k clears_the_stored -v
```

Expected: FAIL — `assert {'type': 'run', ...} == {}`.

- [ ] **Step 3: Store the request's context unconditionally**

In `backend/app/services/chat_service.py`, in `get_or_create_session`, replace:

```python
        if data.context:
            session.context = data.context
            session.updated_at = datetime.now(UTC)
            await db.commit()
            await db.refresh(session)
        return session
```

with:

```python
        # The request's context wins, empty included. The sidebar sends the current page's
        # context with every message, so a message sent from a page with none must clear
        # what the conversation was carrying rather than silently reuse it.
        if session.context != data.context:
            session.context = data.context
            session.updated_at = datetime.now(UTC)
            await db.commit()
            await db.refresh(session)
        return session
```

- [ ] **Step 4: Drop the fallback in the endpoint**

In `backend/app/api/v1/chat.py`, in `send_message`, replace these three lines:

```python
    effective_context = session.context or {}
    if not request_context:
        prompt_context = await _preload_prompt_context(db, effective_context)
```

with:

```python
    effective_context = request_context
```

- [ ] **Step 5: Run the tests to verify they pass**

```bash
docker compose exec backend pytest tests/test_chat_api.py tests/test_chat_tools_api.py -v
```

Expected: PASS. If a pre-existing test asserted the reuse behavior, update it to assert the new behavior and say so in the commit message.

- [ ] **Step 6: Commit**

```bash
git add backend/app/services/chat_service.py backend/app/api/v1/chat.py backend/tests/test_chat_api.py
git commit -m "each chat message's context replaces the conversation's, empty included"
```

---

### Task 4: A deleted context object streams instead of 404ing (backend)

**Files:**
- Modify: `backend/app/schemas/chat.py:8`
- Modify: `backend/app/api/v1/chat.py:192-206, 371-385`
- Test: `backend/tests/test_chat_api.py`

**Interfaces:**
- Consumes: `chat_context_service.ChatContextNotFoundError`, `_sse`, `ChatStreamEvent`.
- Produces: `ChatStreamEventType` gains `"context_unavailable"`. `_preload_prompt_context` changes signature to `-> tuple[dict[str, Any], str]`, returning `(context, unavailable_reason)`. The stream emits `{"type": "context_unavailable", "error": "<why>"}` as its first event when the context object is gone, then replies with no context.

**Why the restructure:** `_preload_prompt_context` is called at `chat.py:193`, *before* `StreamingResponse` is constructed, so its 404 cannot become a stream event by swapping an exception handler. The failure has to be carried into the generator as a value.

- [ ] **Step 1: Write the failing test**

Append to `backend/tests/test_chat_api.py`, using the module's existing SSE-parsing and scripted-LLM helpers (match whatever names it already has):

```python
@pytest.mark.asyncio
async def test_deleted_context_object_streams_context_unavailable_and_still_replies(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def build_prompt_context(_db: object, _selector: dict) -> dict:
        raise chat_context_service.ChatContextNotFoundError("Run not found")

    monkeypatch.setattr(chat_context_service, "build_prompt_context", build_prompt_context)

    response = await _send_message(
        client,
        monkeypatch,
        message="what happened here?",
        context={"type": "run", "run_id": str(uuid.uuid4())},
    )

    assert response.status_code == 200
    events = _parse_sse(response.text)
    assert events[0]["type"] == "context_unavailable"
    assert events[0]["error"] == "Run not found"
    assert any(event["type"] == "done" for event in events)
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
docker compose exec backend pytest tests/test_chat_api.py -k context_unavailable -v
```

Expected: FAIL — `assert 404 == 200`.

- [ ] **Step 3: Widen the stream event type**

In `backend/app/schemas/chat.py`:

```python
ChatStreamEventType = Literal[
    "session", "chunk", "tool_call", "tool_result", "done", "error", "context_unavailable"
]
```

- [ ] **Step 4: Move the failure into the stream**

In `backend/app/api/v1/chat.py`, replace `_preload_prompt_context` entirely:

```python
async def _preload_prompt_context(
    db: DbSession, context: dict[str, Any]
) -> tuple[dict[str, Any], str]:
    """Build the prompt context. Returns (context, unavailable_reason).

    A malformed selector is still a 400 — that is a bug in the caller. An object that no
    longer exists is not: the sidebar may be showing a run someone just deleted, so the
    message goes through without context and the stream says why.
    """
    try:
        return await chat_context_service.build_prompt_context(db, context), ""
    except chat_context_service.ChatContextValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except chat_context_service.ChatContextNotFoundError as exc:
        return {}, str(exc)
```

In `send_message`, update the call site:

```python
    request_context = _normalize_context(data.context)
    prompt_context, context_unavailable = await _preload_prompt_context(db, request_context)
    if context_unavailable:
        request_context = {}
    session_data = data.model_copy(update={"context": request_context})
```

Inside the streaming generator, immediately above its first `yield`:

```python
        if context_unavailable:
            yield _sse(ChatStreamEvent(type="context_unavailable", error=context_unavailable))
```

- [ ] **Step 5: Run the whole suite to verify it passes**

```bash
docker compose exec backend pytest tests engine/tests llm/tests
```

Expected: PASS, all of them. Any test that asserted a 404 from this endpoint for a missing run must be updated to assert the stream event instead.

- [ ] **Step 6: Commit**

```bash
git add backend/app/schemas/chat.py backend/app/api/v1/chat.py backend/tests/test_chat_api.py
git commit -m "report a deleted chat context as a stream event, not a 404"
```

---

### Task 5: Configurable OpenAI base URL (backend)

**Files:**
- Modify: `backend/app/core/config.py:7-8`
- Modify: `llm/client.py:56-60`
- Modify: `backend/app/api/v1/chat.py:112-118`
- Test: `llm/tests/test_client.py`

**Interfaces:**
- Produces: `settings.openai_base_url: str` (default `""`), and `LLMClient(api_key, model="gpt-4o", base_url="")` passing `base_url` to `AsyncOpenAI` only when non-empty.

**Why:** Task 12's browser checklist cannot exercise streaming-across-navigation or action cards without an assistant that replies, and `.env` holds a placeholder key. This setting lets the checklist point the running app at a local OpenAI-compatible stub. It is useful beyond this task — any OpenAI-compatible endpoint works.

- [ ] **Step 1: Write the failing test**

Create `llm/tests/test_client.py` (append if it already exists):

```python
from llm.client import LLMClient


def test_base_url_is_passed_through_when_set() -> None:
    client = LLMClient(api_key="k", model="gpt-4o", base_url="http://stub:9099/v1")
    assert str(client.client.base_url).startswith("http://stub:9099/v1")


def test_default_base_url_is_openai() -> None:
    client = LLMClient(api_key="k", model="gpt-4o")
    assert "openai.com" in str(client.client.base_url)
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
docker compose exec backend pytest llm/tests/test_client.py -v
```

Expected: FAIL — `TypeError: __init__() got an unexpected keyword argument 'base_url'`.

- [ ] **Step 3: Implement**

In `llm/client.py`:

```python
class LLMClient:
    def __init__(self, api_key: str, model: str = "gpt-4o", base_url: str = ""):
        # An empty base_url means the OpenAI default. Keeping the kwarg out entirely in
        # that case leaves the old behavior byte-for-byte unchanged.
        self.client = AsyncOpenAI(api_key=api_key, **({"base_url": base_url} if base_url else {}))
        self.model = model
```

In `backend/app/core/config.py`, beside the other OpenAI settings:

```python
    openai_base_url: str = ""
```

In `backend/app/api/v1/chat.py`, in `_get_llm_client`:

```python
    return LLMClient(
        api_key=settings.openai_api_key,
        model=settings.openai_model,
        base_url=settings.openai_base_url,
    )
```

- [ ] **Step 4: Run the tests to verify they pass**

```bash
docker compose exec backend pytest llm/tests -v
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add llm/client.py llm/tests/test_client.py backend/app/core/config.py backend/app/api/v1/chat.py
git commit -m "allow pointing the LLM client at any OpenAI-compatible endpoint"
```

---

### Task 6: Extract the chat page's pure helpers (frontend, refactor-only)

**Files:**
- Create: `frontend/src/components/chat/chat-actions.ts`
- Modify: `frontend/src/app/chat/page.tsx:29-372`
- Modify: `frontend/src/lib/types.ts:122-124, 252-259`

**Interfaces:**
- Produces, exported from `chat-actions.ts`, all moved verbatim from `page.tsx` with the same names and bodies:
  `GENERATED_STRATEGY_DRAFT_KEY`, `ACTION_BLOCK_RE`, `RUN_POLL_INTERVAL_MS`, `TERMINAL_RUN_STATUSES`,
  `ActionProgress`, `ExecutedAction`,
  `formatDateTime`, `sessionLabel`, `getChatContext`, `contextLabel`, `tempMessage`,
  `getGeneratedStrategyMetadata`, `stripActionBlocks`, `isRecord`, `isChatActionStatus`,
  `getAssistantActions`, `isChatToolStatus`, `getToolActivity`, `isDeleteStrategyPayload`,
  `isApplyCodePayload`, `isRunBacktestPayload`, `isCompareRunsPayload`,
  `isCreateStrategyAndRunPayload`, `actionSummary`, `actionStatusClass`, `actionResultText`,
  `metricSummary`, `formatMetric`, `actionRunHref`, `toolLabel`, `toolArgumentsText`, `wait`.
- `parseChatQuery` is **deleted, not moved** — query-string context goes away in Task 11.
- `frontend/src/lib/types.ts` gains two `ChatContext` variants and one `ChatStreamEvent` variant.

**This task changes no behavior.** The page must look and work exactly as it does now.

- [ ] **Step 1: Widen the frontend types**

In `frontend/src/lib/types.ts`, replace `ChatContext`:

```typescript
export type ChatContext =
  | { type: "run"; run_id: string }
  | { type: "compare"; run_ids: string[] }
  | { type: "strategy"; strategy_id: string }
  | { type: "dataset"; dataset_id: string };
```

and add a variant to the `ChatStreamEvent` union:

```typescript
  | { type: "context_unavailable"; session?: null; message?: null; tool?: null; content: ""; error: string }
```

- [ ] **Step 2: Move the helpers**

Create `frontend/src/components/chat/chat-actions.ts`. Cut every name listed under **Interfaces** out of `frontend/src/app/chat/page.tsx` and paste it in unchanged, adding `export` to each and importing what they need from `@/lib/types`. Do **not** edit their bodies, with two exceptions.

`contextLabel` gains the two new cases:

```typescript
export function contextLabel(context: ChatContext | null): string {
  if (!context) return "";
  if (context.type === "run") return `Run ${context.run_id.slice(0, 8)}...`;
  if (context.type === "strategy") return `Strategy ${context.strategy_id.slice(0, 8)}...`;
  if (context.type === "dataset") return `Dataset ${context.dataset_id.slice(0, 8)}...`;
  return `Compare ${context.run_ids.length} runs`;
}
```

`getChatContext` gains the two new cases, before its final `return null`:

```typescript
  if (record.type === "strategy" && typeof record.strategy_id === "string") {
    return { type: "strategy", strategy_id: record.strategy_id };
  }
  if (record.type === "dataset" && typeof record.dataset_id === "string") {
    return { type: "dataset", dataset_id: record.dataset_id };
  }
```

Then import from the new module at the top of `page.tsx`, listing every name the page still uses:

```typescript
import { ACTION_BLOCK_RE, actionSummary /* ...etc */ } from "@/components/chat/chat-actions";
```

- [ ] **Step 3: Verify**

```bash
cd frontend && pnpm exec tsc --noEmit && pnpm exec eslint src/components/chat/chat-actions.ts src/app/chat/page.tsx src/lib/types.ts && pnpm build
```

Expected: all clean. `ACTION_BLOCK_RE` is a module-level regex with the `g` flag; it was already shared that way, so leave it alone.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/chat/chat-actions.ts frontend/src/app/chat/page.tsx frontend/src/lib/types.ts
git commit -m "move the chat page's pure helpers into components/chat"
```

---

### Task 7: The chat provider (frontend)

**Files:**
- Create: `frontend/src/components/chat/chat-provider.tsx`
- Modify: `frontend/src/app/layout.tsx:15-22`

**Interfaces:**
- Produces: `ChatProvider`, `useChat()`, `useChatContext(context)`.

```typescript
export function useChat(): {
  open: boolean;
  openSidebar: () => void;
  close: () => void;
  toggle: () => void;
  sessionId: string | null;
  setSessionId: (id: string | null) => void;
  pageContext: ChatContext | null;   // already null when dismissed
  dismissContext: () => void;
  pending: { prompt: string; context: ChatContext | null } | null;
  ask: (prompt: string, context: ChatContext | null) => void;
  clearPending: () => void;
  registerContext: (context: ChatContext | null) => void;
};

export function useChatContext(context: ChatContext | null): void;
```

- [ ] **Step 1: Write the provider**

```typescript
"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ChatContext } from "@/lib/types";

const OPEN_KEY = "rewind.chat.open";
const SESSION_KEY = "rewind.chat.sessionId";

interface PendingAsk {
  prompt: string;
  context: ChatContext | null;
}

interface ChatState {
  open: boolean;
  openSidebar: () => void;
  close: () => void;
  toggle: () => void;
  sessionId: string | null;
  setSessionId: (id: string | null) => void;
  pageContext: ChatContext | null;
  dismissContext: () => void;
  pending: PendingAsk | null;
  ask: (prompt: string, context: ChatContext | null) => void;
  clearPending: () => void;
  registerContext: (context: ChatContext | null) => void;
}

const Ctx = createContext<ChatState | null>(null);

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Private browsing and blocked storage are not worth failing a render over.
  }
}

export function ChatProvider({ children }: { children: React.ReactNode }) {
  // Closed on the server and on the first client render so the markup matches; the stored
  // preference is applied in an effect.
  const [open, setOpen] = useState(false);
  // Read synchronously, unlike `open`: this one never reaches the markup, so there is no
  // hydration mismatch to avoid, and the sidebar's restore effect needs it on first render.
  const [sessionId, setSessionIdState] = useState<string | null>(() =>
    typeof window === "undefined" ? null : readStored(SESSION_KEY)
  );
  const [rawContext, setRawContext] = useState<ChatContext | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAsk | null>(null);

  useEffect(() => {
    if (readStored(OPEN_KEY) === "1") setOpen(true);
  }, []);

  const setSessionId = useCallback((id: string | null) => {
    setSessionIdState(id);
    writeStored(SESSION_KEY, id);
  }, []);

  const setOpenPersisted = useCallback((next: boolean) => {
    setOpen(next);
    writeStored(OPEN_KEY, next ? "1" : "0");
  }, []);

  const contextKey = rawContext ? JSON.stringify(rawContext) : null;
  // Dismissing the tag applies to the context that was showing. A different run gives a
  // different key, so the tag comes back on its own.
  const pageContext = contextKey !== null && contextKey === dismissedKey ? null : rawContext;

  const value = useMemo<ChatState>(
    () => ({
      open,
      openSidebar: () => setOpenPersisted(true),
      close: () => setOpenPersisted(false),
      toggle: () => setOpenPersisted(!open),
      sessionId,
      setSessionId,
      pageContext,
      dismissContext: () => setDismissedKey(contextKey),
      pending,
      ask: (prompt, context) => {
        setPending({ prompt, context });
        setOpenPersisted(true);
      },
      clearPending: () => setPending(null),
      registerContext: setRawContext,
    }),
    [open, setOpenPersisted, sessionId, setSessionId, pageContext, contextKey, pending]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useChat(): ChatState {
  const value = useContext(Ctx);
  if (!value) throw new Error("useChat must be used inside ChatProvider");
  return value;
}

export function useChatContext(context: ChatContext | null): void {
  const { registerContext } = useChat();
  // Compare by value: page components rebuild the context object on every render.
  const key = context ? JSON.stringify(context) : null;
  const latest = useRef(context);
  latest.current = context;

  useEffect(() => {
    registerContext(latest.current);
    return () => registerContext(null);
  }, [key, registerContext]);
}
```

- [ ] **Step 2: Wrap the layout**

In `frontend/src/app/layout.tsx`, add `import { ChatProvider } from "@/components/chat/chat-provider";` and wrap the body's children:

```typescript
      <body className="min-h-full flex flex-col bg-zinc-950 text-zinc-100">
        <ChatProvider>
          <Nav />
          {children}
        </ChatProvider>
      </body>
```

The sidebar itself arrives in Task 10; this step only makes the state available.

- [ ] **Step 3: Verify**

```bash
cd frontend && pnpm exec tsc --noEmit && pnpm exec eslint src/components/chat/chat-provider.tsx src/app/layout.tsx && pnpm build
```

Expected: clean, and the app is visually unchanged.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/chat/chat-provider.tsx frontend/src/app/layout.tsx
git commit -m "chat provider holding sidebar state and the current page's context"
```

---

### Task 8: The chat session hook (frontend, refactor-only)

**Files:**
- Create: `frontend/src/components/chat/use-chat-session.ts`
- Modify: `frontend/src/app/chat/page.tsx:442-880`
- Modify: `frontend/src/lib/types.ts:246-250`

**Interfaces:**
- Consumes: everything exported by `chat-actions.ts` (Task 6), `apiFetch` and `apiEventStream` from `@/lib/api`.
- Produces:

```typescript
export function useChatSession(): {
  sessions: ChatSessionSummary[];
  selectedSessionId: string | null;
  messages: ChatMessage[];
  contextError: string;
  streamingText: string;
  streamingTools: ChatToolActivity[];
  loadingSessions: boolean;
  loadingMessages: boolean;
  sending: boolean;
  actionBusyKey: string | null;
  actionProgress: Record<string, ActionProgress>;
  error: string;
  setError: (message: string) => void;
  loadSessions: () => Promise<void>;
  loadSession: (sessionId: string) => Promise<boolean>;  // false when the conversation is gone
  deleteSession: (sessionId: string) => Promise<void>;
  newSession: () => void;
  send: (text: string, context: ChatContext | null) => Promise<void>;
  confirmAction: (message: ChatMessage, action: ChatAction) => Promise<void>;
  cancelAction: (message: ChatMessage, action: ChatAction) => Promise<void>;
  useGeneratedStrategy: (message: ChatMessage, generated: GeneratedStrategyMetadata) => void;
};
```

**This task changes no behavior** apart from two differences the spec requires:

1. `send(text, context)` takes the context as an argument instead of reading an `activeContext` state variable, and **always** sets `body.context` — `context ?? {}` — so an empty context clears the conversation's stored one (Task 3's frontend half).
2. The stream loop handles `context_unavailable` by setting `contextError` and continuing.

- [ ] **Step 1: Move the state and the functions**

Create `frontend/src/components/chat/use-chat-session.ts`. Move out of `ChatPageClient`, unchanged: every `useState` listed above, plus `loadSessions`, `loadSession`, `deleteSession`, `sendMessage` (renamed `send`, signature per above), `useGeneratedStrategy`, `replaceMessage`, `recordActionAudit`, `setActionProgressForKey`, `pollRunToTerminal`, `executeAction`, `confirmAction`, `cancelAction`. Keep `useRouter` — those functions navigate. Delete the `useSearchParams` effect and the `activeContext` state entirely; the sidebar owns context now.

`loadSession` keeps its existing try/catch and gains a return value, so the sidebar can tell a
missing conversation from a working one (today it swallows the failure into `error` and returns
nothing, which would make a `.catch()` on it dead code):

```typescript
  async function loadSession(sessionId: string): Promise<boolean> {
    setLoadingMessages(true);
    setError("");
    try {
      // ...existing body, unchanged...
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load session");
      return false;
    } finally {
      setLoadingMessages(false);
    }
  }
```

`newSession` is the body of the current "New" button's `onClick`, minus its `router.replace("/chat")` line:

```typescript
  function newSession(): void {
    setSelectedSessionId(null);
    setMessages([]);
    setContextError("");
    setStreamingText("");
    setActionProgress({});
    setError("");
  }
```

In `send`, replace the context block:

```typescript
    const body: ChatRequest = {
      session_id: selectedSessionId,
      message: text,
      // Always sent, empty included: the backend treats each message's context as
      // authoritative, so omitting it would leave a stale one attached.
      context: context ?? {},
    };
```

and add the new branch beside the `error` one in the stream loop:

```typescript
        } else if (streamEvent.type === "context_unavailable") {
          setContextError(streamEvent.error || "That context couldn't be loaded.");
```

`loadSession` currently does `setActiveContext(getChatContext(session.context))` — delete that
line and keep `setContextError("")`. That leaves `getChatContext` and `contextLabel` unused in
`page.tsx`; drop them from its import list or eslint will fail. Both stay exported — the sidebar
uses `contextLabel` in Task 10.

- [ ] **Step 2: Make `ChatRequest.context` required**

In `frontend/src/lib/types.ts`, so the compiler enforces step 1:

```typescript
export interface ChatRequest {
  session_id?: string | null;
  message: string;
  context: ChatContext | Record<string, never>;
}
```

- [ ] **Step 3: Make the page use the hook**

`ChatPageClient` keeps its JSX and its `input` state and gets everything else from `useChatSession()`. Its form submit becomes `void send(input.trim(), null)` behind the existing empty/sending guard, its "New" button calls `newSession()`, and its context line renders `contextError` only.

- [ ] **Step 4: Verify**

```bash
cd frontend && pnpm exec tsc --noEmit && pnpm exec eslint src/components/chat/use-chat-session.ts src/app/chat/page.tsx src/lib/types.ts && pnpm build
```

Expected: clean.

- [ ] **Step 5: Check the page still works**

```bash
docker compose restart frontend
```

Open `http://localhost:3001/chat`. Expected: the conversation list loads, an old conversation opens with its messages, "New" clears the pane. Sending needs a replying assistant, which arrives in Task 12.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/chat/use-chat-session.ts frontend/src/app/chat/page.tsx frontend/src/lib/types.ts
git commit -m "move chat loading, streaming and action execution into a hook"
```

---

### Task 9: The presentational pieces (frontend, refactor-only)

**Files:**
- Create: `frontend/src/components/chat/message-list.tsx`
- Create: `frontend/src/components/chat/action-card.tsx`
- Create: `frontend/src/components/chat/composer.tsx`
- Create: `frontend/src/components/chat/conversation-switcher.tsx`
- Modify: `frontend/src/app/chat/page.tsx`

**Interfaces:**
- `action-card.tsx` exports `ActionCard` — moved verbatim from `page.tsx:1169` to end of file, same props.
- `message-list.tsx` exports `MessageList`, and keeps `MessageBubble`, `StreamingAssistantMessage`, `ToolActivityList` and `MessageListSkeleton` module-private — all moved verbatim from `page.tsx:1025-1168` and `page.tsx:426-441`:

```typescript
interface MessageListProps {
  messages: ChatMessage[];
  loading: boolean;
  streamingText: string;
  streamingTools: ChatToolActivity[];
  actionBusyKey: string | null;
  actionProgress: Record<string, ActionProgress>;
  onConfirmAction: (message: ChatMessage, action: ChatAction) => void;
  onCancelAction: (message: ChatMessage, action: ChatAction) => void;
  onUseGeneratedStrategy: (message: ChatMessage, generated: GeneratedStrategyMetadata) => void;
}
```

- `composer.tsx` exports `Composer`:

```typescript
interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  disabled: boolean;
}
```

- `conversation-switcher.tsx` exports `ConversationSwitcher` — a `<details>`-based dropdown replacing the old left column. Its `<summary>` **is** the sidebar header's title: `sessionLabel` of the selected conversation, or "New chat" when there is no selection. Its rows reuse `sessionLabel`, the message count and `formatDateTime` exactly as the old `<aside>` did, and each row keeps its Delete button:

```typescript
interface ConversationSwitcherProps {
  sessions: ChatSessionSummary[];
  selectedSessionId: string | null;
  loading: boolean;
  onSelect: (sessionId: string) => void;
  onDelete: (sessionId: string) => void;
}
```

- [ ] **Step 1: Move the four components out**

Cut the JSX named above into the new files behind the props above. In `page.tsx`, the message region becomes `<MessageList ... />`, the form becomes `<Composer ... />`, and the `<aside>` becomes `<ConversationSwitcher ... />` in the header. Keep the existing Tailwind classes — this is a move, not a restyle. `SessionListSkeleton` goes with the switcher; `MessageListSkeleton` goes with the message list.

- [ ] **Step 2: Verify**

```bash
cd frontend && pnpm exec tsc --noEmit && pnpm exec eslint src/components/chat && pnpm build
```

Expected: clean.

- [ ] **Step 3: Check the page still works**

```bash
docker compose restart frontend
```

Open `http://localhost:3001/chat`. Expected: the same page, with the conversation list now a dropdown. Opening and deleting a conversation still work.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/chat frontend/src/app/chat/page.tsx
git commit -m "split the chat page into message list, composer, action card and switcher"
```

---

### Task 10: The sidebar (frontend)

**Files:**
- Create: `frontend/src/components/chat/chat-sidebar.tsx`
- Modify: `frontend/src/app/layout.tsx`
- Modify: `frontend/src/components/nav.tsx:6-11, 20-38`

**Interfaces:**
- Consumes: `useChat()` (Task 7), `useChatSession()` (Task 8), the four components from Task 9, `contextLabel` from Task 6.
- Produces: `ChatSidebar` (no props). The nav's Chat entry becomes a button calling `toggle()`.

- [ ] **Step 1: Write the sidebar**

```typescript
"use client";

import { useEffect, useState } from "react";
import { useChat } from "./chat-provider";
import { useChatSession } from "./use-chat-session";
import { ConversationSwitcher } from "./conversation-switcher";
import { MessageList } from "./message-list";
import { Composer } from "./composer";
import { contextLabel } from "./chat-actions";

export function ChatSidebar() {
  const {
    open, close, sessionId, setSessionId,
    pageContext, dismissContext, pending, clearPending,
  } = useChat();
  const chat = useChatSession();
  const [input, setInput] = useState("");
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    void chat.loadSessions();
  }, []);

  // Reopen last time's conversation, once. A stored id that no longer exists leaves us on a
  // new conversation and the stale id is dropped.
  useEffect(() => {
    if (restored) return;
    setRestored(true);
    if (!sessionId) return;
    void chat.loadSession(sessionId).then((ok) => {
      if (!ok) setSessionId(null);
    });
  }, [restored, sessionId]);

  // Guarded on `restored`: without it this fires on mount with a null selection and wipes
  // the stored id before the effect above can use it.
  useEffect(() => {
    if (!restored) return;
    setSessionId(chat.selectedSessionId);
  }, [restored, chat.selectedSessionId]);

  // "Ask Rewind" and "Explain loss": a fresh conversation, sent immediately.
  useEffect(() => {
    if (!pending) return;
    const { prompt, context } = pending;
    clearPending();
    chat.newSession();
    void chat.send(prompt, context);
  }, [pending]);

  if (!open) return null;

  const label = contextLabel(pageContext);

  return (
    <aside className="fixed inset-y-0 right-0 z-40 flex w-[420px] max-w-full flex-col border-l border-zinc-800 bg-zinc-900 lg:static lg:z-auto lg:shrink-0">
      <header className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-3">
        <ConversationSwitcher
          sessions={chat.sessions}
          selectedSessionId={chat.selectedSessionId}
          loading={chat.loadingSessions}
          onSelect={(id) => void chat.loadSession(id)}
          onDelete={(id) => void chat.deleteSession(id)}
        />
        <div className="flex items-center gap-2">
          <button
            onClick={chat.newSession}
            className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
          >
            New chat
          </button>
          <button
            onClick={close}
            aria-label="Close chat"
            className="rounded px-2 py-1 text-zinc-400 hover:text-zinc-100"
          >
            &times;
          </button>
        </div>
      </header>

      {label ? (
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-2 text-xs text-blue-300">
          <span>{label}</span>
          <button
            onClick={dismissContext}
            aria-label="Use no context"
            className="text-zinc-500 hover:text-zinc-200"
          >
            &times;
          </button>
        </div>
      ) : null}

      {chat.contextError ? (
        <p className="border-b border-zinc-800 px-4 py-2 text-xs text-amber-300">{chat.contextError}</p>
      ) : null}
      {chat.error ? (
        <p className="border-b border-zinc-800 px-4 py-2 text-xs text-red-300">{chat.error}</p>
      ) : null}

      <MessageList
        messages={chat.messages}
        loading={chat.loadingMessages}
        streamingText={chat.streamingText}
        streamingTools={chat.streamingTools}
        actionBusyKey={chat.actionBusyKey}
        actionProgress={chat.actionProgress}
        onConfirmAction={(message, action) => void chat.confirmAction(message, action)}
        onCancelAction={(message, action) => void chat.cancelAction(message, action)}
        onUseGeneratedStrategy={chat.useGeneratedStrategy}
      />

      <Composer
        value={input}
        onChange={setInput}
        disabled={chat.sending}
        onSubmit={() => {
          const text = input.trim();
          if (!text || chat.sending) return;
          setInput("");
          void chat.send(text, pageContext);
        }}
      />
    </aside>
  );
}
```

- [ ] **Step 2: Put it in the layout**

In `frontend/src/app/layout.tsx`:

```typescript
        <ChatProvider>
          <Nav />
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">{children}</div>
            <ChatSidebar />
          </div>
        </ChatProvider>
```

with `import { ChatSidebar } from "@/components/chat/chat-sidebar";`.

- [ ] **Step 3: Turn the nav's Chat link into a toggle**

In `frontend/src/components/nav.tsx`, remove `{ href: "/chat", label: "Chat" }` from `links`, add `const { open, toggle } = useChat();` to the component, and render a button after the mapped links:

```typescript
          <button
            onClick={toggle}
            aria-pressed={open}
            className={`text-sm transition-colors ${
              open ? "text-white font-medium" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Chat
          </button>
```

- [ ] **Step 4: Verify**

```bash
cd frontend && pnpm exec tsc --noEmit && pnpm exec eslint src/components/chat src/components/nav.tsx src/app/layout.tsx && pnpm build
```

Expected: clean.

- [ ] **Step 5: Check it in the browser**

```bash
docker compose restart frontend
```

Open `http://localhost:3001/runs`. Expected: a Chat button in the nav; clicking it opens a 420px panel on the right and the page narrows; clicking again closes it; reloading keeps the last state. Narrow the window below 1024px and confirm it overlays the page instead of narrowing it.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/chat/chat-sidebar.tsx frontend/src/app/layout.tsx frontend/src/components/nav.tsx
git commit -m "chat sidebar mounted beside every page"
```

---

### Task 11: Wire up the pages and retire `/chat` (frontend)

**Files:**
- Modify: `frontend/src/app/runs/[id]/page.tsx:92-99` plus its two ask buttons
- Modify: `frontend/src/app/compare/compare-page-client.tsx:68-75` plus its ask button
- Modify: `frontend/src/app/strategies/[id]/page.tsx`
- Modify: `frontend/src/app/datasets/[id]/page.tsx`
- Modify: `frontend/src/app/chat/page.tsx` (replaced wholesale)

**Interfaces:**
- Consumes: `useChatContext`, `useChat` from Task 7.
- Produces: nothing new. Four pages register context; the ask buttons call `ask()`.

- [ ] **Step 1: Register context on the four pages**

In each page's client component, once the id is known. All four are already `"use client"`; `compare/page.tsx` is a server-side `Suspense` wrapper and must not be touched.

```typescript
// runs/[id]/page.tsx
useChatContext(useMemo(() => ({ type: "run", run_id: runId }) as const, [runId]));

// compare/compare-page-client.tsx
useChatContext(
  useMemo(
    () => (runIds.length >= 2 ? ({ type: "compare", run_ids: runIds } as const) : null),
    [runIds]
  )
);

// strategies/[id]/page.tsx
useChatContext(useMemo(() => ({ type: "strategy", strategy_id: strategyId }) as const, [strategyId]));

// datasets/[id]/page.tsx
useChatContext(useMemo(() => ({ type: "dataset", dataset_id: datasetId }) as const, [datasetId]));
```

Use each file's existing variable name for the id rather than introducing a new one.

- [ ] **Step 2: Replace the ask links with `ask()` calls**

Delete `chatRunPath` from the run page and `chatComparePath` from the compare client. Turn each `<Link href={chatRunPath(...)}>` into a `<button>` carrying the same Tailwind classes and the same visible label. Read the current call sites first and carry their exact prompt strings across — do not paraphrase them.

```typescript
const { ask } = useChat();

// "Ask Rewind" on a run
onClick={() => ask(<the page's existing Ask Rewind prompt>, { type: "run", run_id: runId })}

// "Explain loss" on a run
onClick={() => ask(<the page's existing Explain loss prompt>, { type: "run", run_id: runId })}

// "Ask Rewind" on compare
onClick={() =>
  ask("Compare these runs and explain the biggest performance differences.", {
    type: "compare",
    run_ids: runIds,
  })
}
```

- [ ] **Step 3: Turn `/chat` into a redirect**

Replace the entire contents of `frontend/src/app/chat/page.tsx` with:

```typescript
"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useChat } from "@/components/chat/chat-provider";

// Chat lives in the sidebar now. Old bookmarks land on the runs list with it open.
export default function ChatRedirect() {
  const router = useRouter();
  const { openSidebar } = useChat();

  useEffect(() => {
    openSidebar();
    router.replace("/runs");
  }, [openSidebar, router]);

  return null;
}
```

- [ ] **Step 4: Verify**

```bash
cd frontend && pnpm exec tsc --noEmit && pnpm exec eslint src && pnpm build
```

Expected: clean. Then confirm the query-string path is fully gone:

```bash
cd frontend && grep -rn "parseChatQuery\|chatRunPath\|chatComparePath" src
```

Expected: no output.

- [ ] **Step 5: Commit**

```bash
git add frontend/src
git commit -m "pages register their chat context; ask buttons open the sidebar"
```

---

### Task 12: End-to-end verification

**Files:**
- Create (session scratchpad, **not committed**): `stub-llm/server.py`
- Modify (local only, **not committed**): `.env`

**Interfaces:**
- Consumes: `openai_base_url` from Task 5.
- Produces: no repo changes unless the checklist finds a defect.

- [ ] **Step 1: Write the stub assistant**

In the session scratchpad, `stub-llm/server.py`:

```python
"""Minimal OpenAI-compatible streaming stub, for exercising the chat UI without a real key.

Scratchpad only, never committed. Run `python server.py` on the host, then point
OPENAI_BASE_URL at it.
"""

import json
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

REPLY = (
    "Here is a scripted reply, streamed one word at a time so the sidebar has something to "
    "render while you navigate between pages. It runs on for a while on purpose, to leave "
    "room to click away mid-stream and watch it keep arriving."
)


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for word in REPLY.split():
            chunk = {
                "choices": [{"delta": {"content": word + " "}, "index": 0, "finish_reason": None}]
            }
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            self.wfile.flush()
            time.sleep(0.4)
        done = {"choices": [{"delta": {}, "index": 0, "finish_reason": "stop"}]}
        self.wfile.write(f"data: {json.dumps(done)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()

    def log_message(self, *_args):
        pass


HTTPServer(("0.0.0.0", 9099), Handler).serve_forever()
```

Run it on the host, set these in `.env`, and restart the backend:

```
OPENAI_API_KEY=stub-key
OPENAI_BASE_URL=http://host.docker.internal:9099/v1
```

```bash
docker compose up -d backend
```

- [ ] **Step 2: Run the browser checklist**

App at `http://localhost:3001`. Existing fixtures: strategy `97f647ab`, runs `119d1867` (AAPL, 32 fills), `8c351c4e` (SPY, 23 trades), `6898c9e2` (no dataset).

- [ ] 1. The toggle opens and closes the sidebar; its state survives navigating to another page and a full reload.
- [ ] 2. Send a message, then navigate to another page **while it is still streaming** — the reply keeps arriving in the sidebar.
- [ ] 3. Each page shows the right tag: a run, a comparison of two runs, strategy `97f647ab`, a dataset. The runs **list** page shows none. Dismissing with &times; hides it on that page only; opening a different run brings it back.
- [ ] 4. "Ask Rewind" and "Explain loss" open the sidebar, start a **new** conversation, and send immediately without a second click.
- [ ] 5. Open a past conversation that already contains an action card and confirm the action. It runs, the audit is recorded on the message, and a `run_backtest` action navigates to the run page with the sidebar still showing the conversation.
- [ ] 6. Below 1024px the sidebar overlays the page and its close button works.
- [ ] 7. `/chat` redirects to `/runs` with the sidebar open.
- [ ] 8. Switching between past conversations and deleting one both work.
- [ ] 9. Open a run, delete that run in another tab, then send a message — the reply still arrives and the sidebar reports that the context could not be loaded.

- [ ] **Step 3: Run the whole backend suite**

```bash
docker compose exec backend pytest tests engine/tests llm/tests
```

Expected: PASS, all of them.

- [ ] **Step 4: Repeat items 2, 4 and 5 against the real model**

Once the user has added a real `OPENAI_API_KEY`: remove `OPENAI_BASE_URL` from `.env`, `docker compose up -d backend`, and redo items 2, 4 and 5 — item 5 in full this time, by asking the assistant to run a backtest so it emits a real action card.

- [ ] **Step 5: Commit any fixes the checklist found**

```bash
git add -A
git commit -m "fix <what the checklist found>"
```

If the checklist found nothing, there is nothing to commit — the stub server and the `.env` edits stay out of the repo.

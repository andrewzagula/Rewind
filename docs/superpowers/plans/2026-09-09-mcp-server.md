# MCP Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose Rewind's ten existing chat tools plus a new `delete_strategy` over the Model Context Protocol at `http://localhost:8000/mcp`, along with `rewind://` resources for strategies, runs, and datasets, so the app can be driven from Claude Code, Claude Desktop, or Cursor without an OpenAI key.

**Architecture:** A new `backend/app/mcp/` package mounted on the existing FastAPI app. It is an adapter over `chat_tool_service`, never a fork: every tool call lands in the existing `execute_tool`, every resource read reuses existing payload builders. A parity test enforces that mechanically.

**Tech Stack:** Python 3.12, FastAPI, the official `mcp` Python SDK, SQLAlchemy 2 async, pytest + pytest-asyncio, httpx `ASGITransport` wrapped in `asgi-lifespan`'s `LifespanManager`.

**Spec:** `docs/superpowers/specs/2026-09-09-mcp-server-design.md`

## Global Constraints

- Python `>=3.12`. Ruff `line-length = 100`, target `py312`, lint rules `["E", "F", "I", "N", "UP", "B", "SIM", "TCH"]`. Mypy `strict = true`.
- All new code is fully type-annotated. Mypy strict will reject bare `dict`, untyped defs, and implicit `Any` returns.
- Tests run in the container: `docker compose exec backend pytest tests engine/tests llm/tests`.
- Test style follows `backend/tests/`: `pytest.mark.asyncio`, the `client` fixture from `backend/tests/conftest.py`, `monkeypatch.setattr` on service modules, `SimpleNamespace` for model fixtures. Do not touch the database in unit tests.
- **No database migration.** No new environment variable. No new Docker Compose service.
- The MCP layer contains **no business logic**. If a task tempts you to reimplement something `chat_tool_service` already does, stop — that is the defect this design exists to prevent.
- Commit after every task.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `backend/app/mcp/__init__.py` | Package marker; re-exports `build_mcp_asgi_app` and `mcp_lifespan` |
| `backend/app/mcp/server.py` | Builds the MCP server, registers handlers, owns the session manager and ASGI app |
| `backend/app/mcp/tools.py` | Envelope conversion and dispatch into `chat_tool_service.execute_tool` |
| `backend/app/mcp/resources.py` | `rewind://` URI parsing, listing, and reading |
| `backend/app/services/chat_tool_service.py` | **Modified** — adds `delete_strategy`, `tools_for`, and the `surface` argument |
| `backend/app/api/v1/chat.py` | **Modified** — line 309 switches to `tools_for("chat")` |
| `backend/app/main.py` | **Modified** — lifespan enters the session manager; mounts the ASGI app |
| `backend/tests/conftest.py` | **Modified** — the `client` fixture must run the app's lifespan (Task 1 trap 4) |
| `backend/tests/test_chat_tool_service.py` | **Modified** — `test_tool_definitions_are_well_formed` asserts per surface |
| `backend/pyproject.toml` | **Modified** — adds the `mcp` dependency and the `asgi-lifespan` dev dependency |

---

## Task 1: Pin the SDK and prove the mount

The spec names this as the primary risk: the SDK's HTTP mounting API has changed across versions, and mounting on FastAPI has four documented failure modes. **Nothing else in this plan may be built until a real MCP handshake succeeds over the mounted app.** This task deliberately uses a throwaway tool so that when it fails, you know the mount is wrong and not your adapter.

**Files:**
- Modify: `backend/pyproject.toml`
- Create: `backend/app/mcp/__init__.py`
- Create: `backend/app/mcp/server.py`
- Modify: `backend/app/main.py:12-16` (lifespan), `backend/app/main.py:34-38` (mount)
- Modify: `backend/tests/conftest.py:7-10` (the `client` fixture must run the lifespan)
- Test: `backend/tests/test_mcp_api.py`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `app.mcp.server.mcp_lifespan() -> AsyncContextManager[None]` — entered by the host lifespan
  - `app.mcp.server.build_mcp_asgi_app() -> ASGIApp` — mounted at `/mcp`
  - `app.mcp.server.SERVER_NAME: str = "rewind"`

### The four traps

1. **A mounted sub-application's lifespan never runs.** The host app's lifespan must enter the session manager itself, or the first request fails with `RuntimeError: Task group is not initialized`.
2. **Double-path.** `streamable_http_app()` serves at `/mcp` *internally*. Mounting that at `/mcp` produces `/mcp/mcp`.
3. **307 redirect loop.** POST to `/mcp` redirects to `/mcp/` and 404s.
4. **The test client does not run lifespans either.** `backend/tests/conftest.py:9` builds `AsyncClient(transport=ASGITransport(app=app))`, and httpx's `ASGITransport` only ever constructs `scope["type"] == "http"` — it never sends `lifespan.startup`. So the correct wiring from trap 1 still leaves the session manager unentered *under test*, and every MCP test fails with the trap-1 error even though `main.py` is right. The fixture has to run the lifespan explicitly.

The low-level `StreamableHTTPSessionManager` avoids traps 1-3, because you control the path completely. Prefer it. Fall back to `FastMCP(..., streamable_http_path="/")` only if the installed SDK does not export the manager.

Trap 4 is the one that will waste your afternoon: the symptom is identical to trap 1, so the obvious response is to keep re-reading `main.py`, which is correct. If the lifespan wiring looks right and the error persists, it is the fixture. Step 1 below fixes it.

- [ ] **Step 1: Add the dependencies, fix the test fixture, and find the installed version**

Add to `backend/pyproject.toml` under `dependencies`, after `"openai>=1.60",`:

```toml
    "mcp>=1.9",
```

And under `[project.optional-dependencies] dev`, after `"httpx>=0.28",`:

```toml
    "asgi-lifespan>=2.1",
```

Then make the `client` fixture run the app's lifespan. Replace `backend/tests/conftest.py` entirely:

```python
import pytest
from asgi_lifespan import LifespanManager
from httpx import ASGITransport, AsyncClient

from app.main import app


@pytest.fixture
async def client():
    # LifespanManager drives the ASGI lifespan protocol, which ASGITransport does not.
    # Without it the MCP session manager is never entered and every /mcp request fails
    # with "Task group is not initialized" no matter how correct main.py is.
    async with LifespanManager(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
            yield ac
```

This fixture is shared by every existing test in `backend/tests/`, so Step 7's full-suite run is what confirms the change is safe.

Rebuild and inspect what actually landed. **Do not skip this — the rest of the task depends on the real API, not on this plan's assumptions:**

```bash
docker compose build backend && docker compose up -d backend
docker compose exec backend python -c "import mcp; print(mcp.__version__)"
docker compose exec backend python -c "from mcp.server.streamable_http_manager import StreamableHTTPSessionManager as M; import inspect; print(inspect.signature(M.__init__)); print(inspect.signature(M.handle_request)); print(inspect.signature(M.run))"
docker compose exec backend python -c "from mcp.server.lowlevel import Server; print([m for m in dir(Server) if not m.startswith('_')])"
```

Record the version and the real signatures in your commit message. If `StreamableHTTPSessionManager` does not import, note the ImportError and use the `FastMCP` fallback in Step 3.

- [ ] **Step 2: Write the failing end-to-end test**

Create `backend/tests/test_mcp_api.py`. This test performs a real MCP `initialize` handshake over the mounted ASGI app. It is the only thing that proves the mount works.

```python
import json
from typing import Any

import pytest
from httpx import AsyncClient

MCP_HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
}

INITIALIZE = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
        "protocolVersion": "2025-06-18",
        "capabilities": {},
        "clientInfo": {"name": "rewind-tests", "version": "0.1.0"},
    },
}


def parse_mcp_response(text: str) -> dict[str, Any]:
    """Read a JSON-RPC payload from either a plain JSON body or an SSE stream."""
    stripped = text.strip()
    if stripped.startswith("{"):
        return dict(json.loads(stripped))
    for line in stripped.splitlines():
        if line.startswith("data:"):
            return dict(json.loads(line[len("data:") :].strip()))
    raise AssertionError(f"No JSON-RPC payload found in response: {text!r}")


async def open_session(client: AsyncClient) -> dict[str, str]:
    """Complete the MCP handshake and return the headers every later request needs.

    The session manager is stateful: `initialize` assigns a session and returns it in the
    `Mcp-Session-Id` response header, and every subsequent request must echo it back or be
    rejected. The `notifications/initialized` notification completes the handshake.
    """
    response = await client.post("/mcp", json=INITIALIZE, headers=MCP_HEADERS)
    assert response.status_code == 200, response.text

    headers = dict(MCP_HEADERS)
    session_id = response.headers.get("mcp-session-id")
    if session_id:
        headers["Mcp-Session-Id"] = session_id

    await client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        headers=headers,
    )
    return headers


@pytest.mark.asyncio
async def test_mcp_endpoint_is_mounted_without_redirect(client: AsyncClient) -> None:
    response = await client.post("/mcp", json=INITIALIZE, headers=MCP_HEADERS)

    assert response.status_code != 307, (
        "POST /mcp redirected. The mount path and the SDK's internal path disagree; "
        "see Task 1 trap 2."
    )
    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_mcp_initialize_returns_server_info(client: AsyncClient) -> None:
    response = await client.post("/mcp", json=INITIALIZE, headers=MCP_HEADERS)

    assert response.status_code == 200, response.text
    assert "Task group is not initialized" not in response.text, (
        "The session manager was never entered by the host lifespan; see Task 1 trap 1."
    )
    payload = parse_mcp_response(response.text)
    assert payload["result"]["serverInfo"]["name"] == "rewind"
```

- [ ] **Step 3: Run the tests and verify they fail**

```bash
docker compose exec backend pytest tests/test_mcp_api.py -v
```

Expected: FAIL with 404, because `/mcp` is not mounted yet.

- [ ] **Step 4: Write the server module**

Create `backend/app/mcp/server.py`. Adjust imports to match what Step 1 actually printed.

```python
"""MCP server exposing Rewind over streamable HTTP.

Mounted on the FastAPI app at /mcp. The session manager must be entered by the host
application's lifespan: a mounted sub-application's own lifespan never runs, and the first
request would fail with "Task group is not initialized".
"""

from __future__ import annotations

import contextlib
from collections.abc import AsyncIterator
from typing import Any

from mcp.server.lowlevel import Server
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager

SERVER_NAME = "rewind"
SERVER_VERSION = "0.1.0"

server: Server = Server(SERVER_NAME)


@server.list_tools()
async def list_tools() -> list[Any]:
    """Replaced in Task 5. A throwaway tool proves the transport before adapters exist."""
    import mcp.types as types

    return [
        types.Tool(
            name="ping",
            description="Throwaway tool proving the MCP transport works.",
            inputSchema={"type": "object", "properties": {}},
        )
    ]


@server.call_tool()
async def call_tool(name: str, arguments: dict[str, Any] | None) -> list[Any]:
    """Replaced in Task 5."""
    import mcp.types as types

    return [types.TextContent(type="text", text="pong")]


_session_manager = StreamableHTTPSessionManager(app=server, json_response=True)


@contextlib.asynccontextmanager
async def mcp_lifespan() -> AsyncIterator[None]:
    async with _session_manager.run():
        yield


async def _asgi_app(scope: Any, receive: Any, send: Any) -> None:
    await _session_manager.handle_request(scope, receive, send)


def build_mcp_asgi_app() -> Any:
    """The ASGI callable to mount. Owns its own path, so no internal /mcp prefix applies."""
    return _asgi_app
```

Create `backend/app/mcp/__init__.py`:

```python
from app.mcp.server import build_mcp_asgi_app, mcp_lifespan

__all__ = ["build_mcp_asgi_app", "mcp_lifespan"]
```

- [ ] **Step 5: Wire the lifespan and the mount**

In `backend/app/main.py`, replace the existing lifespan (lines 12-16) with one that enters the session manager. Keep `engine.dispose()` on shutdown:

```python
@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
    async with mcp_lifespan():
        yield
    await engine.dispose()
```

Add the import near the other `app.` imports:

```python
from app.mcp import build_mcp_asgi_app, mcp_lifespan
```

And after the last `include_router` call (line 38), mount the app:

```python
app.mount("/mcp", build_mcp_asgi_app())
```

- [ ] **Step 6: Run the tests and verify they pass**

```bash
docker compose exec backend pytest tests/test_mcp_api.py -v
```

Expected: PASS, both tests.

If you see `RuntimeError: Task group is not initialized`, the session manager was never entered. Check both places, in this order: the fixture from Step 1 (trap 4 — this is the likelier cause, and `main.py` will look correct while it is the problem), then the lifespan wiring in Step 5 (trap 1). If you see a 307, the paths disagree — recheck trap 2. **Do not proceed to Task 2 until both tests pass.**

- [ ] **Step 7: Confirm nothing else broke**

```bash
docker compose exec backend pytest tests engine/tests llm/tests
```

Expected: all pass. The lifespan change touches app startup, so a broad run matters here.

- [ ] **Step 8: Commit**

```bash
git add backend/pyproject.toml backend/app/mcp/ backend/app/main.py backend/tests/
git commit -m "mount mcp streamable http endpoint

Proves the transport with a throwaway ping tool before any adapter
depends on it. The host lifespan enters the session manager because a
mounted sub-app's lifespan never runs, and the client fixture now runs
that lifespan because ASGITransport does not.

mcp SDK version: <paste the version and signatures from Step 1>"
```

---

## Task 2: Surface-filtered tool registry

Pure backend change, no MCP involvement. Adds `delete_strategy` to the shared registry and the machinery that keeps it away from the web chat.

**Files:**
- Modify: `backend/app/services/chat_tool_service.py` (add tool definition, handler, `tools_for`, `surface` argument)
- Modify: `backend/app/api/v1/chat.py:309`
- Modify: `backend/tests/test_chat_tools_api.py:166`
- Modify: `backend/tests/test_chat_tool_service.py:255-259`
- Test: `backend/tests/test_tool_surfaces.py`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces:
  - `chat_tool_service.tools_for(surface: str) -> list[dict[str, Any]]`
  - `chat_tool_service.tool_names_for(surface: str) -> set[str]`
  - `chat_tool_service.execute_tool(db, name, arguments, surface: str = "chat") -> dict[str, Any]`
  - `chat_tool_service.SURFACES: tuple[str, ...] = ("chat", "mcp")`
  - `chat_tool_service.MCP_ONLY_TOOLS: frozenset[str] = frozenset({"delete_strategy"})`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_tool_surfaces.py`:

```python
import uuid
from types import SimpleNamespace

import pytest

from app.services import chat_tool_service, strategy_service


def test_mcp_surface_includes_delete_strategy() -> None:
    names = chat_tool_service.tool_names_for("mcp")

    assert "delete_strategy" in names
    assert len(names) == 11


def test_chat_surface_excludes_delete_strategy() -> None:
    names = chat_tool_service.tool_names_for("chat")

    assert "delete_strategy" not in names
    assert len(names) == 10


def test_chat_surface_is_mcp_surface_minus_mcp_only_tools() -> None:
    mcp_names = chat_tool_service.tool_names_for("mcp")
    chat_names = chat_tool_service.tool_names_for("chat")

    assert mcp_names - chat_names == set(chat_tool_service.MCP_ONLY_TOOLS)


def test_every_advertised_tool_has_a_handler() -> None:
    for name in chat_tool_service.tool_names_for("mcp"):
        assert name in chat_tool_service._HANDLERS, f"{name} is advertised but has no handler"


def test_unknown_surface_is_rejected() -> None:
    with pytest.raises(ValueError, match="Unknown tool surface"):
        chat_tool_service.tools_for("nope")


@pytest.mark.asyncio
async def test_delete_strategy_is_refused_on_the_chat_surface() -> None:
    result = await chat_tool_service.execute_tool(
        None, "delete_strategy", {"strategy_id": str(uuid.uuid4())}, surface="chat"
    )

    assert "error" in result


@pytest.mark.asyncio
async def test_delete_strategy_is_refused_when_no_surface_is_given() -> None:
    """The default must be the restrictive surface, not full access."""
    result = await chat_tool_service.execute_tool(
        None, "delete_strategy", {"strategy_id": str(uuid.uuid4())}
    )

    assert "error" in result


@pytest.mark.asyncio
async def test_delete_strategy_runs_on_the_mcp_surface(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    strategy_id = uuid.uuid4()
    deleted: list[uuid.UUID] = []

    async def delete_strategy(_db: object, target: uuid.UUID) -> bool:
        deleted.append(target)
        return True

    monkeypatch.setattr(strategy_service, "delete_strategy", delete_strategy)

    result = await chat_tool_service.execute_tool(
        None, "delete_strategy", {"strategy_id": str(strategy_id)}, surface="mcp"
    )

    assert result == {"deleted": True, "strategy_id": str(strategy_id)}
    assert deleted == [strategy_id]


@pytest.mark.asyncio
async def test_delete_strategy_reports_a_missing_strategy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def delete_strategy(_db: object, _target: uuid.UUID) -> bool:
        return False

    monkeypatch.setattr(strategy_service, "delete_strategy", delete_strategy)

    result = await chat_tool_service.execute_tool(
        None, "delete_strategy", {"strategy_id": str(uuid.uuid4())}, surface="mcp"
    )

    assert result == {"error": "Strategy not found"}


@pytest.mark.asyncio
async def test_delete_strategy_reports_a_strategy_that_still_has_runs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """There is no FK cascade, so this is the common case, not an edge case."""
    rolled_back: list[bool] = []

    async def delete_strategy(_db: object, _target: uuid.UUID) -> bool:
        raise IntegrityError("DELETE", {}, Exception("violates foreign key constraint"))

    class FakeDb:
        async def rollback(self) -> None:
            rolled_back.append(True)

    monkeypatch.setattr(strategy_service, "delete_strategy", delete_strategy)

    result = await chat_tool_service.execute_tool(
        FakeDb(), "delete_strategy", {"strategy_id": str(uuid.uuid4())}, surface="mcp"
    )

    assert "still has runs" in result["error"]
    assert rolled_back == [True]
```

That test needs `from sqlalchemy.exc import IntegrityError` in its imports.

- [ ] **Step 2: Run the tests and verify they fail**

```bash
docker compose exec backend pytest tests/test_tool_surfaces.py -v
```

Expected: FAIL with `AttributeError: module 'app.services.chat_tool_service' has no attribute 'tool_names_for'`.

- [ ] **Step 3: Add the tool definition**

In `backend/app/services/chat_tool_service.py`, append to `TOOL_DEFINITIONS` (after the `run_backtest` entry, before the closing `]` at line 211):

```python
    {
        "type": "function",
        "function": {
            "name": "delete_strategy",
            "description": (
                "Permanently delete a strategy. This cannot be undone, so confirm with the "
                "user before calling it. It fails if any run still references the strategy; "
                "there is no cascade, so those runs must be deleted first."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "strategy_id": {"type": "string", "description": "Strategy UUID"}
                },
                "required": ["strategy_id"],
            },
        },
    },
```

- [ ] **Step 4: Add the surface machinery**

Immediately after `TOOL_DEFINITIONS`, add:

```python
SURFACES: tuple[str, ...] = ("chat", "mcp")

# Tools the MCP surface advertises and the web chat does not. The chat assistant proposes
# deletion as an action the user confirms in the UI; MCP clients confirm each call
# themselves, so the tool is safe there and would bypass the UI flow here.
MCP_ONLY_TOOLS: frozenset[str] = frozenset({"delete_strategy"})


def tools_for(surface: str) -> list[dict[str, Any]]:
    """Tool definitions advertised to one surface."""
    if surface not in SURFACES:
        raise ValueError(f"Unknown tool surface: {surface!r}")
    if surface == "mcp":
        return list(TOOL_DEFINITIONS)
    return [
        definition
        for definition in TOOL_DEFINITIONS
        if definition["function"]["name"] not in MCP_ONLY_TOOLS
    ]


def tool_names_for(surface: str) -> set[str]:
    return {definition["function"]["name"] for definition in tools_for(surface)}
```

- [ ] **Step 5: Add the surface check to `execute_tool`**

Replace the opening of `execute_tool` (line 219-224) with:

```python
async def execute_tool(
    db: AsyncSession,
    name: str,
    arguments: dict[str, Any],
    surface: str = "chat",
) -> dict[str, Any]:
    """Run one tool. Errors are returned as ``{"error": ...}`` so the model can recover.

    ``surface`` defaults to the most restrictive surface: a caller that forgets to pass one
    gets the safe behavior rather than full access.
    """
    if name not in tool_names_for(surface):
        return {"error": f"Unknown tool: {name}"}
    handler = _HANDLERS.get(name)
    if handler is None:
        return {"error": f"Unknown tool: {name}"}
```

Leave the `try`/`except` block below it unchanged.

- [ ] **Step 6: Add the handler**

Add near the other handlers, after `_run_backtest`:

```python
async def _delete_strategy(db: AsyncSession, args: dict[str, Any]) -> dict[str, Any]:
    strategy_id = _uuid_arg(args, "strategy_id")
    try:
        deleted = await strategy_service.delete_strategy(db, strategy_id)
    except IntegrityError as exc:
        # runs.strategy_id has no ON DELETE CASCADE (migrations 001_initial.py:28) and there
        # are no ORM relationships, so Postgres rejects the delete for any strategy that has
        # been run. Roll back, or the session stays poisoned for the rest of the call.
        await db.rollback()
        raise ToolExecutionError(
            "Strategy still has runs; delete them before deleting the strategy."
        ) from exc
    if not deleted:
        raise ToolExecutionError("Strategy not found")
    return {"deleted": True, "strategy_id": str(strategy_id)}
```

`IntegrityError` is a `SQLAlchemyError`, not a `ValueError`, so `execute_tool`'s `except` tuple does not catch it. Left alone it escapes `dispatch` and takes down the MCP call rather than returning a message the model can act on. Add the import at the top of the module:

```python
from sqlalchemy.exc import IntegrityError
```

And register it in `_HANDLERS`:

```python
    "delete_strategy": _delete_strategy,
```

Add a `summarize_tool_result` branch, before the final `return {"summary": "Done.", "href": ""}`:

```python
    if name == "delete_strategy":
        return {"summary": "Deleted the strategy.", "href": "/strategies"}
```

- [ ] **Step 7: Point the chat API at the filtered list**

In `backend/app/api/v1/chat.py:309`, change:

```python
        async for event in stream_turn(conversation, chat_tool_service.TOOL_DEFINITIONS):
```

to:

```python
        async for event in stream_turn(conversation, chat_tool_service.tools_for("chat")):
```

And at line 344, pass the surface explicitly:

```python
        result = await chat_tool_service.execute_tool(db, name, arguments, surface="chat")
```

- [ ] **Step 8: Update the test that asserts on the old constant**

In `backend/tests/test_chat_tools_api.py:166`, change:

```python
    assert llm.calls[0][1] == chat_tool_service.TOOL_DEFINITIONS
```

to:

```python
    assert llm.calls[0][1] == chat_tool_service.tools_for("chat")
```

The stub `execute_tool` replacements in that file (lines 126, 189, 221, 253) take `(_db, name, arguments)`. Give each a fourth parameter so they still match the real signature:

```python
    async def execute_tool(_db, name, arguments, surface="chat"):
```

There is a second stale assertion, in a different file. `backend/tests/test_chat_tool_service.py:255-259` reads:

```python
def test_tool_definitions_are_well_formed() -> None:
    names = [tool["function"]["name"] for tool in chat_tool_service.TOOL_DEFINITIONS]
    assert len(names) == len(set(names))
    assert set(names) == set(chat_tool_service._HANDLERS)
    assert "delete_strategy" not in names
```

Step 3 appends `delete_strategy` to `TOOL_DEFINITIONS`, so that last line now fails — the tool *is* in the shared registry, and being kept out of the chat surface by the filter is the whole design. Rewrite it to assert against the surface rather than the registry:

```python
def test_tool_definitions_are_well_formed() -> None:
    names = [tool["function"]["name"] for tool in chat_tool_service.TOOL_DEFINITIONS]
    assert len(names) == len(set(names))
    assert set(names) == set(chat_tool_service._HANDLERS)
    assert "delete_strategy" not in chat_tool_service.tool_names_for("chat")
```

- [ ] **Step 9: Run the tests and verify they pass**

```bash
docker compose exec backend pytest tests/test_tool_surfaces.py tests/test_chat_tools_api.py tests/test_chat_tool_service.py -v
```

Expected: PASS.

- [ ] **Step 10: Commit**

```bash
git add backend/app/services/chat_tool_service.py backend/app/api/v1/chat.py backend/tests/
git commit -m "add delete_strategy behind a per-surface tool filter

MCP advertises all 11 tools; the web chat keeps its 10 and its UI
confirm-action flow. execute_tool also refuses names its surface does
not advertise, and defaults to the restrictive surface so a caller that
forgets to pass one gets safe behavior."
```

---

## Task 3: Tool adapter

**Files:**
- Create: `backend/app/mcp/tools.py`
- Test: `backend/tests/test_mcp_tools.py`

**Interfaces:**
- Consumes: `chat_tool_service.tools_for`, `chat_tool_service.execute_tool` (Task 2).
- Produces:
  - `app.mcp.tools.to_mcp_tools(definitions: list[dict[str, Any]]) -> list[types.Tool]`
  - `app.mcp.tools.list_mcp_tools() -> list[types.Tool]`
  - `app.mcp.tools.CallOutcome` — frozen dataclass with `content: list[types.TextContent]` and `is_error: bool`
  - `app.mcp.tools.dispatch(name: str, arguments: dict[str, Any] | None) -> CallOutcome`

`dispatch` returns `CallOutcome` rather than talking to the SDK directly, so the SDK-version-specific mapping stays in `server.py` and this module is testable without a live MCP session.

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_mcp_tools.py`:

```python
import json
from typing import Any

import pytest

from app.mcp import tools as mcp_tools
from app.services import chat_tool_service


def test_every_chat_tool_converts_to_an_mcp_tool() -> None:
    converted = mcp_tools.list_mcp_tools()

    assert len(converted) == 11
    assert {tool.name for tool in converted} == chat_tool_service.tool_names_for("mcp")


def test_converted_tools_carry_descriptions_and_object_schemas() -> None:
    for tool in mcp_tools.list_mcp_tools():
        assert tool.description, f"{tool.name} has no description"
        assert isinstance(tool.inputSchema, dict), f"{tool.name} schema is not a dict"
        assert tool.inputSchema.get("type") == "object", f"{tool.name} schema is not an object"


def test_conversion_preserves_the_original_parameter_schema() -> None:
    definition = {
        "type": "function",
        "function": {
            "name": "example",
            "description": "An example.",
            "parameters": {
                "type": "object",
                "properties": {"symbol": {"type": "string"}},
                "required": ["symbol"],
            },
        },
    }

    [converted] = mcp_tools.to_mcp_tools([definition])

    assert converted.name == "example"
    assert converted.description == "An example."
    assert converted.inputSchema["required"] == ["symbol"]


def test_a_tool_without_parameters_gets_an_empty_object_schema() -> None:
    definition = {
        "type": "function",
        "function": {"name": "bare", "description": "No params."},
    }

    [converted] = mcp_tools.to_mcp_tools([definition])

    assert converted.inputSchema == {"type": "object", "properties": {}}


@pytest.mark.asyncio
async def test_dispatch_returns_the_tool_result_as_json_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def execute_tool(
        _db: object, name: str, arguments: dict[str, Any], surface: str = "chat"
    ) -> dict[str, Any]:
        assert name == "list_strategies"
        assert surface == "mcp"
        return {"total": 2, "items": []}

    monkeypatch.setattr(chat_tool_service, "execute_tool", execute_tool)

    outcome = await mcp_tools.dispatch("list_strategies", {})

    assert outcome.is_error is False
    assert json.loads(outcome.content[0].text) == {"total": 2, "items": []}


@pytest.mark.asyncio
async def test_dispatch_flags_an_error_result_as_an_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The chat loop reads {"error": ...} as a normal result. MCP must see a failed call."""

    async def execute_tool(
        _db: object, _name: str, _arguments: dict[str, Any], surface: str = "chat"
    ) -> dict[str, Any]:
        return {"error": "Strategy not found"}

    monkeypatch.setattr(chat_tool_service, "execute_tool", execute_tool)

    outcome = await mcp_tools.dispatch("get_strategy", {"strategy_id": "x"})

    assert outcome.is_error is True
    assert "Strategy not found" in outcome.content[0].text


@pytest.mark.asyncio
async def test_dispatch_handles_a_missing_arguments_object(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def execute_tool(
        _db: object, _name: str, arguments: dict[str, Any], surface: str = "chat"
    ) -> dict[str, Any]:
        assert arguments == {}
        return {"total": 0}

    monkeypatch.setattr(chat_tool_service, "execute_tool", execute_tool)

    outcome = await mcp_tools.dispatch("list_datasets", None)

    assert outcome.is_error is False


@pytest.mark.asyncio
async def test_dispatch_reports_an_unknown_tool_as_an_error() -> None:
    outcome = await mcp_tools.dispatch("no_such_tool", {})

    assert outcome.is_error is True
    assert "Unknown tool" in outcome.content[0].text
```

- [ ] **Step 2: Run the tests and verify they fail**

```bash
docker compose exec backend pytest tests/test_mcp_tools.py -v
```

Expected: FAIL with `ModuleNotFoundError: No module named 'app.mcp.tools'`.

- [ ] **Step 3: Write the adapter**

Create `backend/app/mcp/tools.py`:

```python
"""Adapts Rewind's chat tools to MCP.

The chat surface and the MCP surface share one registry and one dispatcher. This module
converts envelopes and maps error results; it holds no business logic of its own.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

import mcp.types as types

from app.core.database import async_session
from app.services import chat_tool_service

SURFACE = "mcp"

EMPTY_SCHEMA: dict[str, Any] = {"type": "object", "properties": {}}


@dataclass(frozen=True)
class CallOutcome:
    """A tool call's result, decoupled from any one SDK version's result type."""

    content: list[types.TextContent]
    is_error: bool


def to_mcp_tools(definitions: list[dict[str, Any]]) -> list[types.Tool]:
    """Convert OpenAI function-call envelopes to MCP tool descriptors.

    The parameter schema is JSON Schema in both formats, so it passes through untouched.
    """
    converted: list[types.Tool] = []
    for definition in definitions:
        function = definition["function"]
        converted.append(
            types.Tool(
                name=function["name"],
                description=function.get("description", ""),
                inputSchema=function.get("parameters") or dict(EMPTY_SCHEMA),
            )
        )
    return converted


def list_mcp_tools() -> list[types.Tool]:
    return to_mcp_tools(chat_tool_service.tools_for(SURFACE))


async def dispatch(name: str, arguments: dict[str, Any] | None) -> CallOutcome:
    """Run one tool in its own database session.

    MCP handlers do not run inside a FastAPI request, so ``Depends(get_db)`` is unavailable.
    Each call gets its own session, the same way queued jobs do in ``backend/worker.py``.
    """
    async with async_session() as db:
        result = await chat_tool_service.execute_tool(
            db, name, arguments or {}, surface=SURFACE
        )

    is_error = "error" in result
    text = str(result["error"]) if is_error else json.dumps(result, default=str)
    return CallOutcome(content=[types.TextContent(type="text", text=text)], is_error=is_error)
```

- [ ] **Step 4: Run the tests and verify they pass**

```bash
docker compose exec backend pytest tests/test_mcp_tools.py -v
```

Expected: PASS, all nine tests.

- [ ] **Step 5: Commit**

```bash
git add backend/app/mcp/tools.py backend/tests/test_mcp_tools.py
git commit -m "add mcp tool adapter

Converts function-call envelopes to MCP tool descriptors and dispatches
into the shared execute_tool. An {\"error\": ...} result becomes a failed
call, which is the one intentional behavioral difference from chat."
```

---

## Task 4: Resources

**Files:**
- Create: `backend/app/mcp/resources.py`
- Modify: `backend/app/services/market_data_service.py:340-351` (`dataset_payload` gains `checksum`)
- Test: `backend/tests/test_mcp_resources.py`

**Interfaces:**
- Consumes: nothing from Task 3.
- Produces:
  - `app.mcp.resources.InvalidResourceURI(Exception)`
  - `app.mcp.resources.ResourceNotFound(Exception)`
  - `app.mcp.resources.ResourceRef` — frozen dataclass with `kind: str` and `id: uuid.UUID | None`
  - `app.mcp.resources.parse_uri(uri: str) -> ResourceRef`
  - `app.mcp.resources.list_resources() -> list[types.Resource]`
  - `app.mcp.resources.read_resource(uri: str) -> str` — JSON text
  - `app.mcp.resources.MIME_TYPE: str = "application/json"`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_mcp_resources.py`:

```python
import json
import uuid
from datetime import UTC, date, datetime
from types import SimpleNamespace

import pytest

from app.mcp import resources
from app.services import dataset_service, strategy_service

NOW = datetime(2026, 5, 5, tzinfo=UTC)


def _strategy(strategy_id: uuid.UUID) -> SimpleNamespace:
    return SimpleNamespace(
        id=strategy_id,
        name="SMACrossoverStrategy",
        description="20/50 crossover",
        code="class S: pass",
        version=3,
        created_at=NOW,
        updated_at=NOW,
    )


def _dataset(dataset_id: uuid.UUID) -> SimpleNamespace:
    return SimpleNamespace(
        id=dataset_id,
        name="AAPL Daily",
        symbols=["AAPL"],
        timeframe="1d",
        start_date=date(2020, 1, 1),
        end_date=date(2024, 12, 31),
        row_count=1258,
        file_path="data/market/AAPL_1d.parquet",
        checksum="abc123",
        source="stooq",
        created_at=NOW,
    )


def test_parse_collection_uris() -> None:
    for collection in ("strategies", "runs", "datasets"):
        ref = resources.parse_uri(f"rewind://{collection}")
        assert ref.kind == collection
        assert ref.id is None


def test_parse_item_uri() -> None:
    item_id = uuid.uuid4()

    ref = resources.parse_uri(f"rewind://run/{item_id}")

    assert ref.kind == "run"
    assert ref.id == item_id


def test_parse_rejects_a_foreign_scheme() -> None:
    with pytest.raises(resources.InvalidResourceURI, match="scheme"):
        resources.parse_uri("https://example.com/run/1")


def test_parse_rejects_an_unknown_collection() -> None:
    with pytest.raises(resources.InvalidResourceURI, match="Unknown"):
        resources.parse_uri("rewind://portfolios")


def test_parse_rejects_a_malformed_uuid() -> None:
    with pytest.raises(resources.InvalidResourceURI, match="not a valid UUID"):
        resources.parse_uri("rewind://run/not-a-uuid")


def test_parse_rejects_too_many_path_segments() -> None:
    with pytest.raises(resources.InvalidResourceURI, match="Malformed"):
        resources.parse_uri(f"rewind://run/{uuid.uuid4()}/trades")


def test_parse_rejects_an_empty_path() -> None:
    with pytest.raises(resources.InvalidResourceURI, match="missing a path"):
        resources.parse_uri("rewind://")


@pytest.mark.asyncio
async def test_list_resources_includes_the_three_collections(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def list_strategies(_db: object, limit: int = 20, offset: int = 0):
        return [], 0

    async def list_runs(_db: object, *_args: object, **_kwargs: object):
        return [], 0

    async def list_datasets(_db: object, limit: int = 100, offset: int = 0):
        return [], 0

    monkeypatch.setattr(strategy_service, "list_strategies", list_strategies)
    monkeypatch.setattr(resources.run_service, "list_runs", list_runs)
    monkeypatch.setattr(dataset_service, "list_datasets", list_datasets)

    listed = await resources.list_resources()

    uris = {str(resource.uri) for resource in listed}
    assert "rewind://strategies" in uris
    assert "rewind://runs" in uris
    assert "rewind://datasets" in uris
    for resource in listed:
        assert resource.mimeType == resources.MIME_TYPE


@pytest.mark.asyncio
async def test_list_resources_includes_recent_items(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    strategy_id = uuid.uuid4()

    async def list_strategies(_db: object, limit: int = 20, offset: int = 0):
        return [_strategy(strategy_id)], 1

    async def list_runs(_db: object, *_args: object, **_kwargs: object):
        return [], 0

    async def list_datasets(_db: object, limit: int = 100, offset: int = 0):
        return [], 0

    monkeypatch.setattr(strategy_service, "list_strategies", list_strategies)
    monkeypatch.setattr(resources.run_service, "list_runs", list_runs)
    monkeypatch.setattr(dataset_service, "list_datasets", list_datasets)

    listed = await resources.list_resources()

    uris = {str(resource.uri) for resource in listed}
    assert f"rewind://strategy/{strategy_id}" in uris


@pytest.mark.asyncio
async def test_read_a_strategy_returns_its_payload_as_json(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    strategy_id = uuid.uuid4()

    async def get_strategy(_db: object, target: uuid.UUID):
        assert target == strategy_id
        return _strategy(strategy_id)

    monkeypatch.setattr(strategy_service, "get_strategy", get_strategy)

    body = json.loads(await resources.read_resource(f"rewind://strategy/{strategy_id}"))

    assert body["name"] == "SMACrossoverStrategy"
    assert body["code"] == "class S: pass"


@pytest.mark.asyncio
async def test_read_a_dataset_returns_its_provenance(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dataset_id = uuid.uuid4()

    async def get_dataset(_db: object, target: uuid.UUID):
        return _dataset(dataset_id)

    monkeypatch.setattr(dataset_service, "get_dataset", get_dataset)

    body = json.loads(await resources.read_resource(f"rewind://dataset/{dataset_id}"))

    assert body["source"] == "stooq"
    assert body["checksum"] == "abc123"


@pytest.mark.asyncio
async def test_read_a_run_includes_trades_and_dataset_provenance(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The resource is advertised as carrying trades and provenance; prove it does."""
    run_id = uuid.uuid4()
    dataset_id = uuid.uuid4()

    async def build_prompt_context(_db: object, selector: dict[str, object]):
        assert selector == {"type": "run", "run_id": str(run_id)}
        return {
            "context_type": "run",
            "run": {"id": str(run_id), "params": {"execution": {"fill_mode": "next_open"}}},
            "trades": {"total": 2, "included": 2, "items": [{"side": "buy"}, {"side": "sell"}]},
        }

    async def get_run(_db: object, _target: uuid.UUID):
        return SimpleNamespace(id=run_id, dataset_id=dataset_id)

    async def get_dataset(_db: object, _target: uuid.UUID):
        return _dataset(dataset_id)

    monkeypatch.setattr(
        resources.chat_context_service, "build_prompt_context", build_prompt_context
    )
    monkeypatch.setattr(resources.run_service, "get_run", get_run)
    monkeypatch.setattr(dataset_service, "get_dataset", get_dataset)

    body = json.loads(await resources.read_resource(f"rewind://run/{run_id}"))

    assert body["trades"]["total"] == 2
    assert body["run"]["params"]["execution"]["fill_mode"] == "next_open"
    assert body["dataset"]["source"] == "stooq"


@pytest.mark.asyncio
async def test_read_a_missing_record_raises_not_found(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def get_strategy(_db: object, _target: uuid.UUID):
        return None

    monkeypatch.setattr(strategy_service, "get_strategy", get_strategy)

    with pytest.raises(resources.ResourceNotFound):
        await resources.read_resource(f"rewind://strategy/{uuid.uuid4()}")


@pytest.mark.asyncio
async def test_read_rejects_a_malformed_uri() -> None:
    with pytest.raises(resources.InvalidResourceURI):
        await resources.read_resource("rewind://strategy/nope")
```

- [ ] **Step 2: Run the tests and verify they fail**

```bash
docker compose exec backend pytest tests/test_mcp_resources.py -v
```

Expected: FAIL with `ModuleNotFoundError: No module named 'app.mcp.resources'`.

- [ ] **Step 3: Give `dataset_payload` the checksum it is documented to have**

`market_data_service.dataset_payload` (market_data_service.py:340-351) returns id, name, symbols, timeframe, start_date, end_date, row_count, source, and file_path — but *not* checksum, which both the spec's resource table and the README table in Task 6 promise. The checksum is what `Run.dataset_version` pins for reproducibility, so it belongs in the provenance payload. Add one line:

```python
        "checksum": dataset.checksum,
```

No test asserts on this payload's exact shape, and the field is additive, so the chat surface simply gains it too. The alternative — dropping checksum from the spec, the plan, and the README — is the fallback if this turns out to be contentious; do not leave the three documents claiming a field the builder omits.

- [ ] **Step 4: Write the resources module**

Create `backend/app/mcp/resources.py`:

```python
"""rewind:// resources.

Resources let a client pull a strategy, run, or dataset into context directly, without
spending a tool call. Payloads come from the same builders the chat surface uses.
"""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from typing import Any

import mcp.types as types

from app.core.database import async_session
from app.services import (
    chat_context_service,
    dataset_service,
    market_data_service,
    run_service,
    strategy_service,
)

MIME_TYPE = "application/json"
SCHEME = "rewind://"
COLLECTION_KINDS = ("strategies", "runs", "datasets")
ITEM_KINDS = ("strategy", "run", "dataset")
LIST_LIMIT = 20


class InvalidResourceURI(Exception):
    pass


class ResourceNotFound(Exception):
    pass


@dataclass(frozen=True)
class ResourceRef:
    kind: str
    id: uuid.UUID | None


def parse_uri(uri: str) -> ResourceRef:
    text = str(uri)
    if not text.startswith(SCHEME):
        raise InvalidResourceURI(f"Unsupported scheme in {text!r}; expected {SCHEME}")

    path = text[len(SCHEME) :].strip("/")
    if not path:
        raise InvalidResourceURI(f"Resource URI {text!r} is missing a path")

    parts = path.split("/")
    if len(parts) == 1:
        if parts[0] not in COLLECTION_KINDS:
            raise InvalidResourceURI(f"Unknown collection {parts[0]!r}")
        return ResourceRef(kind=parts[0], id=None)

    if len(parts) != 2:
        raise InvalidResourceURI(f"Malformed resource URI {text!r}")

    kind, raw_id = parts
    if kind not in ITEM_KINDS:
        raise InvalidResourceURI(f"Unknown resource type {kind!r}")
    try:
        return ResourceRef(kind=kind, id=uuid.UUID(raw_id))
    except ValueError as exc:
        raise InvalidResourceURI(f"{raw_id!r} is not a valid UUID") from exc


def _resource(uri: str, name: str, description: str) -> types.Resource:
    return types.Resource(
        uri=types.AnyUrl(uri), name=name, description=description, mimeType=MIME_TYPE
    )


async def list_resources() -> list[types.Resource]:
    """The three collections, plus recent items so they appear in a client's picker."""
    listed: list[types.Resource] = [
        _resource("rewind://strategies", "Strategies", "All saved strategies."),
        _resource("rewind://runs", "Runs", "Recent backtest runs."),
        _resource("rewind://datasets", "Datasets", "Registered price datasets."),
    ]

    async with async_session() as db:
        strategies, _ = await strategy_service.list_strategies(db, limit=LIST_LIMIT, offset=0)
        for strategy in strategies:
            listed.append(
                _resource(
                    f"rewind://strategy/{strategy.id}",
                    strategy.name,
                    f"Strategy v{strategy.version} including its Python source.",
                )
            )

        runs, _ = await run_service.list_runs(db, None, limit=LIST_LIMIT, offset=0)
        for run in runs:
            listed.append(
                _resource(
                    f"rewind://run/{run.id}",
                    f"Run {str(run.id)[:8]}",
                    f"Backtest run ({run.status}) with metrics, params, and trades.",
                )
            )

        datasets, _ = await dataset_service.list_datasets(db, limit=LIST_LIMIT, offset=0)
        for dataset in datasets:
            listed.append(
                _resource(
                    f"rewind://dataset/{dataset.id}",
                    dataset.name,
                    f"{dataset.row_count} {dataset.timeframe} bars from {dataset.source}.",
                )
            )

    return listed


async def read_resource(uri: str) -> str:
    """Read one resource as JSON text. Raises rather than returning an empty document."""
    ref = parse_uri(uri)

    async with async_session() as db:
        payload = await _load(db, ref)

    return json.dumps(payload, default=str)


async def _load(db: Any, ref: ResourceRef) -> Any:
    if ref.kind == "strategies":
        items, total = await strategy_service.list_strategies(db, limit=LIST_LIMIT, offset=0)
        return {
            "total": total,
            "items": [chat_context_service.strategy_payload(item) for item in items],
        }

    if ref.kind == "runs":
        items, total = await run_service.list_runs(db, None, limit=LIST_LIMIT, offset=0)
        return {"total": total, "items": [chat_context_service.run_payload(i) for i in items]}

    if ref.kind == "datasets":
        items, total = await dataset_service.list_datasets(db, limit=LIST_LIMIT, offset=0)
        return {
            "total": total,
            "items": [market_data_service.dataset_payload(item) for item in items],
        }

    if ref.kind == "strategy":
        strategy = await strategy_service.get_strategy(db, ref.id)
        if strategy is None:
            raise ResourceNotFound(f"No strategy with id {ref.id}")
        return chat_context_service.strategy_payload(strategy)

    if ref.kind == "run":
        # The run resource is documented as carrying trades, dataset provenance, and the
        # execution config. run_payload alone has none of those, so this mirrors what the
        # chat surface's own _get_run handler does (chat_tool_service.py:363-373) rather
        # than assembling a second, thinner view of a run.
        try:
            context = await chat_context_service.build_prompt_context(
                db, {"type": "run", "run_id": str(ref.id)}
            )
        except chat_context_service.ChatContextNotFoundError as exc:
            raise ResourceNotFound(f"No run with id {ref.id}") from exc
        run = await run_service.get_run(db, ref.id)
        if run is not None and run.dataset_id is not None:
            dataset = await dataset_service.get_dataset(db, run.dataset_id)
            if dataset is not None:
                context["dataset"] = market_data_service.dataset_payload(dataset)
        return context

    dataset = await dataset_service.get_dataset(db, ref.id)
    if dataset is None:
        raise ResourceNotFound(f"No dataset with id {ref.id}")
    return market_data_service.dataset_payload(dataset)
```

- [ ] **Step 5: Run the tests and verify they pass**

```bash
docker compose exec backend pytest tests/test_mcp_resources.py -v
```

Expected: PASS.

If `chat_context_service.strategy_payload` or `run_payload` turn out to have different names or signatures, **read the module and use the real ones** — do not write new payload builders. That would fork the surfaces, which this design forbids.

**One mypy strict complaint to expect.** `chat_context_service.strategy_payload` is declared `(Strategy | None) -> dict[str, Any] | None` (`chat_context_service.py:164`), so the list comprehension in the `strategies` branch of `_load` types as `list[dict[str, Any] | None]`. The items are never `None` there, but mypy cannot know that. Filter explicitly rather than casting or `# type: ignore`:

```python
        payloads = [chat_context_service.strategy_payload(item) for item in items]
        return {"total": total, "items": [p for p in payloads if p is not None]}
```

- [ ] **Step 6: Commit**

```bash
git add backend/app/mcp/resources.py backend/tests/test_mcp_resources.py
git commit -m "add rewind:// mcp resources

Collections and items for strategies, runs, and datasets, reusing the
chat surface's payload builders. Malformed URIs, unknown kinds, bad
UUIDs, and missing records each raise distinctly."
```

---

## Task 5: Wire the real tools and resources into the server

Replaces the Task 1 throwaway `ping` tool with the real adapters.

**Files:**
- Modify: `backend/app/mcp/server.py`
- Modify: `backend/tests/test_mcp_api.py`

**Interfaces:**
- Consumes: `app.mcp.tools.list_mcp_tools`, `app.mcp.tools.dispatch` (Task 3); `app.mcp.resources.list_resources`, `app.mcp.resources.read_resource` (Task 4).
- Produces: nothing new; `build_mcp_asgi_app` and `mcp_lifespan` keep their Task 1 signatures.

- [ ] **Step 1: Write the failing tests**

Add `import asyncio` to the existing import block at the *top* of `backend/tests/test_mcp_api.py` — appending it mid-file trips ruff E402 and I001 in Step 5. Then append the rest:

```python
TOOLS_LIST = {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}
RESOURCES_LIST = {"jsonrpc": "2.0", "id": 3, "method": "resources/list", "params": {}}


@pytest.mark.asyncio
async def test_tools_list_advertises_the_mcp_surface(client: AsyncClient) -> None:
    headers = await open_session(client)
    response = await client.post("/mcp", json=TOOLS_LIST, headers=headers)

    assert response.status_code == 200, response.text
    payload = parse_mcp_response(response.text)
    names = {tool["name"] for tool in payload["result"]["tools"]}
    assert "run_backtest" in names
    assert "delete_strategy" in names
    assert "ping" not in names, "The Task 1 throwaway tool is still registered."


@pytest.mark.asyncio
async def test_tools_call_reaches_the_real_handler(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.services import chat_tool_service

    async def execute_tool(
        _db: object, name: str, _arguments: dict[str, Any], surface: str = "chat"
    ) -> dict[str, Any]:
        assert name == "list_strategies"
        assert surface == "mcp"
        return {"total": 7, "items": []}

    monkeypatch.setattr(chat_tool_service, "execute_tool", execute_tool)

    headers = await open_session(client)
    response = await client.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "list_strategies", "arguments": {}},
        },
        headers=headers,
    )

    assert response.status_code == 200, response.text
    payload = parse_mcp_response(response.text)
    assert "7" in json.dumps(payload["result"])


@pytest.mark.asyncio
async def test_resources_list_returns_the_collections(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.mcp import resources as mcp_resources

    async def list_resources() -> list[Any]:
        import mcp.types as types

        return [
            types.Resource(
                uri=types.AnyUrl("rewind://strategies"),
                name="Strategies",
                description="All saved strategies.",
                mimeType="application/json",
            )
        ]

    monkeypatch.setattr(mcp_resources, "list_resources", list_resources)

    headers = await open_session(client)
    response = await client.post("/mcp", json=RESOURCES_LIST, headers=headers)

    assert response.status_code == 200, response.text
    payload = parse_mcp_response(response.text)
    uris = {resource["uri"] for resource in payload["result"]["resources"]}
    assert "rewind://strategies" in uris


@pytest.mark.asyncio
async def test_concurrent_tool_calls_each_get_their_own_session(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Sessions are opened per call; two in flight at once must not share or deadlock."""
    from app.services import chat_tool_service

    async def execute_tool(
        _db: object, _name: str, arguments: dict[str, Any], surface: str = "chat"
    ) -> dict[str, Any]:
        await asyncio.sleep(0.05)
        return {"echo": arguments.get("limit")}

    monkeypatch.setattr(chat_tool_service, "execute_tool", execute_tool)

    headers = await open_session(client)

    def call(call_id: int, limit: int) -> Any:
        return client.post(
            "/mcp",
            json={
                "jsonrpc": "2.0",
                "id": call_id,
                "method": "tools/call",
                "params": {"name": "list_strategies", "arguments": {"limit": limit}},
            },
            headers=headers,
        )

    first, second = await asyncio.gather(call(10, 1), call(11, 2))

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
```

- [ ] **Step 2: Run the tests and verify they fail**

```bash
docker compose exec backend pytest tests/test_mcp_api.py -v
```

Expected: the four new tests FAIL — `ping` is still advertised and `tools/call` returns `"pong"`.

- [ ] **Step 3: Replace the throwaway handlers**

In `backend/app/mcp/server.py`, delete the two placeholder handlers from Task 1 and replace them with the real ones. Add the imports at the top:

```python
import mcp.types as types
from mcp.shared.exceptions import McpError

from app.mcp import resources as mcp_resources
from app.mcp import tools as mcp_tools
```

Note the import path: `ErrorData` lives in `mcp.types`, but `McpError` does **not** — it is exported from `mcp.shared.exceptions`. `types.McpError` raises `AttributeError` on the first errored tool call.

Then:

```python
@server.list_tools()
async def list_tools() -> list[types.Tool]:
    return mcp_tools.list_mcp_tools()


@server.call_tool()
async def call_tool(name: str, arguments: dict[str, Any] | None) -> list[types.TextContent]:
    outcome = await mcp_tools.dispatch(name, arguments)
    if outcome.is_error:
        # The low-level server turns an exception into a result with isError set.
        raise McpError(
            types.ErrorData(code=types.INTERNAL_ERROR, message=outcome.content[0].text)
        )
    return outcome.content


@server.list_resources()
async def list_resources() -> list[types.Resource]:
    return await mcp_resources.list_resources()


@server.read_resource()
async def read_resource(uri: types.AnyUrl) -> str:
    return await mcp_resources.read_resource(str(uri))
```

**Verify the error-signalling mechanism against the installed SDK.** Some versions let a `call_tool` handler return `types.CallToolResult(content=..., isError=True)` directly, which is cleaner than raising. Check with:

```bash
docker compose exec backend python -c "import mcp.types as t; print(hasattr(t, 'CallToolResult'))"
docker compose exec backend python -c "from mcp.shared.exceptions import McpError; print(McpError)"
```

If `CallToolResult` is accepted as a return type by the installed `call_tool` decorator, return it instead of raising — that is cleaner than an exception. If the `McpError` import fails too, grep the installed package for it rather than guessing at a third location. Either way, the test asserting `isError` is what decides — make it pass, do not guess.

- [ ] **Step 4: Run the tests and verify they pass**

```bash
docker compose exec backend pytest tests/test_mcp_api.py -v
```

Expected: PASS, all six tests.

- [ ] **Step 5: Run the whole suite and the linter**

```bash
docker compose exec backend pytest tests engine/tests llm/tests
docker compose exec backend ruff check app engine llm tests
docker compose exec backend mypy app
```

Expected: all pass. Fix any mypy strict complaints in the new modules before committing.

- [ ] **Step 6: Commit**

```bash
git add backend/app/mcp/server.py backend/tests/test_mcp_api.py
git commit -m "serve real tools and resources over mcp

Replaces the throwaway ping tool with the tool adapter and rewind://
resources. Covers concurrent calls, since each opens its own session."
```

---

## Task 6: Documentation and real-client verification

The spec is explicit that passing tests do not mean this works. HTTP transport support varies by client, and none of the tests above exercise a real MCP client.

**Files:**
- Modify: `README.md`
- Modify: `docs/local-onboarding.md`

**Interfaces:**
- Consumes: a working `/mcp` endpoint (Task 5).
- Produces: nothing code-facing.

- [ ] **Step 1: Verify a real client connects**

With the stack running:

```bash
docker compose up -d
claude mcp add --transport http rewind http://localhost:8000/mcp
claude mcp list
```

Expected: `rewind` listed as connected. Then in a Claude Code session, confirm the tools appear and one actually runs — ask it to list datasets. **If this fails, the feature is not done**, regardless of the test suite. Record what happened.

- [ ] **Step 2: Add the README section**

Add after the existing `## Chat` section in `README.md`:

```markdown
## MCP

Rewind speaks the Model Context Protocol, so any MCP client can drive it directly — no
OpenAI key required, unlike the built-in chat page.

Connect from Claude Code with the stack running:

```bash
claude mcp add --transport http rewind http://localhost:8000/mcp
```

The client gets every tool from the chat table above, plus `delete_strategy`, which is
MCP-only: the web chat proposes deletion as an action you confirm in the UI, while MCP
clients confirm each call themselves.

Strategies, runs, and datasets are also exposed as resources, so a client can pull one into
context without spending a tool call:

| URI | Contents |
| --- | --- |
| `rewind://strategies` | All saved strategies |
| `rewind://strategy/{id}` | One strategy including its Python source |
| `rewind://runs` | Recent runs |
| `rewind://run/{id}` | Metrics, params, dataset provenance, execution config, trades |
| `rewind://datasets` | Registered datasets |
| `rewind://dataset/{id}` | One dataset with source, date range, row count, checksum |

The endpoint is unauthenticated, exactly like the REST API beside it. Both assume the stack
is bound to localhost.
```

- [ ] **Step 3: Add an onboarding step**

Add a short section to `docs/local-onboarding.md` after "## 6. Let Chat Do The Work", pointing at the README section and giving the same `claude mcp add` command.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/local-onboarding.md
git commit -m "document the mcp endpoint

Connection command, the MCP-only delete_strategy tool, the resource
table, and the unauthenticated-on-localhost posture."
```

---

## Self-Review

**Spec coverage.** Every section of the spec maps to a task: layout and mounting → Task 1; the governing constraint → enforced by the parity test in Task 2 and reasserted in Tasks 3 and 4; tool adapter, sessions, error shape → Task 3; `run_backtest` timeouts → no change needed, verified in the spec; resources → Task 4; `delete_strategy` and surface filtering → Task 2; security posture → documented in Task 6; testing → Tasks 2-5; documentation → Task 6. All three named risks are addressed: SDK mounting is Task 1's entire purpose, client transport is Task 6 Step 1, and concurrency is Task 5's fourth test.

**Naming consistency.** `tools_for` / `tool_names_for` / `MCP_ONLY_TOOLS` / `SURFACES` are used identically in Tasks 2, 3, and 5. `CallOutcome.content` / `.is_error` are consistent between Task 3's definition and Task 5's consumption. `parse_uri` / `list_resources` / `read_resource` / `InvalidResourceURI` / `ResourceNotFound` match between Task 4's definition and Task 5's wiring. `build_mcp_asgi_app` / `mcp_lifespan` / `SERVER_NAME` are stable from Task 1 through Task 5.

**Known soft spots, called out rather than papered over.** Three places depend on the installed SDK and instruct the implementer to verify rather than trust this plan: the `StreamableHTTPSessionManager` import and signatures (Task 1 Step 1), the `call_tool` error-signalling mechanism (Task 5 Step 3), and the `types.Resource` / `types.AnyUrl` constructor shapes (Task 4). Task 4 Step 4 also warns that `chat_context_service`'s payload builder names must be read from the module rather than assumed. These are deliberate: the spec named SDK drift as the primary risk, and a plan that pretended certainty here would be worse than one that says where to look.

**Four things this plan originally got wrong about the existing codebase**, now fixed and worth knowing about because each one fails in a way that points at the wrong culprit. The `client` fixture never ran the app's lifespan, so a correct mount still produced trap 1's error (Task 1, trap 4). `test_chat_tool_service.py:259` asserted `delete_strategy` was absent from the shared registry, which Task 2 deliberately changes (Task 2 Step 8). `dataset_payload` omitted the checksum three documents promised (Task 4 Step 3). And the run resource returned `run_payload`, which carries neither the trades nor the dataset it was advertised as carrying (Task 4 Step 4). Separately, `delete_strategy` has no FK cascade to lean on, so it raises an `IntegrityError` that `execute_tool` does not catch for any strategy that has been run (Task 2 Step 6) — the failure mode that would have shipped, since every test in Task 2 monkeypatches the real delete away.

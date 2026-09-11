# MCP Server Design

Date: 2026-09-09
Status: Approved, ready for implementation planning

## Goal

Expose Rewind's existing tool surface over the Model Context Protocol so the app can be
driven from any MCP client — Claude Code, Claude Desktop, Cursor — instead of only from
its own web chat page.

Two things fall out of this that are worth naming as goals in their own right:

1. **Rewind stops being OpenAI-locked for conversational use.** Today `POST /api/v1/chat`
   is the only conversational entry point and it requires `OPENAI_API_KEY`. An MCP client
   brings its own model, so the MCP path needs no OpenAI credentials at all.
2. **Rewind becomes composable.** An MCP client can combine Rewind's tools with everything
   else it has — file access, web search, a notebook — in one conversation.

## Non-goals

- Authentication. See "Security posture" below.
- MCP prompts. Tools and resources only; prompts can follow later.
- A stdio transport. The layout leaves room for one, but it is not built here.
- Any change to the web chat's behavior, beyond excluding one tool from its list.

## Background

`backend/app/services/chat_tool_service.py` already implements ten tools for the OpenAI
chat assistant:

| Tool | Kind |
| --- | --- |
| `list_strategies`, `get_strategy` | read |
| `list_runs`, `get_run`, `compare_runs` | read |
| `list_datasets` | read |
| `fetch_market_data` | write |
| `create_strategy`, `update_strategy_code` | write |
| `run_backtest` | write |

The module is unusually well suited to a second consumer:

- `TOOL_DEFINITIONS` holds JSON Schema parameter definitions. MCP's `inputSchema` uses the
  same JSON Schema; only the surrounding envelope differs.
- `execute_tool(db, name, arguments) -> dict` is a single async dispatch point that already
  normalizes every expected exception into `{"error": ...}`.
- `summarize_tool_result` is web-UI-specific and MCP does not need it.

`delete_strategy` is deliberately absent. The module docstring records why: the assistant
proposes a delete action that the user confirms in the UI, so the model never deletes
anything on its own.

## Design

### Layout

```text
backend/app/mcp/
  __init__.py
  server.py      Builds the MCP Server, registers handlers, exposes an ASGI app
  tools.py       Envelope adapter and dispatch into chat_tool_service.execute_tool
  resources.py   rewind:// URI scheme, list and read handlers
```

Mounted on the existing FastAPI app at `/mcp`. One new dependency — the official `mcp`
Python SDK — added to `backend/pyproject.toml`. No new container, no new environment
variable, no database migration.

### The governing constraint

**The MCP layer is an adapter, never a fork.** It holds no business logic. Every tool call
lands in the existing `execute_tool`. Every resource read reuses the existing
`chat_context_service` payload builders. If the two surfaces ever disagree about what a run
looks like, that is precisely the defect this constraint exists to prevent, and the parity
test below is what enforces it.

### Tool adapter

Envelope conversion is a pure function:

```text
{"type": "function", "function": {"name": N, "description": D, "parameters": P}}
    ->  Tool(name=N, description=D, inputSchema=P)
```

Two details are not obvious from that mapping.

**Database sessions.** MCP handlers do not run inside a FastAPI request, so
`Depends(get_db)` is unavailable. Each tool call opens its own `async_session()` and closes
it when the call ends — the same pattern `backend/worker.py` uses for queued jobs.

**Error shape.** `execute_tool` returns `{"error": ...}` rather than raising. That is right
for the chat loop, where the model needs to read the message and retry, but wrong for MCP:
a client should see a failed call, not a successful call whose payload happens to contain
an error string. The adapter sets `isError=True` on the tool result while still returning
the message text, so the model can still recover. This is the only intentional behavioral
difference between the two surfaces.

**Long-running calls.** `run_backtest` queues a job and waits for it. The wait is already
bounded by `settings.chat_tool_run_timeout_seconds`, and when the deadline passes the tool
returns the run id along with a `note` instructing the caller to poll `get_run`. That
behavior is already correct for MCP and needs no change.

### Resources

MCP resources are addressable objects a client can pull into context directly, without
spending a tool call. The scheme:

| URI | Contents |
| --- | --- |
| `rewind://strategies` | List of saved strategies |
| `rewind://strategy/{uuid}` | Full record including Python source |
| `rewind://runs` | Recent runs with status and headline metrics |
| `rewind://run/{uuid}` | Metrics, params, dataset provenance, execution config, trades |
| `rewind://datasets` | Registered datasets |
| `rewind://dataset/{uuid}` | One dataset with source, date range, row count, checksum |

`list_resources` returns the three collection URIs plus up to twenty recent concrete items
of each type, so individual strategies and runs appear in a client's resource picker rather
than having to be guessed at. `read_resource` parses the URI and delegates to the builders
that already exist: `chat_context_service.strategy_payload` for strategies,
`market_data_service.dataset_payload` for datasets, and — for a single run —
`chat_context_service.build_prompt_context` plus a dataset lookup, exactly as the chat
surface's own `get_run` handler does. `run_payload` alone is not enough there: it carries
the run's params and metrics but neither the trades nor the dataset this table promises, so
using it would ship a resource that silently under-delivers. The `rewind://runs` collection
does use `run_payload`, which is the right shape for a list. All resources use MIME type
`application/json`.

`market_data_service.dataset_payload` gains a `checksum` field, which it does not currently
return. The checksum is what `Run.dataset_version` pins for reproducibility, so a provenance
payload without it is the wrong payload; the field is additive and the chat surface simply
gains it too.

Malformed URIs, unknown schemes, unparseable UUIDs, and missing records each return a
distinct error rather than an empty document.

### delete_strategy

`delete_strategy` is added as an MCP tool. MCP clients supply their own per-call
confirmation — Claude Code prompts before every tool invocation — which provides the same
protection the UI confirm-action gives.

**It deletes less than its name suggests.** `runs.strategy_id` has no `ON DELETE CASCADE`
(`backend/migrations/versions/001_initial.py:28`) and there are no ORM relationships, so
Postgres refuses to delete any strategy that has ever been run. That refusal arrives as a
`sqlalchemy.exc.IntegrityError`, which is not in `execute_tool`'s `except` tuple and would
otherwise escape the adapter and break the MCP call rather than returning something the
model can act on. The handler catches it, rolls the session back, and returns a message
naming the reason. Adding a cascade is a schema decision with consequences for the REST
`DELETE` endpoint too, and belongs in its own spec — not smuggled in here.

`TOOL_DEFINITIONS` and `_HANDLERS` are shared with the OpenAI chat assistant, so adding the
tool naively would also hand it to the web chat, silently undoing the deliberate exception
described above and bypassing the UI confirmation flow.

To prevent that, tools are defined once and filtered per surface. The filter lives in
`chat_tool_service.py` alongside the registry it filters, not in the MCP adapter — the
registry is the thing that knows which surfaces exist, and putting the rule there means a
future third surface cannot silently inherit every tool by default:

```text
chat_tool_service.tools_for("mcp")   -> all 11 tools
chat_tool_service.tools_for("chat")  -> the 10 existing tools, excluding delete_strategy
```

`backend/app/api/v1/chat.py:309` switches from reading `TOOL_DEFINITIONS` directly to
calling `tools_for("chat")`, and `backend/tests/test_chat_tools_api.py:166`, which asserts
the chat turn is handed exactly `TOOL_DEFINITIONS`, moves with it.

Filtering at advertisement time is the primary control: a model cannot call a tool it was
never shown. But for a destructive operation that is a single prompt-injection away from
being attempted, one control is thin. So `execute_tool` also takes the surface and refuses
a name that surface does not advertise:

```text
execute_tool(db, name, arguments, surface="chat")  -> delete_strategy is rejected
execute_tool(db, name, arguments, surface="mcp")   -> delete_strategy runs
```

The parameter defaults to the most restrictive surface, so any future caller that forgets
to pass one gets the safe behavior rather than full access.

The web app's behavior is unchanged. `llm/prompts/system.txt` needs no edit, because the
chat assistant never sees the new tool.

### Security posture

`/mcp` adds no new exposure. The REST API on port 8000 is already unauthenticated and can
already create strategies, execute strategy code, fetch market data, and delete records.
The MCP endpoint sits behind the same localhost boundary and can do no more than the REST
API can.

Rewind has no user model, no auth, and no multi-tenancy anywhere — a grep for auth in
`backend/app` returns only `chat_session.py`. Adding authentication to the MCP endpoint
alone would be security theater while `/api/v1/*` stays open. If the stack is ever exposed
beyond localhost, that is a whole-application decision and belongs in its own spec.

Strategy code execution keeps its existing protections regardless of caller: AST validation
before save or queue, and execution in a worker subprocess under a timeout.

## Testing

| File | Covers |
| --- | --- |
| `backend/tests/test_mcp_tools.py` | All 11 tools convert; every `inputSchema` is a valid JSON Schema object; unknown tool name; `{"error": ...}` maps to `isError=True` |
| `backend/tests/test_mcp_resources.py` | URI parsing for valid, malformed, unknown-scheme and bad-UUID inputs; a read per resource type; missing-record behavior |
| `backend/tests/test_mcp_api.py` | End-to-end over the mounted ASGI app: `initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read` |

Two tests matter more than the others.

The **parity test** asserts that every name in the MCP tool list resolves to a handler in
`_HANDLERS`, and that the chat list is exactly the MCP list minus `delete_strategy`. It
catches drift between the two surfaces as tools are added later, and it is the mechanical
enforcement of the governing constraint.

The **surface-rejection test** asserts that `execute_tool(db, "delete_strategy", ...,
surface="chat")` refuses, that it succeeds under `surface="mcp"`, and that omitting the
argument entirely refuses. That last case is the one that matters: it proves the default is
safe rather than permissive.

## Documentation

`README.md` gains an MCP section covering:

- The connection command: `claude mcp add --transport http rewind http://localhost:8000/mcp`
- The resource URI table
- A pointer to the existing chat tool table, noting `delete_strategy` as MCP-only
- An explicit statement that the MCP path requires no `OPENAI_API_KEY`

## Risks

**SDK mounting pattern.** The `mcp` SDK's streamable-HTTP session manager requires a
lifespan-managed task group. `backend/app/main.py` already defines a `lifespan`, so there
is a hook to wire into, but that SDK API has changed across versions. The mounting code
must be written against the installed version and verified by a passing end-to-end test —
not reproduced from memory.

**Client transport support.** HTTP transport support varies across MCP clients and is newer
than stdio. Implementation is not complete until a real connection from Claude Code has
been verified against the running stack, not merely until the tests pass.

**Session lifetime under concurrency.** Opening a session per tool call is correct but
untested under concurrent calls from a single client. The end-to-end test should include
at least one concurrent pair.

## Out of scope, recorded for later

- A stdio entrypoint (`python -m app.mcp`) sharing the same adapter, for clients without
  HTTP transport support.
- MCP prompts: templates such as "review this run for overfitting" or "explain why these
  two runs diverged".
- Authentication, as part of a whole-application decision.

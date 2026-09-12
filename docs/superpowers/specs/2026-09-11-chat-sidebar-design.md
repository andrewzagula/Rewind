# Chat Sidebar Design

Date: 2026-09-11
Status: Approved in conversation, awaiting written-spec review

## Goal

Move Rewind's chat out of its own `/chat` page and into a sidebar that sits beside every page,
and let it see what you are looking at. Ask about a run while its price chart and fills are on
screen; move to another run and ask "why did this one do worse?" without naming it.

## Non-goals

- Changing what the assistant can do. Tools, actions, streaming, and the system prompt stay as
  they are.
- A full-page chat view. The sidebar is the only chat surface (decided: no "expand" mode).
- Resizing the sidebar, a keyboard shortcut, or per-page chat history.
- Teaching the assistant about `engine.indicators` (a separate, recorded follow-up).

## Background

- **Today's chat is one page.** `frontend/src/app/chat/page.tsx` is 1,256 lines: a conversation
  list on the left (open, delete, refresh, new chat), the messages with tool activity and
  action cards, and an input box. All of its logic lives in that one file.
- **Two pages link into it.** The run page's "Ask Rewind" and "Explain loss" and the compare
  page's "Ask Rewind" navigate to `/chat?context=run&run_id=...&prompt=...` and
  `/chat?context=compare&run_ids=...&prompt=...`
  (`frontend/src/app/runs/[id]/page.tsx:92-99`, `frontend/src/app/compare/compare-page-client.tsx:74`).
  The chat page then starts a new conversation and **pre-fills** the question; you press send.
- **Context travels with each message.** `ChatRequest.context` is sent per request
  (`backend/app/schemas/chat.py`). If a request carries context, it replaces the conversation's
  stored context; if it carries none, the stored one is reused
  (`backend/app/services/chat_service.py:50-66`, `backend/app/api/v1/chat.py:193-206`).
- **Only two context types exist:** a run and a comparison
  (`chat_context_service.normalize_context_selector`, `build_prompt_context`). Context reaches
  the model as structured JSON (`llm/context.py`), so new types need no prompt change.
- **A missing context object fails the request** today: `ChatContextNotFoundError` becomes an
  HTTP 404 (`backend/app/api/v1/chat.py:383`). Note it is raised *before* the `StreamingResponse`
  is constructed (`_preload_prompt_context`, called at `chat.py:193`), so turning it into a stream
  event means moving the lookup's failure into the generator, not swapping an exception handler.
- **The layout is a column** (`frontend/src/app/layout.tsx`): the nav, then the page. Next.js
  keeps the root layout mounted across navigation, which is what makes a persistent sidebar
  cheap.

## Design

### What you see

- **Toggle.** The nav's "Chat" link becomes a button that opens and closes the sidebar on any
  page. Open/closed is remembered in `localStorage` (`rewind.chat.open`), so it survives page
  changes and reloads.
- **Placement.** Docked on the right, 420px wide; the page content narrows to make room. Below
  the `lg` breakpoint (1024px) it overlays the page instead, with a close button.
- **Inside, top to bottom:**
  - A header with the conversation's title, a **conversation switcher** (a dropdown of past
    conversations, each deletable — replaces the old left column), and **New chat**.
  - The **context tag**: "This run", "3 runs compared", "Strategy: SMA Crossover",
    "Dataset: AAPL Daily", with an × to leave it off.
  - The messages, with tool activity and action cards, as today.
  - The input box.
- **Which conversation.** The sidebar reopens the last conversation you used
  (`localStorage`: `rewind.chat.sessionId`); New chat starts a fresh one.
- **`/chat` goes away as a page.** Visiting it opens the sidebar and redirects to `/runs`, so
  bookmarks land somewhere useful.
- **"Ask Rewind" / "Explain loss"** open the sidebar, **start a new conversation** (as today),
  and **send the question immediately** (a change from today's pre-fill). Their context is
  attached.
- **Actions keep navigating.** An action that changes pages still does (a finished backtest
  opens its run page); the sidebar stays open with the conversation beside the result.

### Page context

- **One hook.** Pages call `useChatContext(context)`:

  | Page | Context |
  | --- | --- |
  | `/runs/[id]` | `{ type: "run", run_id }` |
  | `/compare` | `{ type: "compare", run_ids }` |
  | `/strategies/[id]` | `{ type: "strategy", strategy_id }` |
  | `/datasets/[id]` | `{ type: "dataset", dataset_id }` |

  The hook registers the context on mount and clears it on unmount; every other page sends
  none, so the tag disappears.
- **Dismissing (×)** applies to the current page only. It resets whenever the page's context
  changes, so the next run shows its tag fresh.
- **Each message's context is authoritative.** The sidebar sends the current page's context
  (or none, if dismissed or absent) with every message, and the backend stores exactly that on
  the conversation — including clearing it. This replaces today's "no context means reuse the
  last one", which would otherwise leave the assistant looking at a run you left minutes ago.
  The only caller of the chat endpoint is this frontend, so nothing else depends on the old
  behavior.
- **New context types (backend):**
  - **Strategy:** `strategy_payload` (code, version, description, timestamps) plus headline
    metrics — `total_return`, `sharpe_ratio`, `max_drawdown`, `total_trades`, `win_rate` — and
    status of its **5 most recent runs** (`run_service.list_runs(db, strategy_id, limit=5)`, which
    returns `(runs, total)` — take the first element).
  - **Dataset:** `market_data_service.dataset_payload` (name, symbols, timeframe, range, row
    count, source, file path) plus a price summary over the full range: first and last close, highest
    and lowest close, and total return, computed from the bars `bars_service` already loads. If
    the Parquet file is missing, the payload is sent without the summary and a limitation note
    says why.
- **Missing context is not an error.** If the run, strategy, or dataset has been deleted, the
  message goes through without context, and the stream sends a new event,
  `{ "type": "context_unavailable", "error": "<why>" }`, before the reply. The tag shows
  "couldn't be loaded". Malformed context (bad type, bad UUID) is still a 400.

### Code organization

- **`app/layout.tsx`** wraps the app in `ChatProvider` and renders the nav, then a row: the page
  (`flex-1`, scrolls) and `ChatSidebar`.
- **`frontend/src/components/chat/`** takes over the 1,256-line page, split by responsibility:

  | File | Responsibility |
  | --- | --- |
  | `chat-provider.tsx` | Open/closed, current conversation id, page context, dismissed flag; `useChatContext()` for pages, `useChat()` for the sidebar and the ask buttons (`open`, `close`, `toggle`, `ask(prompt, context)`) |
  | `use-chat-session.ts` | Load conversations, load one, send and stream, delete — moved from the page |
  | `chat-actions.ts` | Parse and execute assistant actions — moved from the page |
  | `chat-sidebar.tsx` | The panel: header, switcher, tag, messages, input |
  | `conversation-switcher.tsx`, `message-list.tsx`, `action-card.tsx`, `composer.tsx` | The visible pieces, lifted from the page |

- **Moved, not redesigned** — behavior that must be identical afterwards: the generated-strategy
  draft handoff (`rewind.generatedStrategyDraft.v1` → `/strategies/new?draft=generated`),
  polling a queued backtest until it finishes, recording each action's outcome (completed /
  failed / cancelled), and the delete-strategy confirmation text.
- **Other edits:** `components/nav.tsx` (toggle button); `app/runs/[id]/page.tsx` and
  `app/compare/compare-page-client.tsx` (buttons call `ask(...)`, pages call `useChatContext` —
  note `compare/page.tsx` is only a server-side `Suspense` wrapper); the strategy and dataset
  detail pages (`useChatContext`); `app/chat/page.tsx` becomes the redirect, dropping the
  `Suspense` wrapper and `ChatPageSkeleton` that exist only to satisfy `useSearchParams`; `lib/types.ts` gains the two
  context types and the `context_unavailable` stream event.
- **Backend:** `chat_context_service` (two new types in `normalize_context_selector` and
  `build_prompt_context`), `chat_service.get_or_create_session` (store the request's context,
  even empty), `api/v1/chat.py` (context-per-message, and `context_unavailable` instead of 404).
  `schemas/chat.py` (two new context models joining `ChatContextSelector`, and
  `context_unavailable` added to the closed `ChatStreamEventType` literal), and
  `core/config.py` + `llm/client.py` (see "Live model" below).
  No migration: `chat_sessions.context` is already JSONB.

## Error handling

| Case | Behavior |
| --- | --- |
| Page's run/strategy/dataset deleted | Message sent without context; `context_unavailable` event; tag shows "couldn't be loaded" |
| Dataset file missing | Dataset context sent without price summary, with a limitation note |
| Malformed context | 400, shown in the sidebar as today's errors are |
| Stored conversation id no longer exists | Sidebar falls back to a new conversation and forgets the stale id |
| Streaming reply while you navigate | Keeps streaming; the sidebar lives in the layout |
| No OpenAI key | Today's error, shown in the sidebar |

## Testing

- **Backend (TDD, in Docker, alongside the existing 217 tests):** strategy context includes code
  and up to 5 recent runs with headline metrics; dataset context includes the price summary, and
  omits it with a note when the file is missing; an empty-context message clears the
  conversation's stored context; a deleted object yields `context_unavailable` and still
  replies (scripted LLM, as `test_chat_tools_api.py` does); malformed new-type context is a 400.
- **Frontend (no test runner, as before):** `tsc --noEmit`, eslint on touched files, a production
  build, then a browser checklist:
  1. Toggle opens and closes; state survives navigation and reload.
  2. **A streaming reply keeps streaming while you navigate to another page.**
  3. The correct tag on each of the four page types; × is per page; other pages show none.
  4. "Ask Rewind" / "Explain loss" open the sidebar, start a new conversation, and send.
  5. Action cards work; a finished backtest opens its run page with the sidebar still showing
     the conversation.
  6. Overlay below 1024px.
  7. `/chat` redirects to `/runs` with the sidebar open.
  8. Switching and deleting past conversations.
- **Live model.** `.env` still has the placeholder `OPENAI_API_KEY`, and today there is no way
  to point the running app at anything else: `_get_llm_client` requires a key and
  `LLMClient.__init__` constructs `AsyncOpenAI(api_key=...)` with no base URL. Checklist items 2
  (streaming across navigation) and 5 (action cards) cannot be exercised without a replying
  assistant, and item 5 is what covers the biggest risk in this change. So: add
  `openai_base_url: str = ""` to `core/config.py`, pass it to `AsyncOpenAI` when set, and run the
  checklist against a small OpenAI-compatible stub server in the scratchpad that streams a
  scripted reply. The setting is useful beyond this (any OpenAI-compatible endpoint); the stub is
  not committed. The checklist is then repeated against the real model once the user adds a key.

## Risks

- **The move is the risk, not the new code.** The page's action execution, polling, and audit
  logic is intricate. It is moved into hooks unchanged and exercised end to end by checklist item
  5; anything rewritten instead of moved is a review finding.
- **Hot reload does not work in the Docker-on-Windows dev setup** (host edits are not seen until
  the frontend container restarts). Verification restarts it before checking.
- **Width.** 420px leaves pages narrower on 13" laptops; the `lg` overlay breakpoint covers small
  screens, and the chart already follows its container.

## Out of scope, recorded for later

- Telling the assistant about `engine.indicators` so generated strategies stop hand-rolling
  averages.
- A resizable sidebar and a keyboard shortcut.
- Context for pages not listed here (runs list, strategies list, datasets list, home).

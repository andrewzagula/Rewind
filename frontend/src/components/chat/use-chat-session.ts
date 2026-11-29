"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  GENERATED_STRATEGY_DRAFT_KEY,
  RUN_POLL_INTERVAL_MS,
  TERMINAL_RUN_STATUSES,
  isApplyCodePayload,
  isCompareRunsPayload,
  isCreateStrategyAndRunPayload,
  isDeleteStrategyPayload,
  isRunBacktestPayload,
  tempMessage,
  wait,
} from "@/components/chat/chat-actions";
import type { ActionProgress, ExecutedAction } from "@/components/chat/chat-actions";
import { apiEventStream, apiFetch } from "@/lib/api";
import type {
  ChatAction,
  ChatActionAuditRequest,
  ChatContext,
  ChatMessage,
  ChatRequest,
  ChatSession,
  ChatSessionListResponse,
  ChatSessionSummary,
  ChatStreamEvent,
  ChatToolActivity,
  GeneratedStrategyDraft,
  GeneratedStrategyMetadata,
  Run,
  Strategy,
} from "@/lib/types";

/** Everything the chat surface needs: conversations, streaming, and action execution. */
export function useChatSession() {
  const router = useRouter();
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [contextError, setContextError] = useState("");
  const [streamingText, setStreamingText] = useState("");
  const [streamingTools, setStreamingTools] = useState<ChatToolActivity[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [actionBusyKey, setActionBusyKey] = useState<string | null>(null);
  const [actionProgress, setActionProgress] = useState<Record<string, ActionProgress>>({});
  const [error, setError] = useState("");

  useEffect(() => {
    void loadSessions();
  }, []);

  async function loadSessions() {
    setLoadingSessions(true);
    try {
      const res = await apiFetch<ChatSessionListResponse>("/api/v1/chat/sessions");
      setSessions(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load sessions");
    } finally {
      setLoadingSessions(false);
    }
  }

  async function loadSession(sessionId: string): Promise<boolean> {
    setLoadingMessages(true);
    setError("");
    try {
      const session = await apiFetch<ChatSession>(`/api/v1/chat/sessions/${sessionId}`);
      setSelectedSessionId(session.id);
      setMessages(session.messages);
      setContextError("");
      setStreamingText("");
      setActionProgress({});
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load session");
      return false;
    } finally {
      setLoadingMessages(false);
    }
  }

  // The sidebar clears the conversation without touching the URL, unlike the old page.
  function newSession(): void {
    setSelectedSessionId(null);
    setMessages([]);
    setContextError("");
    setStreamingText("");
    setActionProgress({});
    setError("");
  }

  async function deleteSession(sessionId: string) {
    setError("");
    try {
      await apiFetch<void>(`/api/v1/chat/sessions/${sessionId}`, { method: "DELETE" });
      if (selectedSessionId === sessionId) {
        setSelectedSessionId(null);
        setMessages([]);
        setStreamingText("");
      }
      await loadSessions();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete session");
    }
  }

  /**
   * `fresh` starts a new conversation. It has to be an argument rather than a preceding
   * newSession() call: this closure was created before that state update applies, so it
   * would still see, and post to, the conversation that was open.
   */
  async function send(
    text: string,
    context: ChatContext | null,
    options: { fresh?: boolean } = {}
  ): Promise<void> {
    if (!text || sending) return;

    const targetSessionId = options.fresh ? null : selectedSessionId;
    setError("");
    setSending(true);
    setStreamingText("");
    setStreamingTools([]);
    setMessages((current) => [...current, tempMessage(text, targetSessionId)]);

    let activeSessionId = targetSessionId;
    let streamError = "";
    const body: ChatRequest = {
      session_id: targetSessionId,
      message: text,
      // Always sent, empty included: the backend treats each message's context as
      // authoritative, so omitting it would leave a stale one attached.
      context: context ?? {},
    };

    try {
      for await (const streamEvent of apiEventStream<ChatStreamEvent>("/api/v1/chat", body)) {
        if (streamEvent.type === "session") {
          activeSessionId = streamEvent.session.id;
          setSelectedSessionId(streamEvent.session.id);
          setSessions((current) => {
            const withoutCurrent = current.filter((item) => item.id !== streamEvent.session.id);
            return [streamEvent.session, ...withoutCurrent];
          });
        } else if (streamEvent.type === "chunk") {
          setStreamingText((current) => current + streamEvent.content);
        } else if (streamEvent.type === "tool_call") {
          const started = streamEvent.tool;
          setStreamingTools((current) => [...current.filter((item) => item.id !== started.id), started]);
        } else if (streamEvent.type === "tool_result") {
          const finished = streamEvent.tool;
          setStreamingTools((current) =>
            current.some((item) => item.id === finished.id)
              ? current.map((item) => (item.id === finished.id ? finished : item))
              : [...current, finished]
          );
        } else if (streamEvent.type === "context_unavailable") {
          setContextError(streamEvent.error || "That context couldn't be loaded.");
        } else if (streamEvent.type === "error") {
          streamError = streamEvent.error || "Assistant failed to respond";
          setError(streamError);
        }
      }

      if (activeSessionId) {
        await loadSession(activeSessionId);
      }
      await loadSessions();
      if (streamError) setError(streamError);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message");
    } finally {
      setSending(false);
      setStreamingText("");
      setStreamingTools([]);
    }
  }

  function useGeneratedStrategy(message: ChatMessage, generated: GeneratedStrategyMetadata) {
    const draft: GeneratedStrategyDraft = {
      code: generated.code,
      className: generated.class_name ?? null,
      sourceMessageId: message.id,
      createdAt: new Date().toISOString(),
    };

    try {
      sessionStorage.setItem(GENERATED_STRATEGY_DRAFT_KEY, JSON.stringify(draft));
      router.push("/strategies/new?draft=generated");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to prepare generated strategy draft");
    }
  }

  function replaceMessage(updatedMessage: ChatMessage) {
    setMessages((current) =>
      current.map((message) => (message.id === updatedMessage.id ? updatedMessage : message))
    );
  }

  async function recordActionAudit(
    message: ChatMessage,
    action: ChatAction,
    body: ChatActionAuditRequest
  ): Promise<ChatMessage> {
    const updatedMessage = await apiFetch<ChatMessage>(
      `/api/v1/chat/messages/${message.id}/actions/${action.id}`,
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    );
    replaceMessage(updatedMessage);
    await loadSessions();
    return updatedMessage;
  }

  function setActionProgressForKey(key: string, progress: ActionProgress) {
    setActionProgress((current) => ({ ...current, [key]: progress }));
  }

  async function pollRunToTerminal(run: Run, key: string): Promise<Run> {
    let currentRun = run;
    setActionProgressForKey(key, {
      status: currentRun.status,
      detail: `Run ${currentRun.id.slice(0, 8)}... is ${currentRun.status}.`,
      href: `/runs/${currentRun.id}`,
    });

    while (!TERMINAL_RUN_STATUSES.has(currentRun.status)) {
      await wait(RUN_POLL_INTERVAL_MS);
      currentRun = await apiFetch<Run>(`/api/v1/runs/${currentRun.id}`);
      setActionProgressForKey(key, {
        status: currentRun.status,
        detail: `Run ${currentRun.id.slice(0, 8)}... is ${currentRun.status}.`,
        href: `/runs/${currentRun.id}`,
      });
    }

    return currentRun;
  }

  async function executeAction(action: ChatAction, key: string): Promise<ExecutedAction> {
    if (action.type === "apply_code") {
      if (!isApplyCodePayload(action.payload)) {
        throw new Error("Apply-code action payload is invalid.");
      }
      setActionProgressForKey(key, {
        status: "running",
        detail: `Updating strategy ${action.payload.strategy_id.slice(0, 8)}...`,
      });
      const strategy = await apiFetch<Strategy>(
        `/api/v1/strategies/${action.payload.strategy_id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ code: action.payload.code }),
        }
      );
      return {
        result: {
          strategy_id: strategy.id,
          strategy_version: strategy.version,
          class_name: action.payload.class_name ?? null,
        },
      };
    }

    if (action.type === "run_backtest") {
      if (!isRunBacktestPayload(action.payload)) {
        throw new Error("Run-backtest action payload is invalid.");
      }
      setActionProgressForKey(key, {
        status: "creating",
        detail: `Submitting backtest for strategy ${action.payload.strategy_id.slice(0, 8)}...`,
      });
      const run = await apiFetch<Run>("/api/v1/runs", {
        method: "POST",
        body: JSON.stringify({
          strategy_id: action.payload.strategy_id,
          params: action.payload.params,
        }),
      });
      return {
        result: {
          run_id: run.id,
          strategy_id: run.strategy_id,
          status: run.status,
        },
        href: `/runs/${run.id}`,
      };
    }

    if (action.type === "create_strategy_and_run") {
      if (!isCreateStrategyAndRunPayload(action.payload)) {
        throw new Error("Create-strategy-and-run action payload is invalid.");
      }
      setActionProgressForKey(key, {
        status: "creating",
        detail: `Creating strategy "${action.payload.name}".`,
      });
      const strategy = await apiFetch<Strategy>("/api/v1/strategies", {
        method: "POST",
        body: JSON.stringify({
          name: action.payload.name,
          description: action.payload.description,
          code: action.payload.code,
        }),
      });
      setActionProgressForKey(key, {
        status: "creating",
        detail: `Submitting backtest for "${action.payload.name}".`,
      });
      const run = await apiFetch<Run>("/api/v1/runs", {
        method: "POST",
        body: JSON.stringify({
          strategy_id: strategy.id,
          params: action.payload.params,
        }),
      });
      const finalRun = await pollRunToTerminal(run, key);

      return {
        result: {
          strategy_id: strategy.id,
          strategy_version: strategy.version,
          run_id: finalRun.id,
          status: finalRun.status,
          metrics: finalRun.metrics,
          error: finalRun.error ?? "",
          completed_at: finalRun.completed_at ?? new Date().toISOString(),
          class_name: action.payload.class_name ?? null,
        },
        href: `/runs/${finalRun.id}`,
        navigate: false,
        auditStatus: finalRun.status === "failed" ? "failed" : "completed",
        error: finalRun.status === "failed" ? finalRun.error ?? "Backtest failed." : "",
      };
    }

    if (action.type === "delete_strategy") {
      if (!isDeleteStrategyPayload(action.payload)) {
        throw new Error("Delete-strategy action payload is invalid.");
      }
      setActionProgressForKey(key, {
        status: "running",
        detail: `Deleting strategy ${action.payload.strategy_id.slice(0, 8)}...`,
      });
      await apiFetch<void>(`/api/v1/strategies/${action.payload.strategy_id}`, {
        method: "DELETE",
      });
      return {
        result: {
          strategy_id: action.payload.strategy_id,
          strategy_name: action.payload.strategy_name ?? null,
          deleted: true,
        },
        href: "/strategies",
        navigate: false,
      };
    }

    if (action.type === "compare_runs") {
      if (!isCompareRunsPayload(action.payload)) {
        throw new Error("Compare-runs action payload is invalid.");
      }
      setActionProgressForKey(key, {
        status: "running",
        detail: `Preparing comparison for ${action.payload.run_ids.length} runs.`,
      });
      return {
        result: { run_ids: action.payload.run_ids },
        href: `/compare?runs=${encodeURIComponent(action.payload.run_ids.join(","))}`,
      };
    }

    throw new Error("Unsupported chat action.");
  }

  async function confirmAction(message: ChatMessage, action: ChatAction) {
    const key = `${message.id}:${action.id}`;
    if (actionBusyKey) return;

    setActionBusyKey(key);
    setError("");

    let execution: ExecutedAction;
    try {
      execution = await executeAction(action, key);
    } catch (err) {
      const actionError = err instanceof Error ? err.message : "Action failed.";
      try {
        await recordActionAudit(message, action, {
          status: "failed",
          result: {},
          error: actionError,
        });
      } catch {
        // Keep the execution error visible if audit recording also fails.
      }
      setActionBusyKey(null);
      setActionProgress((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      setError(actionError);
      return;
    }

    try {
      setActionProgressForKey(key, {
        status: "recording",
        detail: "Recording action result in chat history.",
        href: execution.href,
      });
      await recordActionAudit(message, action, {
        status: execution.auditStatus ?? "completed",
        result: execution.result,
        error: execution.error ?? "",
      });
      if (execution.href && execution.navigate !== false) router.push(execution.href);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action completed but audit failed.");
    } finally {
      setActionBusyKey(null);
      setActionProgress((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }

  async function cancelAction(message: ChatMessage, action: ChatAction) {
    const key = `${message.id}:${action.id}`;
    if (actionBusyKey) return;

    setActionBusyKey(key);
    setError("");
    try {
      setActionProgressForKey(key, {
        status: "recording",
        detail: "Recording cancellation in chat history.",
      });
      await recordActionAudit(message, action, { status: "cancelled", result: {} });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel action.");
    } finally {
      setActionBusyKey(null);
      setActionProgress((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }

  return {
    sessions,
    selectedSessionId,
    messages,
    contextError,
    streamingText,
    streamingTools,
    loadingSessions,
    loadingMessages,
    sending,
    actionBusyKey,
    actionProgress,
    error,
    setError,
    loadSessions,
    loadSession,
    deleteSession,
    newSession,
    send,
    confirmAction,
    cancelAction,
    useGeneratedStrategy,
  };
}

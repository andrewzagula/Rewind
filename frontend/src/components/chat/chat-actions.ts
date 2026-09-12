import type {
  ApplyCodeActionPayload,
  ChatAction,
  ChatActionAuditRequest,
  ChatContext,
  ChatMessage,
  ChatSessionSummary,
  ChatToolActivity,
  CompareRunsActionPayload,
  CreateStrategyAndRunActionPayload,
  DeleteStrategyActionPayload,
  GeneratedStrategyMetadata,
  Run,
  RunBacktestActionPayload,
} from "@/lib/types";

export const GENERATED_STRATEGY_DRAFT_KEY = "rewind.generatedStrategyDraft.v1";
export const ACTION_BLOCK_RE = /```rewind-action\s*[\r\n][\s\S]*?```/gi;
export const RUN_POLL_INTERVAL_MS = 3000;
export const TERMINAL_RUN_STATUSES = new Set<Run["status"]>(["completed", "failed"]);

export interface ActionProgress {
  status: "creating" | "recording" | Run["status"];
  detail: string;
  href?: string;
}

export interface ExecutedAction {
  result: Record<string, unknown>;
  href?: string;
  navigate?: boolean;
  auditStatus?: ChatActionAuditRequest["status"];
  error?: string;
}

export function formatDateTime(value?: string | null): string {
  return value ? new Date(value).toLocaleString() : "-";
}

export function sessionLabel(session: ChatSessionSummary): string {
  const context = getChatContext(session.context);
  const label = contextLabel(context);
  if (label) return label;
  return `Session ${session.id.slice(0, 8)}...`;
}

export function getChatContext(context: ChatSessionSummary["context"] | null | undefined): ChatContext | null {
  if (!context || typeof context !== "object") return null;
  const record = context as Record<string, unknown>;

  if (record.type === "run" && typeof record.run_id === "string") {
    return { type: "run", run_id: record.run_id };
  }

  if (record.type === "strategy" && typeof record.strategy_id === "string") {
    return { type: "strategy", strategy_id: record.strategy_id };
  }

  if (record.type === "dataset" && typeof record.dataset_id === "string") {
    return { type: "dataset", dataset_id: record.dataset_id };
  }

  const runIds = record.run_ids;
  if (
    record.type === "compare" &&
    Array.isArray(runIds) &&
    runIds.every((runId) => typeof runId === "string")
  ) {
    return { type: "compare", run_ids: runIds as string[] };
  }

  return null;
}

export function contextLabel(context: ChatContext | null): string {
  if (!context) return "";
  if (context.type === "run") return `Run ${context.run_id.slice(0, 8)}...`;
  if (context.type === "strategy") return `Strategy ${context.strategy_id.slice(0, 8)}...`;
  if (context.type === "dataset") return `Dataset ${context.dataset_id.slice(0, 8)}...`;
  return `Compare ${context.run_ids.length} runs`;
}

export function tempMessage(content: string, sessionId: string | null): ChatMessage {
  return {
    id: `temp-${Date.now()}`,
    session_id: sessionId ?? "pending",
    role: "user",
    content,
    linked_run_id: null,
    metadata: {},
    ordering: 0,
    created_at: new Date().toISOString(),
  };
}

export function getGeneratedStrategyMetadata(message: ChatMessage): GeneratedStrategyMetadata | null {
  const generated = message.metadata.generated_strategy;
  if (!generated || typeof generated !== "object") return null;
  if (typeof generated.code !== "string" || typeof generated.valid !== "boolean") return null;
  if (!Array.isArray(generated.errors)) return null;

  return {
    code: generated.code,
    valid: generated.valid,
    class_name: typeof generated.class_name === "string" ? generated.class_name : null,
    errors: generated.errors.filter((error): error is string => typeof error === "string"),
  };
}

export function stripActionBlocks(content: string): string {
  return content.replace(ACTION_BLOCK_RE, "").trim();
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isChatActionStatus(value: unknown): value is ChatAction["status"] {
  return (
    value === "proposed" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled"
  );
}

export function getAssistantActions(message: ChatMessage): ChatAction[] {
  const actions = message.metadata.assistant_actions;
  if (!Array.isArray(actions)) return [];

  return actions.filter((action): action is ChatAction => {
    if (!isRecord(action) || !isRecord(action.payload)) return false;
    return (
      typeof action.id === "string" &&
      (action.type === "apply_code" ||
        action.type === "run_backtest" ||
        action.type === "compare_runs" ||
        action.type === "create_strategy_and_run" ||
        action.type === "delete_strategy") &&
      typeof action.label === "string" &&
      isChatActionStatus(action.status)
    );
  });
}

export function isChatToolStatus(value: unknown): value is ChatToolActivity["status"] {
  return value === "running" || value === "completed" || value === "failed";
}

export function getToolActivity(message: ChatMessage): ChatToolActivity[] {
  const activity = message.metadata.tool_activity;
  if (!Array.isArray(activity)) return [];

  return activity.filter((item): item is ChatToolActivity => {
    if (!isRecord(item)) return false;
    return (
      typeof item.id === "string" &&
      typeof item.name === "string" &&
      isRecord(item.arguments) &&
      isChatToolStatus(item.status)
    );
  });
}

export function isDeleteStrategyPayload(
  payload: ChatAction["payload"]
): payload is DeleteStrategyActionPayload {
  return isRecord(payload) && typeof payload.strategy_id === "string";
}

export function isApplyCodePayload(payload: ChatAction["payload"]): payload is ApplyCodeActionPayload {
  return (
    isRecord(payload) &&
    typeof payload.strategy_id === "string" &&
    typeof payload.code === "string"
  );
}

export function isRunBacktestPayload(
  payload: ChatAction["payload"]
): payload is RunBacktestActionPayload {
  return (
    isRecord(payload) &&
    typeof payload.strategy_id === "string" &&
    isRecord(payload.params)
  );
}

export function isCompareRunsPayload(payload: ChatAction["payload"]): payload is CompareRunsActionPayload {
  return (
    isRecord(payload) &&
    Array.isArray(payload.run_ids) &&
    payload.run_ids.every((runId) => typeof runId === "string")
  );
}

export function isCreateStrategyAndRunPayload(
  payload: ChatAction["payload"]
): payload is CreateStrategyAndRunActionPayload {
  return (
    isRecord(payload) &&
    typeof payload.name === "string" &&
    typeof payload.description === "string" &&
    typeof payload.code === "string" &&
    isRecord(payload.params)
  );
}

export function actionSummary(action: ChatAction): string {
  if (action.type === "apply_code" && isApplyCodePayload(action.payload)) {
    const className = action.payload.class_name ? ` (${action.payload.class_name})` : "";
    return `Update strategy ${action.payload.strategy_id.slice(0, 8)}...${className}`;
  }

  if (action.type === "run_backtest" && isRunBacktestPayload(action.payload)) {
    const params = Object.keys(action.payload.params).length
      ? JSON.stringify(action.payload.params)
      : "{}";
    return `Start run for strategy ${action.payload.strategy_id.slice(0, 8)}... with ${params}`;
  }

  if (action.type === "compare_runs" && isCompareRunsPayload(action.payload)) {
    return `Open comparison for ${action.payload.run_ids.length} runs`;
  }

  if (action.type === "create_strategy_and_run" && isCreateStrategyAndRunPayload(action.payload)) {
    const params = Object.keys(action.payload.params).length
      ? JSON.stringify(action.payload.params)
      : "{}";
    const className = action.payload.class_name ? ` (${action.payload.class_name})` : "";
    return `Create "${action.payload.name}"${className} and run with ${params}`;
  }

  if (action.type === "delete_strategy" && isDeleteStrategyPayload(action.payload)) {
    const name = action.payload.strategy_name ? ` "${action.payload.strategy_name}"` : "";
    return `Permanently delete strategy${name} ${action.payload.strategy_id.slice(0, 8)}... and all of its backtest runs and trades. This cannot be undone.`;
  }

  return "Action payload is invalid";
}

export function actionStatusClass(status: ChatAction["status"] | ActionProgress["status"]): string {
  if (status === "completed") return "border-green-800 bg-green-950/30 text-green-300";
  if (status === "failed") return "border-red-800 bg-red-950/30 text-red-300";
  if (status === "cancelled") return "border-zinc-700 bg-zinc-900 text-zinc-400";
  if (status === "recording") return "border-cyan-800 bg-cyan-950/30 text-cyan-300";
  if (status === "running") return "border-amber-800 bg-amber-950/30 text-amber-300";
  if (status === "creating" || status === "pending") {
    return "border-blue-800 bg-blue-950/30 text-blue-300";
  }
  return "border-blue-800 bg-blue-950/30 text-blue-300";
}

export function actionResultText(action: ChatAction): string {
  if (action.error) return action.error;
  if (!action.result || Object.keys(action.result).length === 0) return "";

  if (typeof action.result.run_id === "string") {
    const status =
      typeof action.result.status === "string" ? ` ${action.result.status}` : "";
    const metrics = isRecord(action.result.metrics) ? metricSummary(action.result.metrics) : "";
    return `Run ${action.result.run_id.slice(0, 8)}...${status}.${metrics ? ` ${metrics}` : ""}`;
  }
  if (typeof action.result.strategy_version === "number") {
    return `Strategy updated to v${action.result.strategy_version}.`;
  }
  if (action.result.deleted === true) {
    return "Strategy deleted.";
  }
  if (Array.isArray(action.result.run_ids)) {
    return `Comparison opened for ${action.result.run_ids.length} runs.`;
  }

  return JSON.stringify(action.result);
}

export function metricSummary(metrics: Record<string, unknown>): string {
  const parts: string[] = [];
  const totalReturn = formatMetric(metrics.total_return, "percent");
  const sharpe = formatMetric(metrics.sharpe_ratio, "decimal");
  const maxDrawdown = formatMetric(metrics.max_drawdown, "percent");
  const totalTrades = formatMetric(metrics.total_trades, "integer");

  if (totalReturn) parts.push(`Return ${totalReturn}`);
  if (sharpe) parts.push(`Sharpe ${sharpe}`);
  if (maxDrawdown) parts.push(`Max DD ${maxDrawdown}`);
  if (totalTrades) parts.push(`${totalTrades} trades`);

  return parts.join(", ");
}

export function formatMetric(value: unknown, kind: "decimal" | "integer" | "percent"): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  if (kind === "integer") return String(Math.round(value));
  if (kind === "percent") return `${(value * 100).toFixed(2)}%`;
  return value.toFixed(2);
}

export function actionRunHref(action: ChatAction): string {
  return typeof action.result?.run_id === "string" ? `/runs/${action.result.run_id}` : "";
}

export function toolLabel(name: string): string {
  const labels: Record<string, string> = {
    list_strategies: "Listing strategies",
    get_strategy: "Reading strategy",
    list_runs: "Listing runs",
    get_run: "Reading run results",
    compare_runs: "Comparing runs",
    list_datasets: "Listing datasets",
    fetch_market_data: "Fetching market data",
    create_strategy: "Creating strategy",
    update_strategy_code: "Updating strategy code",
    run_backtest: "Running backtest",
  };
  return labels[name] ?? name.replace(/_/g, " ");
}

export function toolArgumentsText(activity: ChatToolActivity): string {
  const entries = Object.entries(activity.arguments).filter(([key]) => key !== "code");
  if (Object.prototype.hasOwnProperty.call(activity.arguments, "code")) {
    entries.push(["code", "<python source>"]);
  }
  if (entries.length === 0) return "";
  return entries
    .map(([key, value]) => {
      const rendered = typeof value === "string" ? value : JSON.stringify(value);
      const short = rendered.length > 48 ? `${rendered.slice(0, 45)}...` : rendered;
      return `${key}=${short}`;
    })
    .join(", ");
}

export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

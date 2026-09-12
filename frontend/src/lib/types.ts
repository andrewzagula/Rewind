export interface Strategy {
  id: string;
  name: string;
  description: string;
  code: string;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface ListResponse<T> {
  items: T[];
  total: number;
}

export interface Run {
  id: string;
  strategy_id: string;
  dataset_id?: string | null;
  dataset_version: string;
  params: Record<string, unknown>;
  metrics: RunMetrics;
  artifacts: Record<string, unknown>;
  status: "pending" | "running" | "completed" | "failed";
  error?: string;
  started_at?: string;
  completed_at?: string;
  created_at: string;
}

export interface RunMetrics {
  total_return: number;
  annualized_return: number;
  sharpe_ratio: number;
  sortino_ratio: number;
  max_drawdown: number;
  calmar_ratio: number;
  volatility_annual: number;
  total_trades: number;
  win_rate: number;
  profit_factor: number;
  avg_trade_pnl: number;
  avg_win: number;
  avg_loss: number;
  total_fees?: number;
  total_slippage_cost?: number;
  partial_fills?: number;
  rejected_orders?: number;
}

export type ExecutionPreset = "realistic" | "ideal" | "custom";
export type FillMode = "next_open" | "close";

export interface ExecutionSettings {
  preset?: ExecutionPreset;
  fill_mode?: FillMode;
  slippage_pct?: number;
  commission_per_trade?: number;
  commission_per_share?: number;
  commission_min?: number;
  sec_fee_rate?: number;
  finra_taf_per_share?: number;
  finra_taf_max?: number;
  enforce_cash?: boolean;
  allow_partial_fills?: boolean;
  allow_short?: boolean;
}

export interface RejectedOrder {
  symbol: string;
  side: "buy" | "sell";
  quantity: number;
  timestamp: string;
  reason: string;
  strategy_reason?: string;
}

export interface CompareEquityPoint {
  index: number;
  timestamp: string;
  value: number;
}

export interface ComparedRun {
  id: string;
  strategy_id: string;
  status: Run["status"];
  params: Record<string, unknown>;
  metrics: Partial<RunMetrics> & Record<string, unknown>;
  error?: string | null;
  created_at: string;
  completed_at?: string | null;
  equity_points: CompareEquityPoint[];
}

export interface MetricDelta {
  key: string;
  base: number | null;
  values: Array<number | null>;
  deltas: Array<number | null>;
}

export interface CompareResponse {
  runs: ComparedRun[];
  metric_deltas: MetricDelta[];
}

export interface Trade {
  id: string;
  run_id: string;
  symbol: string;
  side: "buy" | "sell";
  quantity: number;
  price: number;
  timestamp: string;
  pnl: number;
  fees: number;
}

export type ChatRole = "user" | "assistant" | "system";

export type ChatContext =
  | { type: "run"; run_id: string }
  | { type: "compare"; run_ids: string[] }
  | { type: "strategy"; strategy_id: string }
  | { type: "dataset"; dataset_id: string };

export interface GeneratedStrategyMetadata {
  code: string;
  valid: boolean;
  class_name?: string | null;
  errors: string[];
}

export interface GeneratedStrategyDraft {
  code: string;
  className: string | null;
  sourceMessageId: string;
  createdAt: string;
}

export type ChatActionType =
  | "apply_code"
  | "run_backtest"
  | "compare_runs"
  | "create_strategy_and_run"
  | "delete_strategy";
export type ChatActionStatus = "proposed" | "completed" | "failed" | "cancelled";
export type ChatActionAuditStatus = Exclude<ChatActionStatus, "proposed">;

export interface ApplyCodeActionPayload {
  strategy_id: string;
  code: string;
  class_name?: string | null;
}

export interface RunBacktestActionPayload {
  strategy_id: string;
  params: Record<string, unknown>;
}

export interface CompareRunsActionPayload {
  run_ids: string[];
}

export interface CreateStrategyAndRunActionPayload {
  name: string;
  description: string;
  code: string;
  class_name?: string | null;
  params: Record<string, unknown>;
}

export interface DeleteStrategyActionPayload {
  strategy_id: string;
  strategy_name?: string | null;
}

export type ChatActionPayload =
  | ApplyCodeActionPayload
  | RunBacktestActionPayload
  | CompareRunsActionPayload
  | CreateStrategyAndRunActionPayload
  | DeleteStrategyActionPayload;

export interface ChatAction {
  id: string;
  type: ChatActionType;
  label: string;
  status: ChatActionStatus;
  payload: ChatActionPayload;
  result?: Record<string, unknown>;
  error?: string;
  created_at?: string;
  completed_at?: string;
}

export interface ChatActionAuditRequest {
  status: ChatActionAuditStatus;
  result?: Record<string, unknown>;
  error?: string;
}

export type ChatToolStatus = "running" | "completed" | "failed";

export interface ChatToolActivity {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: ChatToolStatus;
  summary: string;
  href: string;
  started_at?: string;
  completed_at?: string;
}

export type ChatMessageMetadata = Record<string, unknown> & {
  generated_strategy?: GeneratedStrategyMetadata;
  assistant_actions?: ChatAction[];
  assistant_action_errors?: string[];
  tool_activity?: ChatToolActivity[];
};

export interface ChatMessage {
  id: string;
  session_id: string;
  role: ChatRole;
  content: string;
  linked_run_id?: string | null;
  metadata: ChatMessageMetadata;
  ordering: number;
  created_at: string;
}

export interface ChatSessionSummary {
  id: string;
  context: ChatContext | Record<string, unknown>;
  created_at: string;
  updated_at: string;
  message_count: number;
  last_message_at?: string | null;
}

export interface ChatSession extends ChatSessionSummary {
  messages: ChatMessage[];
}

export interface ChatRequest {
  session_id?: string | null;
  message: string;
  // Required, empty object included: the backend stores exactly what each message carries,
  // so an omitted context would silently keep the conversation's previous one.
  context: ChatContext | Record<string, never>;
}

export type ChatStreamEvent =
  | { type: "session"; session: ChatSessionSummary; message?: null; tool?: null; content: ""; error: "" }
  | { type: "chunk"; session?: null; message?: null; tool?: null; content: string; error: "" }
  | { type: "tool_call"; session?: null; message?: null; tool: ChatToolActivity; content: ""; error: "" }
  | { type: "tool_result"; session?: null; message?: null; tool: ChatToolActivity; content: ""; error: "" }
  | { type: "done"; session?: null; message: ChatMessage; tool?: null; content: ""; error: "" }
  | { type: "error"; session?: null; message?: null; tool?: null; content: ""; error: string }
  | {
      type: "context_unavailable";
      session?: null;
      message?: null;
      tool?: null;
      content: "";
      error: string;
    };

export interface ChatSessionListResponse {
  items: ChatSessionSummary[];
  total: number;
}

export interface Dataset {
  id: string;
  name: string;
  symbols: string[];
  timeframe: string;
  start_date: string;
  end_date: string;
  row_count: number;
  file_path: string;
  checksum: string;
  source: string;
  created_at: string;
}

export interface DatasetFetchRequest {
  symbol: string;
  start_date?: string;
  end_date?: string;
}

/** One daily bar. `time` is a YYYY-MM-DD business day. */
export interface Bar {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface IndicatorPoint {
  time: string;
  value: number;
}

/** An indicator line. The backend decides the pane: overlays share the price pane. */
export interface IndicatorSeries {
  key: string;
  kind: "overlay" | "oscillator";
  values: IndicatorPoint[];
}

export interface BarsResponse {
  dataset_id: string;
  symbol: string;
  timeframe: string;
  bars: Bar[];
  indicators: IndicatorSeries[];
}

/** A trade drawn on the price chart. Numbers here are real numbers, not API strings. */
export interface FillMarker {
  id: string;
  time: string;
  side: "buy" | "sell";
  quantity: number;
  price: number;
  fees: number;
  pnl: number;
}

"use client";

import { InlineProgress } from "@/components/progress";
import {
  actionResultText,
  actionRunHref,
  actionStatusClass,
  actionSummary,
} from "@/components/chat/chat-actions";
import type { ActionProgress } from "@/components/chat/chat-actions";
import type { ChatAction, ChatMessage } from "@/lib/types";

export function ActionCard({
  message,
  action,
  onConfirm,
  onCancel,
  busy,
  disabled,
  progress,
}: {
  message: ChatMessage;
  action: ChatAction;
  onConfirm: (message: ChatMessage, action: ChatAction) => void;
  onCancel: (message: ChatMessage, action: ChatAction) => void;
  busy: boolean;
  disabled: boolean;
  progress?: ActionProgress;
}) {
  const resultText = actionResultText(action);
  const runHref = progress?.href ?? actionRunHref(action);
  const visibleStatus = progress?.status ?? action.status;
  const progressIsActive =
    progress?.status === "creating" ||
    progress?.status === "pending" ||
    progress?.status === "running" ||
    progress?.status === "recording";

  return (
    <div className="rounded border border-zinc-800 bg-zinc-950 p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-zinc-100">{action.label}</p>
          <p className="mt-1 text-xs text-zinc-500">{actionSummary(action)}</p>
        </div>
        <span
          className={`rounded border px-2 py-1 text-xs font-medium ${actionStatusClass(
            visibleStatus
          )}`}
        >
          {visibleStatus}
        </span>
      </div>

      {progress ? (
        <div className="mt-3">
          {progressIsActive ? (
            <InlineProgress label={progress.detail} className="text-xs text-blue-300" />
          ) : (
            <p
              className={`text-xs ${
                progress.status === "failed" ? "text-red-300" : "text-zinc-400"
              }`}
            >
              {progress.detail}
            </p>
          )}
        </div>
      ) : null}
      {resultText ? <p className="mt-3 text-xs text-zinc-400">{resultText}</p> : null}
      {runHref ? (
        <a
          href={runHref}
          className="mt-3 inline-flex text-xs font-medium text-blue-300 hover:text-blue-200"
        >
          Open run detail
        </a>
      ) : null}

      {action.status === "proposed" ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            onClick={() => onConfirm(message, action)}
            disabled={disabled}
            className="rounded bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-500 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {busy ? "Working..." : "Confirm"}
          </button>
          <button
            onClick={() => onCancel(message, action)}
            disabled={disabled}
            className="rounded border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:text-zinc-600"
          >
            Cancel
          </button>
        </div>
      ) : null}
    </div>
  );
}

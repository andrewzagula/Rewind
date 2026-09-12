"use client";

import { InlineProgress, SkeletonBlock, SkeletonText } from "@/components/progress";
import { ActionCard } from "@/components/chat/action-card";
import {
  formatDateTime,
  getAssistantActions,
  getGeneratedStrategyMetadata,
  getToolActivity,
  stripActionBlocks,
  toolArgumentsText,
  toolLabel,
} from "@/components/chat/chat-actions";
import type { ActionProgress } from "@/components/chat/chat-actions";
import type {
  ChatAction,
  ChatMessage,
  ChatToolActivity,
  GeneratedStrategyMetadata,
} from "@/lib/types";

export function MessageList({
  messages,
  loading,
  sending,
  streamingText,
  streamingTools,
  actionBusyKey,
  actionProgress,
  onConfirmAction,
  onCancelAction,
  onUseGeneratedStrategy,
}: {
  messages: ChatMessage[];
  loading: boolean;
  sending: boolean;
  streamingText: string;
  streamingTools: ChatToolActivity[];
  actionBusyKey: string | null;
  actionProgress: Record<string, ActionProgress>;
  onConfirmAction: (message: ChatMessage, action: ChatAction) => void;
  onCancelAction: (message: ChatMessage, action: ChatAction) => void;
  onUseGeneratedStrategy: (message: ChatMessage, generated: GeneratedStrategyMetadata) => void;
}) {
  if (loading) return <MessageListSkeleton />;

  if (messages.length === 0 && !streamingText && !sending) {
    return (
      <div className="rounded border border-zinc-800 bg-zinc-900 p-5 text-sm text-zinc-500">
        No messages yet
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {messages.map((message) => (
        <MessageBubble
          key={message.id}
          message={message}
          onUseGeneratedStrategy={onUseGeneratedStrategy}
          onConfirmAction={onConfirmAction}
          onCancelAction={onCancelAction}
          busyActionKey={actionBusyKey}
          actionProgress={actionProgress}
        />
      ))}
      {sending ? <StreamingAssistantMessage content={streamingText} tools={streamingTools} /> : null}
    </div>
  );
}

function MessageListSkeleton({ className = "" }: { className?: string }) {
  return (
    <div className={`space-y-4 ${className}`}>
      {Array.from({ length: 3 }).map((_, index) => (
        <div key={index} className="rounded border border-zinc-800 bg-zinc-900 p-4">
          <div className="flex items-center justify-between gap-2">
            <SkeletonBlock className="h-3 w-20" />
            <SkeletonBlock className="h-3 w-24" />
          </div>
          <SkeletonText rows={index === 1 ? 4 : 3} className="mt-4" />
        </div>
      ))}
    </div>
  );
}

function MessageBubble({
  message,
  onUseGeneratedStrategy,
  onConfirmAction,
  onCancelAction,
  busyActionKey,
  actionProgress,
}: {
  message: ChatMessage;
  onUseGeneratedStrategy: (message: ChatMessage, generated: GeneratedStrategyMetadata) => void;
  onConfirmAction: (message: ChatMessage, action: ChatAction) => void;
  onCancelAction: (message: ChatMessage, action: ChatAction) => void;
  busyActionKey: string | null;
  actionProgress: Record<string, ActionProgress>;
}) {
  const isUser = message.role === "user";
  const generatedStrategy = isUser ? null : getGeneratedStrategyMetadata(message);
  const assistantActions = isUser ? [] : getAssistantActions(message);
  const toolActivity = isUser ? [] : getToolActivity(message);
  const visibleContent = isUser ? message.content : stripActionBlocks(message.content);

  return (
    <div
      className={`rounded border p-4 ${
        isUser ? "border-blue-800 bg-blue-950/30" : "border-zinc-800 bg-zinc-900"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium uppercase text-zinc-500">
          {isUser ? "You" : "Assistant"}
        </p>
        <p className="text-xs text-zinc-600">{formatDateTime(message.created_at)}</p>
      </div>
      {toolActivity.length > 0 ? <ToolActivityList tools={toolActivity} className="mt-3" /> : null}
      {visibleContent ? (
        <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-100">
          {visibleContent}
        </p>
      ) : null}
      {generatedStrategy?.valid ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-zinc-800 pt-4">
          <button
            onClick={() => onUseGeneratedStrategy(message, generatedStrategy)}
            className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500"
          >
            Review generated strategy
          </button>
          <span className="text-xs text-zinc-500">
            {generatedStrategy.class_name ?? "Strategy"} will open as an unsaved draft.
          </span>
        </div>
      ) : null}
      {assistantActions.length > 0 ? (
        <div className="mt-4 space-y-3 border-t border-zinc-800 pt-4">
          {assistantActions.map((action) => (
            <ActionCard
              key={action.id}
              message={message}
              action={action}
              onConfirm={onConfirmAction}
              onCancel={onCancelAction}
              busy={busyActionKey === `${message.id}:${action.id}`}
              disabled={busyActionKey !== null}
              progress={actionProgress[`${message.id}:${action.id}`]}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function StreamingAssistantMessage({
  content,
  tools,
}: {
  content: string;
  tools: ChatToolActivity[];
}) {
  const activeTool = tools.find((tool) => tool.status === "running");
  const progressLabel = activeTool ? toolLabel(activeTool.name) : "Assistant is responding";

  return (
    <div className="rounded border border-blue-900/70 bg-blue-950/20 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium uppercase text-blue-300">Assistant</p>
        <InlineProgress label={progressLabel} className="text-xs" />
      </div>
      {tools.length > 0 ? <ToolActivityList tools={tools} className="mt-3" /> : null}
      {content ? (
        <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-100">{content}</p>
      ) : tools.length === 0 ? (
        <p className="mt-2 text-sm text-zinc-500">Waiting for the first response chunk...</p>
      ) : null}
    </div>
  );
}

function ToolActivityList({
  tools,
  className = "",
}: {
  tools: ChatToolActivity[];
  className?: string;
}) {
  return (
    <ul className={`space-y-1.5 ${className}`}>
      {tools.map((tool) => {
        const argumentsText = toolArgumentsText(tool);
        const statusClass =
          tool.status === "failed"
            ? "border-red-800 bg-red-950/30 text-red-300"
            : tool.status === "completed"
              ? "border-green-800 bg-green-950/30 text-green-300"
              : "border-amber-800 bg-amber-950/30 text-amber-300";
        return (
          <li
            key={tool.id}
            className="flex flex-wrap items-start gap-2 rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs"
          >
            <span className={`rounded border px-1.5 py-0.5 font-medium ${statusClass}`}>
              {tool.status === "running" ? "running" : tool.status}
            </span>
            <span className="font-medium text-zinc-200">{toolLabel(tool.name)}</span>
            {argumentsText ? <span className="text-zinc-500">{argumentsText}</span> : null}
            {tool.status === "running" ? (
              <InlineProgress label="" className="text-xs" />
            ) : tool.summary ? (
              <span className={`basis-full ${tool.status === "failed" ? "text-red-300" : "text-zinc-400"}`}>
                {tool.summary}
              </span>
            ) : null}
            {tool.href && tool.status === "completed" ? (
              <a href={tool.href} className="basis-full font-medium text-blue-300 hover:text-blue-200">
                Open
              </a>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

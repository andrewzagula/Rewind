"use client";

import { FormEvent, Suspense, useEffect, useMemo, useState } from "react";
import { InlineProgress, SkeletonBlock, SkeletonText } from "@/components/progress";
import { useChatSession } from "@/components/chat/use-chat-session";
import { Composer } from "@/components/chat/composer";
import { ConversationSwitcher } from "@/components/chat/conversation-switcher";
import { MessageList } from "@/components/chat/message-list";
import type {
  ChatAction,
  ChatToolActivity,
  GeneratedStrategyMetadata,
  ChatMessage,
} from "@/lib/types";
import {
  actionResultText,
  actionRunHref,
  actionStatusClass,
  actionSummary,
  contextLabel,
  formatDateTime,
  getAssistantActions,
  getChatContext,
  getGeneratedStrategyMetadata,
  getToolActivity,
  sessionLabel,
  stripActionBlocks,
  toolArgumentsText,
  toolLabel,
} from "@/components/chat/chat-actions";
import type {
  ActionProgress,
} from "@/components/chat/chat-actions";


export default function ChatPage() {
  return (
    <Suspense fallback={<ChatPageSkeleton />}>
      <ChatPageClient />
    </Suspense>
  );
}

function ChatPageSkeleton() {
  return (
    <div className="mx-auto grid w-full max-w-6xl flex-1 gap-6 px-6 py-10 lg:grid-cols-[18rem_1fr]">
      <aside className="border-b border-zinc-800 pb-5 lg:min-h-[32rem] lg:border-b-0 lg:border-r lg:pb-0 lg:pr-4">
        <div className="flex items-center justify-between gap-3">
          <SkeletonBlock className="h-7 w-20" />
          <SkeletonBlock className="h-8 w-16" />
        </div>
        <SessionListSkeleton className="mt-5" />
      </aside>
      <main className="flex min-h-[32rem] flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
          <div>
            <SkeletonBlock className="h-6 w-36" />
            <SkeletonBlock className="mt-3 h-4 w-56" />
          </div>
          <SkeletonBlock className="h-8 w-20" />
        </div>
        <MessageListSkeleton className="mt-5 flex-1" />
        <div className="mt-5 border-t border-zinc-800 pt-4">
          <SkeletonBlock className="h-28 w-full" />
          <div className="mt-3 flex justify-end">
            <SkeletonBlock className="h-9 w-20" />
          </div>
        </div>
      </main>
    </div>
  );
}

function SessionListSkeleton({ className = "" }: { className?: string }) {
  return (
    <div className={`space-y-2 ${className}`}>
      {Array.from({ length: 4 }).map((_, index) => (
        <div key={index} className="rounded border border-zinc-800 bg-zinc-900 p-3">
          <SkeletonBlock className="h-4 w-32" />
          <SkeletonBlock className="mt-3 h-3 w-20" />
          <SkeletonBlock className="mt-2 h-3 w-28" />
        </div>
      ))}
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

function ChatPageClient() {
  const [input, setInput] = useState("");
  const {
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
    loadSessions,
    loadSession,
    deleteSession,
    newSession,
    send,
    confirmAction,
    cancelAction,
    useGeneratedStrategy,
  } = useChatSession();

  const selectedSession = useMemo(
    () => sessions.find((session) => session.id === selectedSessionId) ?? null,
    [sessions, selectedSessionId]
  );
  // The page has no page-context of its own; show whatever the conversation carries.
  const activeContextLabel = contextLabel(getChatContext(selectedSession?.context));

  return (
    <div className="mx-auto grid w-full max-w-6xl flex-1 gap-6 px-6 py-10 lg:grid-cols-[18rem_1fr]">
      <aside className="border-b border-zinc-800 pb-5 lg:min-h-[32rem] lg:border-b-0 lg:border-r lg:pb-0 lg:pr-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-xl font-bold">Chat</h1>
          <button
            onClick={() => {
              newSession();
              setInput("");
            }}
            className="rounded border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800"
          >
            New
          </button>
        </div>

        <div className="mt-5">
          <ConversationSwitcher
            sessions={sessions}
            selectedSessionId={selectedSessionId}
            loading={loadingSessions}
            onSelect={(id) => void loadSession(id)}
            onDelete={(id) => void deleteSession(id)}
          />
        </div>
      </aside>

      <main className="flex min-h-[32rem] flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
          <div>
            <h2 className="text-lg font-semibold">
              {selectedSession ? sessionLabel(selectedSession) : "New Session"}
            </h2>
            <p className="mt-1 text-sm text-zinc-500">
              {selectedSession
                ? `Updated ${formatDateTime(selectedSession.updated_at)}`
                : "Drafting a new conversation"}
            </p>
            {activeContextLabel ? (
              <p className="mt-1 text-sm text-blue-300">Context: {activeContextLabel}</p>
            ) : null}
          </div>
          <button
            onClick={() => void loadSessions()}
            className="rounded border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800"
          >
            Refresh
          </button>
        </div>

        {error ? (
          <p className="mt-4 rounded border border-red-800 bg-red-950 px-3 py-2 text-sm text-red-300">
            {error}
          </p>
        ) : null}
        {contextError ? (
          <p className="mt-4 rounded border border-red-800 bg-red-950 px-3 py-2 text-sm text-red-300">
            {contextError}
          </p>
        ) : null}

        <section className="mt-5 flex-1 overflow-y-auto">
          <MessageList
            messages={messages}
            loading={loadingMessages}
            sending={sending}
            streamingText={streamingText}
            streamingTools={streamingTools}
            actionBusyKey={actionBusyKey}
            actionProgress={actionProgress}
            onConfirmAction={confirmAction}
            onCancelAction={cancelAction}
            onUseGeneratedStrategy={useGeneratedStrategy}
          />
        </section>

        <Composer
          value={input}
          onChange={setInput}
          disabled={sending}
          onSubmit={() => {
            const text = input.trim();
            if (!text || sending) return;
            setInput("");
            void send(text, null);
          }}
        />
      </main>
    </div>
  );
}

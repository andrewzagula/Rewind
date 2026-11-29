"use client";

import { useEffect, useState } from "react";
import { contextLabel } from "@/components/chat/chat-actions";
import { useChat } from "@/components/chat/chat-provider";
import { Composer } from "@/components/chat/composer";
import { ConversationSwitcher } from "@/components/chat/conversation-switcher";
import { MessageList } from "@/components/chat/message-list";
import { useChatSession } from "@/components/chat/use-chat-session";

export function ChatSidebar() {
  const {
    open,
    close,
    sessionId,
    setSessionId,
    pageContext,
    dismissContext,
    pending,
    clearPending,
  } = useChat();
  const chat = useChatSession();
  const [input, setInput] = useState("");
  const [restored, setRestored] = useState(false);

  const { loadSessions, loadSession, newSession, send, selectedSessionId } = chat;

  useEffect(() => {
    void loadSessions();
    // Once, on mount: the sidebar lives in the layout and never remounts on navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reopen last time's conversation, once. A stored id that no longer exists leaves us on a
  // new conversation and the stale id is dropped.
  useEffect(() => {
    if (restored) return;
    setRestored(true);
    if (!sessionId) return;
    void loadSession(sessionId).then((ok) => {
      if (!ok) setSessionId(null);
    });
  }, [restored, sessionId, loadSession, setSessionId]);

  // Guarded on `restored`: without it this fires on mount with a null selection and wipes
  // the stored id before the effect above can use it.
  useEffect(() => {
    if (!restored) return;
    setSessionId(selectedSessionId);
  }, [restored, selectedSessionId, setSessionId]);

  // "Ask Rewind" and "Explain loss": a fresh conversation, sent immediately. An ask that
  // arrives mid-reply stays pending until the reply finishes, rather than being dropped.
  useEffect(() => {
    if (!pending || chat.sending) return;
    const { prompt, context } = pending;
    clearPending();
    newSession();
    setInput("");
    void send(prompt, context, { fresh: true });
  }, [pending, chat.sending, clearPending, newSession, send]);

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
        <div className="flex shrink-0 items-center gap-2">
          <button
            onClick={() => {
              chat.newSession();
              setInput("");
            }}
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
          <span className="truncate">{label}</span>
          <button
            onClick={dismissContext}
            aria-label="Use no context"
            className="shrink-0 text-zinc-500 hover:text-zinc-200"
          >
            &times;
          </button>
        </div>
      ) : null}

      {chat.contextError ? (
        <p className="border-b border-zinc-800 px-4 py-2 text-xs text-amber-300">
          {chat.contextError}
        </p>
      ) : null}
      {chat.error ? (
        <p className="border-b border-zinc-800 px-4 py-2 text-xs text-red-300">{chat.error}</p>
      ) : null}

      <section className="flex-1 overflow-y-auto px-4 py-4">
        <MessageList
          messages={chat.messages}
          loading={chat.loadingMessages}
          sending={chat.sending}
          streamingText={chat.streamingText}
          streamingTools={chat.streamingTools}
          actionBusyKey={chat.actionBusyKey}
          actionProgress={chat.actionProgress}
          onConfirmAction={(message, action) => void chat.confirmAction(message, action)}
          onCancelAction={(message, action) => void chat.cancelAction(message, action)}
          onUseGeneratedStrategy={chat.useGeneratedStrategy}
        />
      </section>

      <div className="px-4 pb-4">
        <Composer
          value={input}
          onChange={setInput}
          disabled={chat.sending}
          onSubmit={() => {
            const text = input.trim();
            if (!text || chat.sending) return;
            setInput("");
            void send(text, pageContext);
          }}
        />
      </div>
    </aside>
  );
}

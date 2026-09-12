"use client";

import { SkeletonText } from "@/components/progress";
import { formatDateTime, sessionLabel } from "@/components/chat/chat-actions";
import type { ChatSessionSummary } from "@/lib/types";

/**
 * The sidebar header's title and conversation picker in one. Replaces the old chat page's
 * left column: the same rows, collapsed into a dropdown so they fit beside a page.
 */
export function ConversationSwitcher({
  sessions,
  selectedSessionId,
  loading,
  onSelect,
  onDelete,
}: {
  sessions: ChatSessionSummary[];
  selectedSessionId: string | null;
  loading: boolean;
  onSelect: (sessionId: string) => void;
  onDelete: (sessionId: string) => void;
}) {
  const selected = sessions.find((session) => session.id === selectedSessionId) ?? null;

  return (
    <details className="relative min-w-0 flex-1">
      <summary className="cursor-pointer list-none truncate text-sm font-semibold text-zinc-100 hover:text-white">
        {selected ? sessionLabel(selected) : "New chat"}
        <span className="ml-1 text-xs text-zinc-500">&#9662;</span>
      </summary>

      <div className="absolute left-0 top-full z-50 mt-2 max-h-80 w-80 overflow-y-auto rounded border border-zinc-700 bg-zinc-900 p-2 shadow-lg">
        {loading ? (
          <SkeletonText className="w-full" />
        ) : sessions.length === 0 ? (
          <p className="p-2 text-sm text-zinc-500">No conversations yet</p>
        ) : (
          sessions.map((session) => (
            <div
              key={session.id}
              className={`rounded border p-2 ${
                session.id === selectedSessionId
                  ? "border-blue-700 bg-blue-950/30"
                  : "border-transparent"
              }`}
            >
              <button onClick={() => onSelect(session.id)} className="block w-full text-left">
                <span className="block truncate text-sm font-medium text-zinc-100">
                  {sessionLabel(session)}
                </span>
                <span className="mt-1 block text-xs text-zinc-500">
                  {session.message_count} messages
                </span>
                <span className="mt-1 block text-xs text-zinc-500">
                  {formatDateTime(session.last_message_at ?? session.updated_at)}
                </span>
              </button>
              <button
                onClick={() => onDelete(session.id)}
                className="mt-2 text-xs text-zinc-500 hover:text-red-300"
              >
                Delete
              </button>
            </div>
          ))
        )}
      </div>
    </details>
  );
}

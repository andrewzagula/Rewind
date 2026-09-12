"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { ChatContext } from "@/lib/types";

const OPEN_KEY = "rewind.chat.open";
const SESSION_KEY = "rewind.chat.sessionId";

interface PendingAsk {
  prompt: string;
  context: ChatContext | null;
}

interface ChatState {
  open: boolean;
  openSidebar: () => void;
  close: () => void;
  toggle: () => void;
  sessionId: string | null;
  setSessionId: (id: string | null) => void;
  pageContext: ChatContext | null;
  dismissContext: () => void;
  pending: PendingAsk | null;
  ask: (prompt: string, context: ChatContext | null) => void;
  clearPending: () => void;
  registerContext: (context: ChatContext | null) => void;
}

const Ctx = createContext<ChatState | null>(null);

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Private browsing and blocked storage are not worth failing a render over.
  }
}

// Whether the sidebar is open lives outside React so it can be read synchronously on the
// client and still render closed on the server, without a setState-in-effect to reconcile
// the two. There is one sidebar per app, so one store is the right scope.
let openState: boolean | null = null;
const openListeners = new Set<() => void>();

function getOpenSnapshot(): boolean {
  if (openState === null) openState = readStored(OPEN_KEY) === "1";
  return openState;
}

function getOpenServerSnapshot(): boolean {
  return false;
}

function subscribeOpen(onChange: () => void): () => void {
  openListeners.add(onChange);
  return () => {
    openListeners.delete(onChange);
  };
}

function setOpenStore(next: boolean): void {
  openState = next;
  writeStored(OPEN_KEY, next ? "1" : "0");
  for (const onChange of openListeners) onChange();
}

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const open = useSyncExternalStore(subscribeOpen, getOpenSnapshot, getOpenServerSnapshot);
  // Read synchronously, unlike `open`: this one never reaches the markup, so there is no
  // hydration mismatch to avoid, and the sidebar's restore effect needs it on first render.
  const [sessionId, setSessionIdState] = useState<string | null>(() =>
    typeof window === "undefined" ? null : readStored(SESSION_KEY)
  );
  const [rawContext, setRawContext] = useState<ChatContext | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAsk | null>(null);

  const setSessionId = useCallback((id: string | null) => {
    setSessionIdState(id);
    writeStored(SESSION_KEY, id);
  }, []);

  const setOpenPersisted = useCallback((next: boolean) => {
    setOpenStore(next);
  }, []);

  const contextKey = rawContext ? JSON.stringify(rawContext) : null;
  // Dismissing the tag applies to the context that was showing. A different run gives a
  // different key, so the tag comes back on its own.
  const pageContext = contextKey !== null && contextKey === dismissedKey ? null : rawContext;

  const value = useMemo<ChatState>(
    () => ({
      open,
      openSidebar: () => setOpenPersisted(true),
      close: () => setOpenPersisted(false),
      toggle: () => setOpenPersisted(!open),
      sessionId,
      setSessionId,
      pageContext,
      dismissContext: () => setDismissedKey(contextKey),
      pending,
      ask: (prompt, context) => {
        setPending({ prompt, context });
        setOpenPersisted(true);
      },
      clearPending: () => setPending(null),
      registerContext: setRawContext,
    }),
    [open, setOpenPersisted, sessionId, setSessionId, pageContext, contextKey, pending]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useChat(): ChatState {
  const value = useContext(Ctx);
  if (!value) throw new Error("useChat must be used inside ChatProvider");
  return value;
}

export function useChatContext(context: ChatContext | null): void {
  const { registerContext } = useChat();
  // Compare by value, not identity: page components rebuild the context object on every
  // render. The key is the serialized context, so it doubles as the effect's payload.
  const key = context ? JSON.stringify(context) : null;

  useEffect(() => {
    registerContext(key === null ? null : (JSON.parse(key) as ChatContext));
    return () => registerContext(null);
  }, [key, registerContext]);
}

"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useChat } from "@/components/chat/chat-provider";

// Chat lives in the sidebar now. Old bookmarks land on the runs list with it open.
export default function ChatRedirect() {
  const router = useRouter();
  const { openSidebar } = useChat();

  useEffect(() => {
    openSidebar();
    router.replace("/runs");
  }, [openSidebar, router]);

  return null;
}

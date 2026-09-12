import type { Metadata } from "next";
import { ChatProvider } from "@/components/chat/chat-provider";
import { ChatSidebar } from "@/components/chat/chat-sidebar";
import Nav from "@/components/nav";
import "./globals.css";

export const metadata: Metadata = {
  title: "Rewind",
  description: "AI-native quant research & backtesting platform",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-zinc-950 text-zinc-100">
        <ChatProvider>
          <Nav />
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">{children}</div>
            <ChatSidebar />
          </div>
        </ChatProvider>
      </body>
    </html>
  );
}

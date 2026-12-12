export * from "./types";
export * from "./chat-context";
export * from "./chat-page-view";
export * from "./components/desktop-chat-launcher";
export * from "./components/desktop-chat-window";
export * from "./components/chat-inbox-list";
export * from "./components/chat-active-thread";

import { Suspense } from "react";
import { DesktopChatLauncher } from "./components/desktop-chat-launcher";
import { DesktopChatWindow } from "./components/desktop-chat-window";

function DesktopChatInner() {
  return (
    <>
      <DesktopChatLauncher />
      <DesktopChatWindow />
    </>
  );
}

export function DesktopChat() {
  return (
    <Suspense fallback={null}>
      <DesktopChatInner />
    </Suspense>
  );
}

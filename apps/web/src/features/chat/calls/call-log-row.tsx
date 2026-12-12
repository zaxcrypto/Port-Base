"use client";

import { PhoneIncoming, PhoneMissed, PhoneOutgoing } from "lucide-react";
import type { ChatMessage } from "../types";
import { callLogText } from "./call-log";

/**
 * The thread row for a call's system message: direction icon + "Voice call · 3:12" / "Missed call"…
 * Rendered inside the message list where other system messages render.
 */
export function CallLogRow({ msg }: { msg: ChatMessage }) {
  const call = msg.call;
  if (!call) return null;
  const Icon = call.status === "missed" ? PhoneMissed : msg.isOutgoing ? PhoneOutgoing : PhoneIncoming;

  return (
    <div className="flex items-center justify-center my-2">
      <span className="px-3 py-1 rounded-full bg-muted/60 border border-border/50 text-[11px] text-muted-foreground inline-flex items-center gap-1.5">
        <Icon className="size-3 shrink-0" />
        <span className="truncate">{callLogText(call, msg.isOutgoing)}</span>
      </span>
    </div>
  );
}

import type { CallIslandState } from "./orb-notifications.ts";

/* No offscreen microphone-permission query message exists by design: visible extension pages own
permission acquisition because offscreen documents cannot show or reliably inspect that prompt. */
export const OFFSCREEN_START_CALL_MESSAGE = "fazer/offscreen-start-call" as const;
export const OFFSCREEN_CONTROL_CALL_MESSAGE = "fazer/offscreen-control-call" as const;
export const OFFSCREEN_CALL_STATE_MESSAGE = "fazer/offscreen-call-state" as const;
export const OFFSCREEN_CLOSE_MESSAGE = "fazer/offscreen-close" as const;
export const OFFSCREEN_DEBUG_MESSAGE = "fazer/offscreen-debug" as const;
export const OFFSCREEN_GET_KEY_MESSAGE = "fazer/offscreen-get-key" as const;
export const OFFSCREEN_WIPE_KEYS_MESSAGE = "fazer/offscreen-wipe-keys" as const;
export const EXTENSION_CALL_KEY_SYNC_MESSAGE = "fazer/call-key-sync" as const;

export interface OffscreenStartCallMessage {
  type: typeof OFFSCREEN_START_CALL_MESSAGE;
  callId: string;
  optimistic: { handle?: string | null; avatar?: string | null };
}

export interface OffscreenControlMessage {
  type: typeof OFFSCREEN_CONTROL_CALL_MESSAGE;
  callId: string;
  action: "TOGGLE_MUTE" | "END";
}

export interface OffscreenCallStateMessage {
  type: typeof OFFSCREEN_CALL_STATE_MESSAGE;
  callId: string;
  state: CallIslandState | null;
  terminal?: boolean;
  reason?: string;
}

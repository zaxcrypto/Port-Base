export const CALL_MIC_PERMISSION_CHANNEL = "fazer:call-mic-permission" as const;
export const CALL_MIC_PERMISSION_EVENT = "fazer:mic-permission" as const;

export type MicPermissionWindowState = "granted" | "prompt" | "denied";

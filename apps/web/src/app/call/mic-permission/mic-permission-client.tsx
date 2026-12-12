"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Mic, MicOff } from "lucide-react";
import { Wordmark } from "@/components/wordmark";
import {
  CALL_MIC_PERMISSION_CHANNEL,
  CALL_MIC_PERMISSION_EVENT,
  type MicPermissionWindowState,
} from "@/features/chat/calls/call-mic-permission";

type MicPermissionStatus = "checking" | MicPermissionWindowState;
type MicrophonePermissionStatus = PermissionStatus & { state: MicPermissionWindowState };

async function microphonePermissionStatus(): Promise<MicrophonePermissionStatus | null> {
  if (!navigator.permissions?.query) return null;
  try {
    return (await navigator.permissions.query({ name: "microphone" as PermissionName })) as MicrophonePermissionStatus;
  } catch {
    return null;
  }
}

export function MicPermissionClient() {
  const params = useSearchParams();
  const callId = params.get("callId");
  const [status, setStatus] = useState<MicPermissionStatus>("checking");
  const notifiedRef = useRef(false);

  const dispatchPermissionEvent = useCallback(
    (state: MicPermissionWindowState) => {
      window.dispatchEvent(
        new CustomEvent(CALL_MIC_PERMISSION_EVENT, {
          detail: { state, callId, closeHelper: true },
        }),
      );
    },
    [callId],
  );

  const notifyGrantedAndClose = useCallback(() => {
    if (notifiedRef.current) return;
    notifiedRef.current = true;
    try {
      const channel = new BroadcastChannel(CALL_MIC_PERMISSION_CHANNEL);
      channel.postMessage({ type: "MIC_GRANTED", callId });
      channel.close();
    } catch {
      // BroadcastChannel is best-effort; the window event below still reaches this tab.
    }
    dispatchPermissionEvent("granted");
    setTimeout(() => {
      window.close();
    }, 120);
  }, [callId, dispatchPermissionEvent]);

  const requestMic = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      setStatus("granted");
      notifyGrantedAndClose();
    } catch (error) {
      const permission = await microphonePermissionStatus();
      const name = error instanceof Error ? error.name : "";
      const permissionDenied = permission?.state === "denied";
      const permissionError = name === "NotAllowedError" || name === "SecurityError";
      if (permissionDenied || (!permission && permissionError)) {
        setStatus("denied");
        dispatchPermissionEvent("denied");
        return;
      }
      setStatus("prompt");
    }
  }, [dispatchPermissionEvent, notifyGrantedAndClose]);

  useEffect(() => {
    let stopped = false;
    let permission: MicrophonePermissionStatus | null = null;
    const readState = () => {
      if (!permission || stopped) return;
      if (permission.state === "granted") {
        // Prime the real media device even when Chrome already reports granted. This covers
        // the reload-after-unblock path and proves the permission is usable before closing.
        void requestMic();
      } else if (permission.state === "denied") {
        setStatus("denied");
        dispatchPermissionEvent("denied");
      } else {
        setStatus("prompt");
        void requestMic();
      }
    };

    void microphonePermissionStatus().then((next) => {
      if (stopped) return;
      permission = next;
      if (!permission) {
        void requestMic();
        return;
      }
      permission.onchange = readState;
      readState();
    });

    return () => {
      stopped = true;
      if (permission) permission.onchange = null;
    };
  }, [dispatchPermissionEvent, notifyGrantedAndClose, requestMic]);

  const denied = status === "denied";
  const granted = status === "granted";

  return (
    <main className="h-dvh w-full overflow-hidden bg-background text-foreground flex items-center justify-center p-4">
      <section className="w-full max-w-[360px] rounded-[24px] border border-border bg-card p-5 shadow-sm flex flex-col items-center text-center gap-3">
        <Wordmark className="text-[18px]" />
        {denied ? <MicOff className="size-5 text-foreground" /> : <Mic className="size-5 text-foreground" />}
        {denied ? (
          <>
            <h1 className="text-[16px] font-semibold tracking-tight text-foreground">Microphone blocked</h1>
            <p className="text-[13px] leading-snug text-muted-foreground">
              Use the lock or site settings icon in this tab&apos;s address bar, turn Microphone on, and this page will finish automatically.
            </p>
          </>
        ) : granted ? (
          <h1 className="text-[16px] font-semibold tracking-tight text-foreground">Microphone enabled</h1>
        ) : (
          <>
            <h1 className="text-[16px] font-semibold tracking-tight text-foreground">Enable microphone</h1>
            <button
              type="button"
              onClick={() => void requestMic()}
              className="h-10 px-6 rounded-full bg-theme-btn text-white text-[13.5px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-95 transition-all cursor-pointer"
            >
              Enable microphone
            </button>
          </>
        )}
      </section>
    </main>
  );
}

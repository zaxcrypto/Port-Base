"use client";

import jsQR from "jsqr";
import {
  AlertCircle,
  CameraOff,
  Flashlight,
  FlashlightOff,
  Image as ImageIcon,
  QrCode,
  RefreshCw,
  ScanLine,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  parsePaymentQr,
  UNSUPPORTED_QR_MESSAGE,
  type ParsedPaymentQr,
} from "@/lib/qr-parser";
import {
  detectTelegramWebApp,
  telegramWindow,
  type TelegramWebApp,
} from "@/lib/telegram-web-app";

export interface QrScannerOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  onScan: (result: ParsedPaymentQr) => void;
  onOpenMyQr?: () => void;
  /**
   * "fullscreen" portals over the whole app (wallet Scan button).
   * "embedded" fills its parent so the scanner lives inside a Fazer wizard drawer.
   */
  variant?: "fullscreen" | "embedded";
}

/** Crisp Google Pay-style detailed QR viewfinder icon (4 corner brackets + 3 finder squares + 4x4 checkerboard). */
export function QrScanIcon({
  className,
  ...props
}: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
      {...props}
    >
      {/* 4 outer corner brackets */}
      <path
        d="M2.2 6.8V2.2H6.8M17.2 2.2H21.8V6.8M21.8 17.2V21.8H17.2M6.8 21.8H2.2V17.2"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      {/* 3 hollow QR finder squares */}
      <rect
        x="5.8"
        y="5.8"
        width="4.6"
        height="4.6"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <rect
        x="13.6"
        y="5.8"
        width="4.6"
        height="4.6"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <rect
        x="5.8"
        y="13.6"
        width="4.6"
        height="4.6"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      {/* Bottom-right detailed 4x4 checkerboard */}
      <rect x="12.9" y="12.9" width="1.45" height="1.45" fill="currentColor" />
      <rect x="15.8" y="12.9" width="1.45" height="1.45" fill="currentColor" />
      <rect x="14.35" y="14.35" width="1.45" height="1.45" fill="currentColor" />
      <rect x="17.25" y="14.35" width="1.45" height="1.45" fill="currentColor" />
      <rect x="12.9" y="15.8" width="1.45" height="1.45" fill="currentColor" />
      <rect x="15.8" y="15.8" width="1.45" height="1.45" fill="currentColor" />
      <rect x="14.35" y="17.25" width="1.45" height="1.45" fill="currentColor" />
      <rect x="17.25" y="17.25" width="1.45" height="1.45" fill="currentColor" />
    </svg>
  );
}

interface NativeBarcodeDetector {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

type CameraState = "starting" | "active" | "denied" | "unavailable";

const SCAN_INTERVAL_MS = 110; // ~9 fps for lightweight JS fallback & battery safety
const MAX_DECODE_DIMENSION = 640;
const emptySubscribe = () => () => {};

/** Stops every track on a MediaStream safely. Exported for testing. */
export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped tracks
    }
  }
}

/**
 * Single-flight gate for getUserMedia. At most one request may be pending or have completed per
 * scanner open: `tryBegin` succeeds once until `reset` (close/reopen or an explicit "Try camera
 * again"), so a denied permission can never re-prompt by itself. Exported for testing.
 */
export function createCameraAttemptGate() {
  let inFlight = false;
  let attempted = false;
  return {
    tryBegin(): boolean {
      if (inFlight || attempted) return false;
      attempted = true;
      inFlight = true;
      return true;
    },
    finish(): void {
      inFlight = false;
    },
    reset(): void {
      attempted = false;
      // Drop a still-pending request's lock too: if it resolves later its runId is stale anyway,
      // so the stream is stopped, a close→reopen during the OS prompt must not wedge the scanner.
      inFlight = false;
    },
    get inFlight() {
      return inFlight;
    },
  };
}

/** Checks whether an active video track genuinely exposes torch capability. */
export function trackSupportsTorch(track: MediaStreamTrack | null | undefined): boolean {
  if (!track || typeof track.getCapabilities !== "function") return false;
  try {
    const caps = track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
    return caps?.torch === true;
  } catch {
    return false;
  }
}

/** Decodes a QR string from raw RGBA ImageData using jsQR. Exported for testing. */
export function decodeImageDataWithJsQr(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): string | null {
  if (width <= 0 || height <= 0) return null;
  const result = jsQR(data, width, height, { inversionAttempts: "attemptBoth" });
  return result?.data ?? null;
}

async function createNativeQrDetector(): Promise<NativeBarcodeDetector | null> {
  if (typeof window === "undefined") return null;
  const ctor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor })
    .BarcodeDetector;
  if (!ctor) return null;
  try {
    if (typeof ctor.getSupportedFormats === "function") {
      const formats = await ctor.getSupportedFormats();
      if (!formats.includes("qr_code")) return null;
    }
    return new ctor({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

async function decodeImageFileLocally(file: File): Promise<string | null> {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  let drawSource: CanvasImageSource | null = null;
  let srcWidth = 0;
  let srcHeight = 0;
  let bitmap: ImageBitmap | null = null;
  let objectUrl: string | null = null;

  try {
    if (typeof createImageBitmap === "function") {
      bitmap = await createImageBitmap(file);
      drawSource = bitmap;
      srcWidth = bitmap.width;
      srcHeight = bitmap.height;
    } else {
      objectUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new window.Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Failed to load image"));
        el.src = objectUrl!;
      });
      drawSource = img;
      srcWidth = img.naturalWidth || img.width;
      srcHeight = img.naturalHeight || img.height;
    }

    if (!drawSource || srcWidth <= 0 || srcHeight <= 0) return null;

    // Try native BarcodeDetector first on the full image if available
    const detector = await createNativeQrDetector();
    if (detector && bitmap) {
      try {
        const detected = await detector.detect(bitmap);
        const value = detected.find((d) => d.rawValue)?.rawValue;
        if (value) return value;
      } catch {
        // Fall through to canvas + jsQR
      }
    }

    // Scale large gallery photos down to <= 1280px for fast, reliable jsQR decode
    const maxDim = 1280;
    const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
    const width = Math.max(1, Math.round(srcWidth * scale));
    const height = Math.max(1, Math.round(srcHeight * scale));
    canvas.width = width;
    canvas.height = height;
    ctx.drawImage(drawSource, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    return decodeImageDataWithJsQr(imageData.data, imageData.width, imageData.height);
  } catch {
    return null;
  } finally {
    bitmap?.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function triggerSuccessHaptic(tg: TelegramWebApp | null): void {
  try {
    if (tg?.HapticFeedback?.notificationOccurred) {
      tg.HapticFeedback.notificationOccurred("success");
      return;
    }
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(25);
    }
  } catch {
    // Haptics are optional
  }
}

export function QrScannerOverlay({
  isOpen,
  onClose,
  onScan,
  onOpenMyQr,
  variant = "fullscreen",
}: QrScannerOverlayProps) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const activeRunRef = useRef(0);
  const lastInvalidRef = useRef<{ value: string; at: number } | null>(null);
  const bannerTimerRef = useRef<number | null>(null);
  const attemptGateRef = useRef<ReturnType<typeof createCameraAttemptGate>>(
    createCameraAttemptGate(),
  );

  const [cameraState, setCameraState] = useState<CameraState>("starting");
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [isDecodingImage, setIsDecodingImage] = useState(false);

  const tgWebApp = mounted ? detectTelegramWebApp(telegramWindow()) : null;
  const hasTelegramScanner = Boolean(
    tgWebApp && typeof tgWebApp.showScanQrPopup === "function",
  );

  const showBanner = useCallback((message: string) => {
    setBannerMessage(message);
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = window.setTimeout(() => {
      setBannerMessage(null);
      bannerTimerRef.current = null;
    }, 3200);
  }, []);

  const releaseCameraHardware = useCallback(() => {
    activeRunRef.current += 1;
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const stopCamera = useCallback(() => {
    releaseCameraHardware();
    setTorchSupported(false);
    setTorchOn(false);
    setCameraState("starting");
  }, [releaseCameraHardware]);

  const handleClose = useCallback(() => {
    stopCamera();
    setBannerMessage(null);
    onClose();
  }, [stopCamera, onClose]);

  const handleDecodedRaw = useCallback(
    (raw: string): boolean => {
      const parsed = parsePaymentQr(raw);
      if (!parsed) {
        const now = Date.now();
        const prev = lastInvalidRef.current;
        if (!prev || prev.value !== raw || now - prev.at > 2500) {
          lastInvalidRef.current = { value: raw, at: now };
          showBanner(UNSUPPORTED_QR_MESSAGE);
        }
        return false;
      }
      triggerSuccessHaptic(tgWebApp);
      stopCamera();
      setBannerMessage(null);
      onScan(parsed);
      onClose();
      return true;
    },
    [onClose, onScan, showBanner, stopCamera, tgWebApp],
  );

  // Everything the one-shot camera lifecycle needs lives in refs, so the effect below can depend
  // only on `isOpen`/`mounted`, fresh callback props from a parent re-render can never re-run it.
  const onCloseRef = useRef(onClose);
  const handleDecodedRawRef = useRef(handleDecodedRaw);
  useEffect(() => {
    onCloseRef.current = onClose;
    handleDecodedRawRef.current = handleDecodedRaw;
  });

  /** One camera attempt per open: the gate refuses while a request is pending or already done. */
  const attemptCamera = useCallback(async () => {
    const gate = attemptGateRef.current;
    if (!gate || !gate.tryBegin()) return;
    const runId = ++activeRunRef.current;
    try {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function"
      ) {
        if (activeRunRef.current === runId) {
          setCameraState("unavailable");
        }
        return;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
      } catch (err) {
        if (activeRunRef.current !== runId) return;
        const name = (err as { name?: string })?.name ?? "";
        // Denied permissions settle to the fallback UI immediately, never retried automatically.
        if (
          name === "NotAllowedError" ||
          name === "PermissionDeniedError" ||
          name === "SecurityError" ||
          name === "AbortError"
        ) {
          setCameraState("denied");
        } else {
          setCameraState("unavailable");
        }
        return;
      }

      // If closed/backgrounded while awaiting getUserMedia, stop immediately!
      if (activeRunRef.current !== runId) {
        stopMediaStream(stream);
        return;
      }

      streamRef.current = stream;
      const videoTrack = stream.getVideoTracks()[0];
      setTorchSupported(trackSupportsTorch(videoTrack));
      setTorchOn(false);

      const video = videoRef.current;
      if (!video) {
        stopMediaStream(stream);
        return;
      }

      video.srcObject = stream;
      try {
        await video.play();
      } catch {
        // Autoplay with muted + playsInline succeeds in mobile browsers; ignore transient abort
      }

      if (activeRunRef.current !== runId) {
        stopMediaStream(stream);
        return;
      }

      setCameraState("active");

      const nativeDetector = await createNativeQrDetector();
      if (activeRunRef.current !== runId) return;

      const scanFrame = async () => {
        if (activeRunRef.current !== runId) return;
        const v = videoRef.current;
        if (!v || v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0) {
          scanTimerRef.current = window.setTimeout(scanFrame, SCAN_INTERVAL_MS);
          return;
        }

        let decoded: string | null = null;
        try {
          if (nativeDetector) {
            const barcodes = await nativeDetector.detect(v);
            decoded = barcodes.find((b) => b.rawValue)?.rawValue ?? null;
          } else {
            let canvas = canvasRef.current;
            if (!canvas) {
              canvas = document.createElement("canvas");
              canvasRef.current = canvas;
            }
            const scale = Math.min(
              1,
              MAX_DECODE_DIMENSION / Math.max(v.videoWidth, v.videoHeight),
            );
            const w = Math.max(1, Math.round(v.videoWidth * scale));
            const h = Math.max(1, Math.round(v.videoHeight * scale));
            if (canvas.width !== w) canvas.width = w;
            if (canvas.height !== h) canvas.height = h;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(v, 0, 0, w, h);
              const imgData = ctx.getImageData(0, 0, w, h);
              decoded = decodeImageDataWithJsQr(imgData.data, w, h);
            }
          }
        } catch {
          // Ignore single-frame decode errors and continue scanning
        }

        if (activeRunRef.current !== runId) return;
        if (decoded && handleDecodedRawRef.current(decoded)) {
          return;
        }

        scanTimerRef.current = window.setTimeout(scanFrame, SCAN_INTERVAL_MS);
      };

      scanTimerRef.current = window.setTimeout(scanFrame, SCAN_INTERVAL_MS);
    } finally {
      gate.finish();
    }
  }, []);

  /** Explicit user retry, the only way to re-prompt besides closing and reopening the scanner. */
  const handleRetryCamera = useCallback(() => {
    attemptGateRef.current?.reset();
    setCameraState("starting");
    void attemptCamera();
  }, [attemptCamera]);

  // Manage camera lifecycle when the overlay opens/closes. Dependencies are [isOpen, mounted] plus
  // stable refs/callbacks ONLY, anything changeable here used to re-run getUserMedia on every
  // parent render, which is what stacked the native permission prompt 5+ times.
  useEffect(() => {
    if (!isOpen || !mounted) {
      attemptGateRef.current?.reset();
      releaseCameraHardware();
      return;
    }

    lastInvalidRef.current = null;
    void attemptCamera();

    // Telegram's permission dialog itself fires visibilitychange/focus events, this handler only
    // ever closes (never restarts the camera), so an in-flight or denied request can't re-prompt.
    const onVisibilityChange = () => {
      if (document.hidden) {
        stopCamera();
        onCloseRef.current();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        stopCamera();
        onCloseRef.current();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("keydown", onKeyDown);
      releaseCameraHardware();
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
        bannerTimerRef.current = null;
      }
    };
  }, [isOpen, mounted, attemptCamera, releaseCameraHardware, stopCamera]);

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
      setTorchOn(false);
    }
  };

  const handleOpenTelegramScanner = () => {
    if (!tgWebApp?.showScanQrPopup) return;
    tgWebApp.showScanQrPopup(
      { text: "Scan a Fazer or wallet address QR" },
      (rawText: string) => {
        const ok = handleDecodedRaw(rawText);
        if (ok) {
          tgWebApp.closeScanQrPopup?.();
          return true;
        }
        return false;
      },
    );
  };

  const handleGalleryFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input so choosing the same file twice still fires onChange
    e.target.value = "";
    if (!file) return;

    setIsDecodingImage(true);
    try {
      const decoded = await decodeImageFileLocally(file);
      if (!decoded) {
        showBanner("No QR code found in that image.");
        return;
      }
      handleDecodedRaw(decoded);
    } finally {
      setIsDecodingImage(false);
    }
  };

  const handleMyQr = () => {
    stopCamera();
    setBannerMessage(null);
    onClose();
    onOpenMyQr?.();
  };

  if (!mounted) return null;

  const body = (
    <>
          {/* Hidden file input for 100% local gallery QR decoding */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleGalleryFileChange}
            className="hidden"
            aria-hidden="true"
            tabIndex={-1}
          />

          {/* Live Rear Camera Feed */}
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className={`absolute inset-0 size-full object-cover transition-opacity duration-200 ${
              cameraState === "active" ? "opacity-100" : "opacity-0"
            }`}
          />

          {/* Top Control Bar (respecting safe-area-inset-top) */}
          <div
            className={`relative z-20 flex items-center px-4 pb-3 ${
              variant === "embedded" ? "justify-end" : "justify-between"
            }`}
            style={{ paddingTop: "max(1rem, env(safe-area-inset-top))" }}
          >
            {variant !== "embedded" ? (
              <button
                type="button"
                onClick={handleClose}
                aria-label="Close scanner"
                className="size-10 rounded-full bg-[#181A1F]/85 hover:bg-[#232730] border border-white/[0.12] text-white grid place-items-center backdrop-blur-md active:scale-95 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
              >
                <X className="size-5" />
              </button>
            ) : null}

            <div className="flex items-center gap-2.5">
              {torchSupported ? (
                <button
                  type="button"
                  onClick={handleToggleTorch}
                  aria-label={torchOn ? "Turn off flashlight" : "Turn on flashlight"}
                  aria-pressed={torchOn}
                  className={`size-10 rounded-full border grid place-items-center backdrop-blur-md active:scale-95 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
                    torchOn
                      ? "bg-white hover:bg-white/90 border-white text-black"
                      : "bg-[#181A1F]/85 hover:bg-[#232730] border-white/[0.12] text-white"
                  }`}
                >
                  {torchOn ? (
                    <Flashlight className="size-4.5" />
                  ) : (
                    <FlashlightOff className="size-4.5" />
                  )}
                </button>
              ) : null}

              {onOpenMyQr ? (
                <button
                  type="button"
                  onClick={handleMyQr}
                  aria-label="My QR"
                  className="h-10 px-3.5 rounded-full bg-[#181A1F]/85 hover:bg-[#232730] border border-white/[0.12] text-white text-[13px] font-medium flex items-center gap-1.5 backdrop-blur-md active:scale-95 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                >
                  <QrCode className="size-4 text-white" />
                  <span>My QR</span>
                </button>
              ) : null}
            </div>
          </div>

          {/* Center Viewfinder / Fallback Region */}
          <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-6">
            {cameraState === "denied" || cameraState === "unavailable" ? (
              <div className="w-full max-w-[320px] rounded-2xl bg-[#14161B] border border-white/[0.08] p-6 text-center space-y-4 shadow-2xl">
                <div className="size-12 mx-auto rounded-full bg-[#1C1F26] border border-white/[0.08] grid place-items-center text-[#949BA8]">
                  <CameraOff className="size-5" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-[15px] font-semibold text-[#F5F7FA]">
                    {cameraState === "denied"
                      ? "Camera permission blocked"
                      : "Camera unavailable"}
                  </h2>
                  <p className="text-[12.5px] text-[#949BA8] leading-relaxed">
                    {cameraState === "denied"
                      ? "Allow camera access in your browser or device settings, or upload a QR image from your gallery."
                      : "We couldn't access a rear camera here. Upload a saved QR screenshot instead."}
                  </p>
                </div>

                <div className="space-y-2.5 pt-1">
                  {hasTelegramScanner ? (
                    <button
                      type="button"
                      onClick={handleOpenTelegramScanner}
                      className="w-full h-11 rounded-full bg-white hover:bg-white/90 text-black text-[13.5px] font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                    >
                      <ScanLine className="size-4 text-black" />
                      <span>Use Telegram Camera</span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    disabled={isDecodingImage}
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full h-11 rounded-full bg-[#181A1F] hover:bg-[#232730] border border-white/[0.12] text-white text-[13.5px] font-medium flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                  >
                    <ImageIcon className="size-4 text-white" />
                    <span>{isDecodingImage ? "Reading QR..." : "Upload from gallery"}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleRetryCamera}
                    className="w-full h-11 rounded-full text-[#949BA8] hover:text-white text-[13px] font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                  >
                    <RefreshCw className="size-3.5" />
                    <span>Try camera again</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Viewfinder square with dimmed scrim outside */}
                <div className="relative size-[252px] sm:size-[276px] rounded-[28px] shadow-[0_0_0_9999px_rgba(11,12,16,0.62)]">
                  {/* 4 Fazer Teal Corner Brackets */}
                  <span
                    aria-hidden="true"
                    className="absolute -top-[2px] -left-[2px] size-10 border-t-[3.5px] border-l-[3.5px] border-[#33b7dd] rounded-tl-[24px] animate-pulse"
                  />
                  <span
                    aria-hidden="true"
                    className="absolute -top-[2px] -right-[2px] size-10 border-t-[3.5px] border-r-[3.5px] border-[#33b7dd] rounded-tr-[24px] animate-pulse"
                  />
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-[2px] -left-[2px] size-10 border-b-[3.5px] border-l-[3.5px] border-[#33b7dd] rounded-bl-[24px] animate-pulse"
                  />
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-[2px] -right-[2px] size-10 border-b-[3.5px] border-r-[3.5px] border-[#33b7dd] rounded-br-[24px] animate-pulse"
                  />

                  {cameraState === "starting" ? (
                    <div className="absolute inset-0 grid place-items-center text-[12.5px] text-[#949BA8]">
                      Starting camera…
                    </div>
                  ) : null}
                </div>

                {/* Action Pill directly below the scan square */}
                <div className="relative z-20 mt-7 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    disabled={isDecodingImage}
                    onClick={() => fileInputRef.current?.click()}
                    className="h-10 px-4.5 rounded-full bg-[#181A1F]/90 hover:bg-[#232730] border border-white/[0.12] text-white text-[13px] font-medium flex items-center gap-2 backdrop-blur-md active:scale-95 transition-all cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                  >
                    <ImageIcon className="size-4 text-white" />
                    <span>{isDecodingImage ? "Reading QR..." : "Upload from gallery"}</span>
                  </button>

                  {hasTelegramScanner ? (
                    <button
                      type="button"
                      onClick={handleOpenTelegramScanner}
                      className="h-10 px-4 rounded-full bg-[#181A1F]/90 hover:bg-[#232730] border border-white/[0.12] text-white text-[13px] font-medium flex items-center gap-1.5 backdrop-blur-md active:scale-95 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                    >
                      <ScanLine className="size-4 text-white" />
                      <span>Use Telegram Camera</span>
                    </button>
                  ) : null}
                </div>
              </>
            )}

            {/* Non-intrusive Unsupported / Error Banner */}
            <AnimatePresence>
              {bannerMessage ? (
                <motion.div
                  key="qr-banner"
                  role="status"
                  aria-live="polite"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 10 }}
                  transition={{ duration: 0.16 }}
                  className="relative z-20 mt-4 max-w-[330px] rounded-2xl bg-[#14161B]/95 border border-white/[0.14] px-4 py-2.5 text-center text-[12.5px] font-medium text-white flex items-center gap-2 shadow-xl backdrop-blur-md"
                >
                  <AlertCircle className="size-4 text-white/80 shrink-0" />
                  <span className="text-left leading-snug">{bannerMessage}</span>
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>

          {/* Bottom Info Strip (respecting safe-area-inset-bottom) */}
          <div
            className="relative z-20 rounded-t-[24px] bg-[#14161B]/95 border-t border-white/[0.08] px-6 pt-4 text-center backdrop-blur-md"
            style={{
              paddingBottom: "max(1.25rem, calc(env(safe-area-inset-bottom) + 0.75rem))",
            }}
          >
            <p className="text-[14.5px] font-semibold tracking-tight text-[#F5F7FA]">
              Scan any QR code to pay
            </p>
            <p className="mt-0.5 text-[12px] text-[#949BA8]">
              Fazer · EVM · Solana · USDC
            </p>
          </div>
    </>
  );

  if (variant === "embedded") {
    if (!isOpen) return null;
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Scan QR code"
        className="relative size-full flex flex-col bg-[#0B0C10] text-[#F5F7FA] select-none overflow-hidden"
      >
        {body}
      </div>
    );
  }

  return createPortal(
    <AnimatePresence>
      {isOpen ? (
        <motion.div
          key="qr-scanner-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Scan QR code"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: "easeOut" }}
          className="fixed inset-0 z-[120] flex flex-col bg-[#0B0C10] text-[#F5F7FA] select-none overflow-hidden"
        >
          {body}
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

/**
 * One deadline for every Telegram Mini App boot surface that waits on sign-in: the frame-0 splash
 * marker (head script), the landing gate's fail-safe and the splash it shows. It must outlast the
 * silent sign-in exchange (TMA_AUTH_TIMEOUT_MS = 3s) plus the session read that follows it, or the
 * splash would lift mid sign-in and flash the page behind it. Still bounded, never a dead end.
 */
export const BOOT_SPLASH_DEADLINE_MS = 5_000;

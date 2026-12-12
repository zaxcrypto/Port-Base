import { FazerBootScreen } from "@/components/fazer-boot";

/**
 * Cold-boot splash for the initial document load: SSR-streamed in the first HTML frame,
 * so the animated Fazer logo + wordmark paint before any JavaScript downloads - never a
 * blank white screen on slow networks or cold Telegram Mini App WebViews.
 */
export default function Loading() {
  return <FazerBootScreen />;
}

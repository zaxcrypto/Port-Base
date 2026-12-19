/**
 * Android detection for the WebView smoothness fallback: Chromium WebView software-composites
 * `backdrop-filter`, so heavy frosted-glass surfaces stall during scroll and sheet animations.
 * `providers.tsx` stamps `data-android-webview` on <html> when this returns true and globals.css
 * swaps blur for a crisp opaque surface. iOS WKWebView and desktop keep the exact glass look.
 */

/** True for Android Chrome, Android WebView, and Telegram's embedded Android browser. */
export function isAndroidUserAgent(ua: string): boolean {
  return /Android/i.test(ua);
}

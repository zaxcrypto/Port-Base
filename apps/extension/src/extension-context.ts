/**
 * Guards every chrome.* touch that can outlive its content-script context. After an extension reload
 * or update the old isolated world can still have DOM nodes, timers and event listeners on the page,
 * but its extension APIs throw synchronously or reject with "Extension context invalidated".
 */

export function extensionRuntimeId(): string | null {
  try {
    if (typeof chrome === "undefined") return null;
    return chrome.runtime?.id ?? null;
  } catch {
    return null;
  }
}

export function extensionContextValid(): boolean {
  return extensionRuntimeId() !== null;
}

export function extensionUrl(path: string): string | null {
  if (!extensionContextValid()) return null;
  try {
    return chrome.runtime.getURL(path);
  } catch {
    return null;
  }
}

/** Sends a best-effort runtime message. A dead context resolves to null instead of throwing. */
export function sendRuntimeMessage(message: unknown): Promise<unknown> {
  if (!extensionContextValid()) return Promise.resolve(null);
  try {
    return chrome.runtime.sendMessage(message).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}

type RuntimeMessageListener = Parameters<typeof chrome.runtime.onMessage.addListener>[0];

export function addRuntimeMessageListener(listener: RuntimeMessageListener): boolean {
  if (!extensionContextValid()) return false;
  try {
    chrome.runtime.onMessage.addListener(listener);
    return true;
  } catch {
    return false;
  }
}

export function removeRuntimeMessageListener(listener: RuntimeMessageListener): void {
  try {
    chrome.runtime?.onMessage?.removeListener(listener);
  } catch {
    // The old context is already gone, so there is no listener left to remove.
  }
}

/** Reads local extension storage fail-closed as an empty object when this context is dead. */
export function readLocalStorage(keys: string | string[]): Promise<Record<string, unknown>> {
  if (!extensionContextValid()) return Promise.resolve({});
  try {
    return chrome.storage.local.get(keys).catch(() => ({}));
  } catch {
    return Promise.resolve({});
  }
}

/** Writes local extension storage best-effort; stale contexts intentionally no-op. */
export function writeLocalStorage(values: Record<string, unknown>): Promise<void> {
  if (!extensionContextValid()) return Promise.resolve();
  try {
    return chrome.storage.local.set(values).catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

/** Removes local extension storage keys best-effort; stale contexts intentionally no-op. */
export function removeLocalStorage(keys: string | string[]): Promise<void> {
  if (!extensionContextValid()) return Promise.resolve();
  try {
    return chrome.storage.local.remove(keys).catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

/** Writes session extension storage best-effort; stale contexts intentionally no-op. */
export function writeSessionStorage(values: Record<string, unknown>): Promise<void> {
  if (!extensionContextValid()) return Promise.resolve();
  try {
    return chrome.storage.session.set(values).catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

type StorageChangedListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;

export function addStorageChangedListener(listener: StorageChangedListener): boolean {
  if (!extensionContextValid()) return false;
  try {
    chrome.storage.onChanged.addListener(listener);
    return true;
  } catch {
    return false;
  }
}

export function removeStorageChangedListener(listener: StorageChangedListener): void {
  try {
    chrome.storage?.onChanged?.removeListener(listener);
  } catch {
    // The old context is already gone, so there is no listener left to remove.
  }
}

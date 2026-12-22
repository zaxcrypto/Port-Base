/**
 * Browser-only IndexedDB vault storing unlocked E2EE private keys per user & keyVersion,
 * plus encrypted pending outbox envelopes waiting for a peer's first public key.
 * Never touches cookies or localStorage; cleared immediately on Forgot PIN reset.
 */

export interface LocalChatKeyRecord {
  userId: string;
  keyVersion: number;
  privateKeyJwk: JsonWebKey;
  publicKeyJwk: JsonWebKey;
  fingerprint: string;
}

export interface EncryptedPendingOutboxRecord {
  clientId: string;
  userId: string;
  conversationId: string;
  peerUserId: string;
  kind: "text" | "payment";
  ciphertext: string;
  iv: string;
  paymentTransferId?: string | null;
  replyToId?: string | null;
  createdAt: string;
}

const DB_NAME = "fazer-e2ee-keystore";
const DB_VERSION = 2;
const STORE_NAME = "keys";
const OUTBOX_STORE_NAME = "pending_outbox";

function openVault(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "storageKey" });
      }
      if (!db.objectStoreNames.contains(OUTBOX_STORE_NAME)) {
        db.createObjectStore(OUTBOX_STORE_NAME, { keyPath: "clientId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open E2EE keystore"));
  });
}

function versionKey(userId: string, version: number): string {
  return `${userId}:v${version}`;
}

function latestKey(userId: string): string {
  return `${userId}:latest`;
}

export async function saveLocalChatKey(record: LocalChatKeyRecord): Promise<void> {
  const db = await openVault();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put({ storageKey: versionKey(record.userId, record.keyVersion), ...record });
      store.put({ storageKey: latestKey(record.userId), ...record });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to save E2EE key"));
    });
  } finally {
    db.close();
  }
}

export async function loadLocalChatKey(userId: string): Promise<LocalChatKeyRecord | null> {
  if (typeof indexedDB === "undefined") return null;
  const db = await openVault();
  try {
    return await new Promise<LocalChatKeyRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(latestKey(userId));
      req.onsuccess = () => {
        const res = req.result as (LocalChatKeyRecord & { storageKey: string }) | undefined;
        if (!res || res.userId !== userId || res.storageKey !== latestKey(userId)) {
          resolve(null);
          return;
        }
        resolve({
          userId: res.userId,
          keyVersion: res.keyVersion,
          privateKeyJwk: res.privateKeyJwk,
          publicKeyJwk: res.publicKeyJwk,
          fingerprint: res.fingerprint,
        });
      };
      req.onerror = () => reject(req.error ?? new Error("Failed to read E2EE key"));
    });
  } finally {
    db.close();
  }
}

export async function loadLocalChatKeyByVersion(userId: string, version: number): Promise<LocalChatKeyRecord | null> {
  if (typeof indexedDB === "undefined") return null;
  const db = await openVault();
  try {
    return await new Promise<LocalChatKeyRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(versionKey(userId, version));
      req.onsuccess = () => {
        const res = req.result as (LocalChatKeyRecord & { storageKey: string }) | undefined;
        if (!res || res.userId !== userId || res.keyVersion !== version || res.storageKey !== versionKey(userId, version)) {
          resolve(null);
          return;
        }
        resolve({
          userId: res.userId,
          keyVersion: res.keyVersion,
          privateKeyJwk: res.privateKeyJwk,
          publicKeyJwk: res.publicKeyJwk,
          fingerprint: res.fingerprint,
        });
      };
      req.onerror = () => reject(req.error ?? new Error("Failed to read E2EE key version"));
    });
  } finally {
    db.close();
  }
}

export async function clearAllLocalChatKeys(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openVault();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_NAME, OUTBOX_STORE_NAME], "readwrite");
        tx.objectStore(STORE_NAME).clear();
        tx.objectStore(OUTBOX_STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error("Failed to wipe E2EE vault"));
      });
    } finally {
      db.close();
    }
  } catch {
    // IndexedDB may be unavailable or locked during restricted sign-out flows.
  }
}

export async function clearLocalChatKeys(userId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openVault();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, OUTBOX_STORE_NAME], "readwrite");
      const keyStore = tx.objectStore(STORE_NAME);
      const outboxStore = tx.objectStore(OUTBOX_STORE_NAME);

      const keysReq = keyStore.getAllKeys();
      keysReq.onsuccess = () => {
        const prefix = `${userId}:`;
        for (const key of keysReq.result) {
          if (typeof key === "string" && key.startsWith(prefix)) {
            keyStore.delete(key);
          }
        }
      };

      const outboxReq = outboxStore.getAll();
      outboxReq.onsuccess = () => {
        const rows = (outboxReq.result ?? []) as EncryptedPendingOutboxRecord[];
        for (const row of rows) {
          if (row.userId === userId) {
            outboxStore.delete(row.clientId);
          }
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to clear E2EE keys"));
    });
  } finally {
    db.close();
  }
}

export async function savePendingOutboxItem(record: EncryptedPendingOutboxRecord): Promise<void> {
  const db = await openVault();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(OUTBOX_STORE_NAME, "readwrite");
      tx.objectStore(OUTBOX_STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to save pending message"));
    });
  } finally {
    db.close();
  }
}

export async function loadPendingOutboxForUser(userId: string): Promise<EncryptedPendingOutboxRecord[]> {
  if (typeof indexedDB === "undefined") return [];
  const db = await openVault();
  try {
    return await new Promise<EncryptedPendingOutboxRecord[]>((resolve, reject) => {
      const tx = db.transaction(OUTBOX_STORE_NAME, "readonly");
      const req = tx.objectStore(OUTBOX_STORE_NAME).getAll();
      req.onsuccess = () => {
        const rows = ((req.result ?? []) as EncryptedPendingOutboxRecord[])
          .filter((r) => r.userId === userId)
          .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
        resolve(rows);
      };
      req.onerror = () => reject(req.error ?? new Error("Failed to read pending outbox"));
    });
  } finally {
    db.close();
  }
}

export async function loadPendingOutboxForConversation(
  userId: string,
  conversationId: string,
): Promise<EncryptedPendingOutboxRecord[]> {
  const all = await loadPendingOutboxForUser(userId);
  return all.filter((r) => r.conversationId === conversationId);
}

export async function deletePendingOutboxItem(clientId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openVault();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(OUTBOX_STORE_NAME, "readwrite");
      tx.objectStore(OUTBOX_STORE_NAME).delete(clientId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to delete pending outbox item"));
    });
  } finally {
    db.close();
  }
}

export async function clearPendingOutboxForConversation(userId: string, conversationId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openVault();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(OUTBOX_STORE_NAME, "readwrite");
      const store = tx.objectStore(OUTBOX_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result ?? []) as EncryptedPendingOutboxRecord[];
        for (const row of rows) {
          if (row.userId === userId && row.conversationId === conversationId) {
            store.delete(row.clientId);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to clear pending conversation outbox"));
    });
  } finally {
    db.close();
  }
}

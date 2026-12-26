"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname } from "next/navigation";
import {
  buildKeyPairTag,
  computeSafetyNumber,
  decryptChatPayload,
  deriveConversationKey,
  deriveSelfOutboxKey,
  encryptChatPayload,
  generateIdentityKeyPair,
  unwrapPrivateKeyWithPin,
  wrapPrivateKeyWithPin,
  type DecryptedChatPayload,
  type EncryptedKeyBackup,
} from "@/lib/chat-crypto";
import {
  clearPendingOutboxForConversation,
  deletePendingOutboxItem,
  loadLocalChatKey,
  loadLocalChatKeyByVersion,
  loadPendingOutboxForConversation,
  loadPendingOutboxForUser,
  saveLocalChatKey,
  savePendingOutboxItem,
  type EncryptedPendingOutboxRecord,
  type LocalChatKeyRecord,
} from "@/lib/chat-keystore";
import { dedupedJsonMeta, invalidateSharedFetch } from "@/lib/api/shared-fetch";
import {
  APP_LOCK_EVENT,
  APP_LOCK_EXTERNAL_EVENT,
  APP_LOCK_STORAGE_KEY,
  parseSharedAppLockState,
  readSharedAppLockState,
} from "@/lib/app-lock-state";
import { shouldConnectChatStream } from "@/lib/chat-stream";
import { createVisibilitySseController } from "@/lib/sse-visibility";
import { onClientStateReset } from "@/lib/client-state-reset";
import { isMinimalExtensionWindow } from "@/lib/focused-pay";
import {
  clearChatCaches,
  inboxRowToConversation,
  readChatCacheUserId,
  readInboxCache,
  writeChatCacheUserId,
  writeInboxCache,
} from "./inbox-cache";
import {
  formatClock,
  formatDateGroup,
  formatInboxTime,
  mapApiConversation,
  parseConversationsResponse,
  previewTextFor,
  type ApiConversationRow,
  type ApiMessageEnvelope,
} from "./conversation-map";
import { mergeChatMessages } from "./message-merge";
import { isUuid } from "@/lib/uuid";
import {
  dedupeKeyed,
  loadFirstMessagePage,
  MESSAGE_LOAD_TIMEOUT_MS,
  MESSAGE_PIPELINE_TIMEOUT_MS,
  shouldRetryFirstPageLoad,
  withThreadLoadError,
  withTimeout,
} from "./thread-load";
import type {
  BlockedAccountItem,
  ChatAutoDeleteOption,
  ChatConversation,
  ChatE2eeStatus,
  ChatFriend,
  ChatMessage,
  ChatPaymentData,
  ChatSettingsState,
} from "./types";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Process-level cache of successfully decrypted payloads, keyed by the exact ciphertext+iv
 * pair (unique per encryption because every message carries a fresh random IV). Once any
 * envelope has been decrypted - in this thread, in the inbox preview, or after a reload -
 * no later poll, SSE echo, or reconciliation can ever downgrade it to the undecryptable
 * placeholder: the cache hit skips re-derivation entirely, so transient vault, peer-key,
 * or bootstrap hiccups are invisible to already-read messages. FIFO-bounded; entries are
 * ciphertext bytes, never plaintext at rest beyond the lifetime of the tab.
 */
const DECRYPTED_PAYLOAD_CACHE_LIMIT = 1000;
const decryptedPayloadCache = new Map<string, DecryptedChatPayload>();

function cachedDecryptedPayload(ciphertext: string, iv: string): DecryptedChatPayload | undefined {
  const key = ciphertext + ":" + iv;
  const hit = decryptedPayloadCache.get(key);
  if (hit) {
    // refresh recency so hot threads survive eviction
    decryptedPayloadCache.delete(key);
    decryptedPayloadCache.set(key, hit);
  }
  return hit;
}

function rememberDecryptedPayload(ciphertext: string, iv: string, payload: DecryptedChatPayload): void {
  const key = ciphertext + ":" + iv;
  decryptedPayloadCache.delete(key);
  decryptedPayloadCache.set(key, payload);
  while (decryptedPayloadCache.size > DECRYPTED_PAYLOAD_CACHE_LIMIT) {
    const oldest = decryptedPayloadCache.keys().next();
    if (oldest.done) break;
    decryptedPayloadCache.delete(oldest.value);
  }
}

/** Same-browser mutex for identity-key writes, covering every open Fazer tab at this origin. */
async function withChatKeyMutationLock<T>(userId: string, run: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    try {
      return await navigator.locks.request(`fazer-chat-key-write:${userId}`, { mode: "exclusive" }, run);
    } catch {
      // Lock rejection must not invent a second write path; callers surface a retryable failure.
      throw new Error("CHAT_KEY_WRITE_LOCKED");
    }
  }
  return run();
}

type ChatKeysApiResponse = {
  userId?: string;
  activeKeyVersion: number | null;
  fingerprint: string | null;
  publicKeys?: Record<number, JsonWebKey>;
  backup?: (EncryptedKeyBackup & { keyVersion: number }) | null;
};

/**
 * The per-user server pepper for v2 key backups, cached in memory for the session: the endpoint is
 * hard rate-limited (it is the only online oracle for PIN guesses), so repeat unlocks in one
 * session must not burn the budget. Never persisted - a fresh browser fetches it again, which is
 * exactly the online trip an offline attacker with the database can never make.
 */
let backupPepperCache: string | null = null;
let backupPepperInflight: Promise<string | null> | null = null;

async function fetchBackupPepper(): Promise<string | null> {
  if (backupPepperCache) return backupPepperCache;
  backupPepperInflight ??= (async () => {
    try {
      const res = await fetch("/api/chat/keys/backup-pepper", { method: "POST" }).catch(() => null);
      if (!res?.ok) return null;
      const body = (await res.json().catch(() => null)) as { pepper?: string } | null;
      if (typeof body?.pepper === "string" && /^[0-9a-f]{64}$/.test(body.pepper)) {
        backupPepperCache = body.pepper;
        return body.pepper;
      }
      return null;
    } finally {
      backupPepperInflight = null;
    }
  })();
  return backupPepperInflight;
}

const DEFAULT_SETTINGS: ChatSettingsState = {
  chatNotifications: true,
  callNotifications: true,
  paymentNotifications: true,
  receiveAudioCalls: true,
  allowedCallersOnly: false,
  allowedCallerHandles: [],
  showOnlineStatus: true,
  sendReadReceipts: true,
  autoDeleteTime: "off",
  newChatsFrom: "everyone",
  hasLockPin: false,
};

interface ChatContextType {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  isMinimized: boolean;
  setIsMinimized: (min: boolean) => void;
  activeConversationId: string | null;
  setActiveConversationId: (id: string | null) => void;
  conversations: ChatConversation[];
  setConversations: React.Dispatch<React.SetStateAction<ChatConversation[]>>;
  activeConversation: ChatConversation | null;
  currentUserId: string | null;
  e2eeStatus: ChatE2eeStatus;
  myFingerprint: string | null;
  myKeyVersion: number | null;
  getConversationCryptoKey: (
    conversationId: string,
    peerId: string,
    peerPublicKeys: Record<number, JsonWebKey> | undefined,
    myVersion: number,
    peerVersion: number,
  ) => Promise<CryptoKey | null>;
  subscribeChatEvents: (
    listener: (payload: {
      type: string;
      conversationId?: string;
      messageId?: string;
      userId?: string;
      data?: Record<string, unknown>;
    }) => void,
  ) => () => void;
  isLoadingConversations: boolean;
  conversationsLoadError: boolean;
  settings: ChatSettingsState;
  /** Whether voice calls are enabled for the signed-in user under admin runtime config. */
  callsEnabled: boolean;
  blockedUsers: BlockedAccountItem[];
  totalUnreadCount: number;
  openChat: (conversationId?: string) => void;
  closeChat: () => void;
  isBottomNavVisibleInChat: boolean;
  setIsBottomNavVisibleInChat: (visible: boolean) => void;
  refreshConversations: () => Promise<void>;
  loadMessages: (conversationId: string) => Promise<void>;
  /** Retry after a stuck/failed first page: re-kicks the E2EE bootstrap (auth recovery) AND the load. */
  retryThreadLoad: (conversationId: string) => void;
  loadOlderMessages: (conversationId: string) => Promise<void>;
  startConversation: (peer: {
    peerUserId?: string;
    peerUsername?: string;
    preview?: {
      name: string;
      handle: string;
      avatar: string;
      isVerified?: boolean;
    };
  }) => Promise<ChatConversation | null>;
  sendMessage: (
    conversationId: string,
    text: string,
    replyTo?: ChatMessage["replyTo"],
  ) => Promise<void>;
  resendMessage: (conversationId: string, clientId: string) => Promise<void>;
  sendPaymentMessage: (
    conversationId: string,
    payment: ChatPaymentData,
  ) => Promise<void>;
  editMessage: (conversationId: string, messageId: string, newText: string) => Promise<void>;
  deleteMessage: (conversationId: string, messageId: string, scope: "me" | "everyone") => Promise<void>;
  togglePinMessage: (conversationId: string, messageId: string, isPinned: boolean) => Promise<void>;
  toggleBookmarkMessage: (conversationId: string, messageId: string, isBookmarked: boolean) => Promise<void>;
  updateConversationState: (
    conversationId: string,
    patch: {
      action?: "clear" | "delete" | "read" | "delivered";
      isPinned?: boolean;
      isMuted?: boolean;
      isArchived?: boolean;
      isLocked?: boolean;
      /** Required server-side when unlocking or deleting a locked conversation. */
      lockPin?: string;
      autoDeleteTime?: ChatAutoDeleteOption;
    },
  ) => Promise<Response | void>;
  sendTyping: (conversationId: string, isTyping: boolean) => void;
  updateSettings: (patch: Partial<Omit<ChatSettingsState, "hasLockPin">>) => Promise<void>;
  setChatLockPin: (pin: string, currentPin?: string) => Promise<{ ok: boolean; error?: string }>;
  verifyChatLockPin: (pin: string) => Promise<boolean>;
  removeChatLockPin: (pin: string) => Promise<{ ok: boolean; error?: string }>;
  /** Clears the server-side chat-lock cookie so the Locked Chats folder seals again. */
  lockChatFolder: () => Promise<void>;
  blockUser: (userId: string) => Promise<void>;
  unblockUser: (userId: string) => Promise<void>;
  setupE2eePin: (pin: string) => Promise<{ ok: boolean; error?: string }>;
  unlockE2eePin: (pin: string) => Promise<{ ok: boolean; error?: string }>;
  changeE2eePin: (newPin: string) => Promise<{ ok: boolean; error?: string }>;
  resetE2eePin: (newPin: string) => Promise<{ ok: boolean; error?: string }>;
  getSafetyNumber: (friend: ChatFriend) => Promise<string | null>;
  /** Registers an embedded chat surface (e.g. ChatDrawer on /wallet) so E2EE bootstrap runs outside /chat. */
  registerChatSurface: () => () => void;
}

const ChatContext = createContext<ChatContextType | null>(null);

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [isOpen, setIsOpen] = useState(false);
  const [mountedSurfaceCount, setMountedSurfaceCount] = useState(0);
  const registerChatSurface = useCallback(() => {
    setMountedSurfaceCount((n) => n + 1);
    return () => setMountedSurfaceCount((n) => Math.max(0, n - 1));
  }, []);
  // Chat networking (E2EE bootstrap, inbox refresh, settings/blocks, ICE prewarm) is gated on
  // the user actually opening a chat surface: the provider mounts at the app root, so firing
  // these on cold open cost a burst of /api/chat/* requests on every visit before the user
  // ever touched Messages. Embedded drawers (ChatDrawer on /wallet or MobileMoreDrawer) live
  // on non-/chat routes, so they register via registerChatSurface() on mount.
  const CHAT_FOCUS_REFRESH_COOLDOWN_MS = 60_000;

  const isChatSurfaceOpen = Boolean(pathname?.startsWith("/chat") || isOpen || mountedSurfaceCount > 0);
  const isChatSurfaceOpenRef = useRef(isChatSurfaceOpen);
  useEffect(() => {
    isChatSurfaceOpenRef.current = isChatSurfaceOpen;
  }, [isChatSurfaceOpen]);
  const [isMinimized, setIsMinimized] = useState(false);
  const [activeConversationId, setActiveConversationIdRaw] = useState<string | null>(null);
  const [isBottomNavVisibleInChat, setIsBottomNavVisibleInChat] = useState(false);

  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [isDocumentVisible, setIsDocumentVisible] = useState(() =>
    typeof document === "undefined" ? true : document.visibilityState === "visible",
  );
  const [appLockedOverride, setAppLockedOverride] = useState<boolean | null>(null);
  const [e2eeStatus, setE2eeStatus] = useState<ChatE2eeStatus>("idle");
  const [myKey, setMyKey] = useState<LocalChatKeyRecord | null>(null);
  const [serverBackup, setServerBackup] = useState<(EncryptedKeyBackup & { keyVersion: number }) | null>(null);
  const [serverPublicKeys, setServerPublicKeys] = useState<Record<number, JsonWebKey>>({});
  const [isLoadingConversations, setIsLoadingConversations] = useState(false);
  const [conversationsLoadError, setConversationsLoadError] = useState(false);

  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [settings, setSettings] = useState<ChatSettingsState>(DEFAULT_SETTINGS);
  const [callsEnabled, setCallsEnabled] = useState(false);
  const [blockedUsers, setBlockedUsers] = useState<BlockedAccountItem[]>([]);

  const myKeyRef = useRef<LocalChatKeyRecord | null>(null);
  const currentUserIdRef = useRef<string | null>(null);
  const activeConvIdRef = useRef<string | null>(null);
  const conversationsRef = useRef<ChatConversation[]>([]);
  const e2eeStatusRef = useRef<ChatE2eeStatus>("idle");
  const hasServerKeyRef = useRef(false);

  useEffect(() => {
    myKeyRef.current = myKey;
    currentUserIdRef.current = currentUserId;
    activeConvIdRef.current = activeConversationId;
    conversationsRef.current = conversations;
    e2eeStatusRef.current = e2eeStatus;
  }, [myKey, currentUserId, activeConversationId, conversations, e2eeStatus]);

  // Seed the inbox from the last session's cache BEFORE first paint, Messages opens
  // on real rows at ~0ms while the network refresh merges silently behind it.
  const inboxSeededRef = useRef(false);
  useLayoutEffect(() => {
    if (inboxSeededRef.current) return;
    inboxSeededRef.current = true;
    const cachedUid = readChatCacheUserId();
    if (!cachedUid) return;
    const cached = readInboxCache(cachedUid);
    if (cached?.length) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- layout effect paints cached rows before the first frame; a lazy useState init would mismatch SSR skeleton HTML
      setConversations((prev) => (prev.length > 0 ? prev : cached.map(inboxRowToConversation)));
    }
  }, []);

  const derivedKeyCacheRef = useRef<Map<string, CryptoKey>>(new Map());
  const receiptFlushTimersRef = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; action: "read" | "delivered" }>());
  const chatEventSubscribersRef = useRef<
    Set<(payload: { type: string; conversationId?: string; messageId?: string; userId?: string; data?: Record<string, unknown> }) => void>
  >(new Set());
  const selfOutboxKeyCacheRef = useRef<{ userId: string; version: number; key: CryptoKey } | null>(null);
  const flushingConvsRef = useRef<Set<string>>(new Set());
  const olderInflightRef = useRef<Set<string>>(new Set());
  const messagesInflightRef = useRef<Map<string, Promise<void>>>(new Map());
  const refreshInflightRef = useRef<Promise<void> | null>(null);
  // Live when the chat SSE is open: while connected, focus/visibility wakes skip the inbox
  // refetch entirely because the stream already delivers every mutation event.
  const chatStreamConnectedRef = useRef(false);
  const lastConversationsRefreshAtRef = useRef(0);
  const refreshQueuedRef = useRef(false);
  const e2eeInitRef = useRef<Promise<void> | null>(null);
  const e2eeInitStartedAtRef = useRef(0);
  const e2eeRetryCountRef = useRef(0);
  const e2eeRetryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingConvCreationsRef = useRef<Map<string, Promise<ChatConversation | null>>>(new Map());
  const peerKeysInflightRef = useRef<Map<string, Promise<ChatKeysApiResponse | null>>>(new Map());
  const typingTimeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const lastTypingSentRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    return onClientStateReset(() => {
      setIsOpen(false);
      setIsMinimized(false);
      setActiveConversationIdRaw(null);
      setCurrentUserId(null);
      currentUserIdRef.current = null;
      setMyKey(null);
      myKeyRef.current = null;
      setE2eeStatus("idle");
      e2eeStatusRef.current = "idle";
      setServerBackup(null);
      setServerPublicKeys({});
      setConversations([]);
      conversationsRef.current = [];
      setSettings(DEFAULT_SETTINGS);
      setCallsEnabled(false);
      setBlockedUsers([]);
      derivedKeyCacheRef.current.clear();
      selfOutboxKeyCacheRef.current = null;
      messagesInflightRef.current.clear();
      pendingConvCreationsRef.current.clear();
      peerKeysInflightRef.current.clear();
      refreshInflightRef.current = null;
      e2eeInitRef.current = null;
      invalidateSharedFetch("/api/chat/keys", { dropInflight: true });
      hasServerKeyRef.current = false;
      e2eeRetryCountRef.current = 0;
      if (e2eeRetryTimerRef.current !== undefined) {
        clearTimeout(e2eeRetryTimerRef.current);
        e2eeRetryTimerRef.current = undefined;
      }
    });
  }, []);

  const getSelfOutboxKey = useCallback(async (): Promise<CryptoKey | null> => {
    const uid = currentUserIdRef.current;
    const activeKey = myKeyRef.current;
    if (!uid || !activeKey) return null;
    const cached = selfOutboxKeyCacheRef.current;
    if (cached && cached.userId === uid && cached.version === activeKey.keyVersion) {
      return cached.key;
    }
    const key = await deriveSelfOutboxKey(activeKey.privateKeyJwk, activeKey.publicKeyJwk, uid);
    selfOutboxKeyCacheRef.current = { userId: uid, version: activeKey.keyVersion, key };
    return key;
  }, []);

  const fetchPeerKeys = useCallback(async (peerId: string): Promise<ChatKeysApiResponse | null> => {
    const existing = peerKeysInflightRef.current.get(peerId);
    if (existing) return existing;
    const request = (async () => {
      const res = await fetch(`/api/chat/keys?userId=${encodeURIComponent(peerId)}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(MESSAGE_LOAD_TIMEOUT_MS),
      }).catch(() => null);
      if (!res?.ok) return null;
      return (await res.json().catch(() => null)) as ChatKeysApiResponse | null;
    })();
    peerKeysInflightRef.current.set(peerId, request);
    try {
      return await request;
    } finally {
      if (peerKeysInflightRef.current.get(peerId) === request) {
        peerKeysInflightRef.current.delete(peerId);
      }
    }
  }, []);

  const getConversationCryptoKey = useCallback(
    async (
      conversationId: string,
      peerId: string,
      peerPublicKeys: Record<number, JsonWebKey> | undefined,
      myVersion: number,
      peerVersion: number,
    ): Promise<CryptoKey | null> => {
      if (e2eeInitRef.current) {
        // Wait for the in-flight bootstrap so freshly keyed sessions don't flash undecryptable
        // rows - but never forever: a bounded race, so a bootstrap stuck for ANY reason
        // degrades to a failed-closed decrypt instead of pinning the thread pipeline.
        await withTimeout(
          e2eeInitRef.current.catch(() => undefined),
          MESSAGE_LOAD_TIMEOUT_MS,
          "E2EE bootstrap wait timed out",
        ).catch(() => undefined);
      }
      const uid = currentUserIdRef.current;
      const activeKey = myKeyRef.current;
      if (!uid) return null;

      const cacheKey = `${conversationId}:${myVersion}:${peerVersion}`;
      const cached = derivedKeyCacheRef.current.get(cacheKey);
      if (cached) return cached;

      const peerKeysRecord = peerPublicKeys as Record<string, JsonWebKey> | undefined;
      let peerPub = peerPublicKeys?.[peerVersion] ?? peerKeysRecord?.[String(peerVersion)] ?? null;
      if (!peerPub) {
        // Message envelopes bind the exact key versions in their AAD. Substituting the newest
        // fallback key here can never decrypt those envelopes, so fetch the peer's full key
        // history and use only the exact version; parallel rows share the in-flight request.
        const fresh = await fetchPeerKeys(peerId);
        const freshKeysRecord = fresh?.publicKeys as Record<string, JsonWebKey> | undefined;
        peerPub = fresh?.publicKeys?.[peerVersion] ?? freshKeysRecord?.[String(peerVersion)] ?? null;
      }
      if (!peerPub) return null;

      let myPrivJwk: JsonWebKey | null =
        activeKey?.keyVersion === myVersion ? activeKey.privateKeyJwk : null;
      if (!myPrivJwk) {
        const historical = await loadLocalChatKeyByVersion(uid, myVersion).catch(() => null);
        myPrivJwk = historical?.privateKeyJwk ?? null;
      }
      if (!myPrivJwk) {
        const latestLocal = await loadLocalChatKey(uid).catch(() => null);
        if (latestLocal?.keyVersion === myVersion) {
          myPrivJwk = latestLocal.privateKeyJwk;
        }
      }
      if (!myPrivJwk) return null;

      const tag = buildKeyPairTag(uid, myVersion, peerId, peerVersion);
      const derived = await deriveConversationKey(myPrivJwk, peerPub, conversationId, tag);
      derivedKeyCacheRef.current.set(cacheKey, derived);
      return derived;
    },
    [fetchPeerKeys],
  );

  const subscribeChatEvents = useCallback(
    (listener: (payload: {
      type: string;
      conversationId?: string;
      messageId?: string;
      userId?: string;
      data?: Record<string, unknown>;
    }) => void) => {
      chatEventSubscribersRef.current.add(listener);
      return () => {
        chatEventSubscribersRef.current.delete(listener);
      };
    },
    [],
  );

  const decryptEnvelope = useCallback(
    async (
      env: ApiMessageEnvelope,
      friend: ChatFriend,
    ): Promise<ChatMessage> => {
      const uid = currentUserIdRef.current;
      const isOutgoing = env.senderId === uid;
      const base: ChatMessage = {
        id: env.id,
        clientId: env.clientId ?? undefined,
        senderId: isOutgoing ? "me" : friend.id,
        kind: env.kind,
        timestamp: formatClock(env.createdAt),
        createdAtIso: env.createdAt,
        dateGroup: formatDateGroup(env.createdAt),
        isOutgoing,
        status: isOutgoing
          ? env.readAt
            ? "read"
            : env.deliveredAt
              ? "delivered"
              : "sent"
          : undefined,
        isEdited: Boolean(env.editedAt),
        isPinned: Boolean(env.isPinned),
        isBookmarked: Boolean(env.isBookmarked),
        isDeleted: Boolean(env.deletedAt),
        expiresAt: env.expiresAt ?? null,
        payment: env.payment ?? undefined,
        call: env.call ?? undefined,
      };

      if (env.kind === "system") {
        return {
          ...base,
          text: env.call
            ? ""
            : isOutgoing
              ? "You reset your encryption keys."
              : `Security code with ${friend.name} changed.`,
        };
      }

      if (env.deletedAt) {
        return { ...base, text: "This message was deleted", payment: undefined };
      }

      if (!env.ciphertext || !env.iv) {
        return env.payment ? { ...base, kind: "payment", payment: env.payment, text: undefined } : base;
      }

      const peerId = friend.userId ?? friend.id;
      const myVer = isOutgoing ? env.senderKeyVersion : env.recipientKeyVersion;
      const peerVer = isOutgoing ? env.recipientKeyVersion : env.senderKeyVersion;

      try {
        const cachedPayload = cachedDecryptedPayload(env.ciphertext, env.iv);
        if (cachedPayload) {
          return {
            ...base,
            text: cachedPayload.text,
            replyTo: cachedPayload.replyTo,
            // Payment cards must only render from server-verified envelopes, never attacker-controlled E2EE payloads.
            payment: env.payment ?? undefined,
          };
        }
        const key = await getConversationCryptoKey(
          env.conversationId,
          peerId,
          friend.publicKeys,
          myVer,
          peerVer,
        );
        if (!key) {
          if (env.payment) {
            return { ...base, kind: "payment", payment: env.payment, text: undefined };
          }
          return { ...base, text: "Encrypted message", decryptError: true };
        }
        const tag = buildKeyPairTag(uid!, myVer, peerId, peerVer);
        const aad = `${env.conversationId}:${env.senderId}:${tag}`;
        const payload = await decryptChatPayload(key, env.ciphertext, env.iv, aad);
        rememberDecryptedPayload(env.ciphertext, env.iv, payload);
        return {
          ...base,
          text: payload.text,
          replyTo: payload.replyTo,
          // Payment cards must only render from server-verified envelopes, never attacker-controlled E2EE payloads.
          payment: env.payment ?? undefined,
        };
      } catch {
        if (env.payment) {
          return { ...base, kind: "payment", payment: env.payment, text: undefined };
        }
        return { ...base, text: "Encrypted message", decryptError: true };
      }
    },
    [getConversationCryptoKey],
  );

  const refreshSettingsAndBlocks = useCallback(async () => {
    // Best-effort hydration: every caller fires and forgets, so a timeout or network drop
    // must never surface as an unhandled rejection.
    const [settingsRes, blocksRes] = await Promise.all([
      fetch("/api/chat/settings", { cache: "no-store", signal: AbortSignal.timeout(MESSAGE_LOAD_TIMEOUT_MS) }).catch(() => null),
      fetch("/api/chat/blocks", { cache: "no-store", signal: AbortSignal.timeout(MESSAGE_LOAD_TIMEOUT_MS) }).catch(() => null),
    ]);
    if (settingsRes?.ok) {
      const sJson = (await settingsRes.json().catch(() => null)) as { settings: ChatSettingsState; callsEnabled?: boolean } | null;
      if (sJson) {
        setSettings(sJson.settings);
        if (typeof sJson.callsEnabled === "boolean") setCallsEnabled(sJson.callsEnabled);
      }
    }
    if (blocksRes?.ok) {
      const bJson = (await blocksRes.json().catch(() => null)) as { blocked: BlockedAccountItem[] } | null;
      if (bJson) setBlockedUsers(bJson.blocked);
    }
  }, []);

  const decryptPendingRecords = useCallback(
    async (records: EncryptedPendingOutboxRecord[]): Promise<ChatMessage[]> => {
      if (records.length === 0) return [];
      const selfKey = await getSelfOutboxKey().catch(() => null);
      if (!selfKey) return [];
      const out: ChatMessage[] = [];
      for (const rec of records) {
        try {
          const payload = await decryptChatPayload(
            selfKey,
            rec.ciphertext,
            rec.iv,
            `outbox:${rec.conversationId}:${rec.clientId}`,
          );
          out.push({
            id: `pending-${rec.clientId}`,
            clientId: rec.clientId,
            senderId: "me",
            kind: rec.kind,
            text: payload.text,
            replyTo: payload.replyTo,
            payment: payload.payment,
            timestamp: formatClock(rec.createdAt),
            createdAtIso: rec.createdAt,
            dateGroup: formatDateGroup(rec.createdAt),
            isOutgoing: true,
            status: "waiting_peer",
          });
        } catch {
          // Ignore stale or unrecoverable local outbox item
        }
      }
      return out;
    },
    [getSelfOutboxKey],
  );

  const flushPendingOutboxForConversation = useCallback(
    async (
      conversationId: string,
      peerId: string,
      peerKeyVersion: number,
      peerPublicKeys: Record<number, JsonWebKey>,
    ): Promise<void> => {
      const uid = currentUserIdRef.current;
      const activeKey = myKeyRef.current;
      if (!uid || !activeKey || !peerPublicKeys[peerKeyVersion]) return;
      if (flushingConvsRef.current.has(conversationId)) return;

      flushingConvsRef.current.add(conversationId);
      try {
        const pending = await loadPendingOutboxForConversation(uid, conversationId).catch(() => []);
        if (pending.length === 0) return;

        const selfKey = await getSelfOutboxKey().catch(() => null);
        const cryptoKey = await getConversationCryptoKey(
          conversationId,
          peerId,
          peerPublicKeys,
          activeKey.keyVersion,
          peerKeyVersion,
        ).catch(() => null);
        if (!selfKey || !cryptoKey) return;

        const tag = buildKeyPairTag(uid, activeKey.keyVersion, peerId, peerKeyVersion);
        const aad = `${conversationId}:${uid}:${tag}`;

        for (const rec of pending) {
          let payload: DecryptedChatPayload;
          try {
            payload = await decryptChatPayload(
              selfKey,
              rec.ciphertext,
              rec.iv,
              `outbox:${rec.conversationId}:${rec.clientId}`,
            );
          } catch {
            await deletePendingOutboxItem(rec.clientId).catch(() => {});
            continue;
          }

          const encrypted = await encryptChatPayload(cryptoKey, payload, aad);
          const res = await fetch(`/api/chat/conversations/${conversationId}/messages`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              kind: rec.kind,
              ciphertext: encrypted.ciphertext,
              iv: encrypted.iv,
              senderKeyVersion: activeKey.keyVersion,
              recipientKeyVersion: peerKeyVersion,
              clientId: rec.clientId,
              replyToId: rec.replyToId ?? null,
              paymentTransferId: rec.paymentTransferId ?? null,
            }),
          });

          if (!res.ok) {
            break;
          }

          const data = (await res.json()) as { message: ApiMessageEnvelope };
          await deletePendingOutboxItem(rec.clientId).catch(() => {});
          setConversations((prev) =>
            prev.map((c) =>
              c.id === conversationId
                ? {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.clientId === rec.clientId || m.id === `pending-${rec.clientId}`
                        ? {
                            ...m,
                            id: data.message.id,
                            status: data.message.deliveredAt ? "delivered" : "sent",
                            expiresAt: data.message.expiresAt ?? null,
                          }
                        : m,
                    ),
                  }
                : c,
            ),
          );
        }
      } finally {
        flushingConvsRef.current.delete(conversationId);
      }
    },
    [getConversationCryptoKey, getSelfOutboxKey],
  );

  const flushAllPendingOutbox = useCallback(
    async (convs: ChatConversation[]): Promise<void> => {
      const uid = currentUserIdRef.current;
      if (!uid || !myKeyRef.current) return;
      const allPending = await loadPendingOutboxForUser(uid).catch(() => []);
      if (allPending.length === 0) return;

      const convIdsWithPending = new Set(allPending.map((r) => r.conversationId));
      for (const conv of convs) {
        if (!convIdsWithPending.has(conv.id)) continue;
        const peerId = conv.friend.userId ?? conv.friend.id;
        const peerKeyVersion = conv.friend.activeKeyVersion ?? null;
        const peerPublicKeys = conv.friend.publicKeys;
        if (peerKeyVersion && peerPublicKeys?.[peerKeyVersion]) {
          void flushPendingOutboxForConversation(conv.id, peerId, peerKeyVersion, peerPublicKeys);
        }
      }
    },
    [flushPendingOutboxForConversation],
  );

  /**
   * One inbox fetch: hydrates every row's decrypted preview + pending outbox. Every failure
   * (timeout, non-OK, non-JSON, decrypt) lands in `conversationsLoadError`, which renders a
   * Retry, a hung fetch can no longer pin the inbox skeletons forever.
   */
  const refreshConversationsOnce = useCallback(async () => {
    const uid = currentUserIdRef.current;
    if (!uid) return;
    lastConversationsRefreshAtRef.current = Date.now();
    const fetchList = () =>
      fetch("/api/chat/conversations", {
        cache: "no-store",
        signal: AbortSignal.timeout(MESSAGE_LOAD_TIMEOUT_MS),
      });
    try {
      let res = await fetchList().catch(() => null);
      if (!res || res.status >= 500) {
        // One quick retry absorbs a dropped WebView socket or a cold-start 5xx.
        await sleep(600);
        res = await fetchList().catch(() => null);
      }
      if (!res?.ok) {
        setConversationsLoadError(true);
        return;
      }
      const [rows, allPending] = await Promise.all([
        res.json().then(parseConversationsResponse),
        loadPendingOutboxForUser(uid).catch(() => [] as EncryptedPendingOutboxRecord[]),
      ]);
      const existingById = new Map(conversationsRef.current.map((c) => [c.id, c]));
      const pendingByConv = new Map<string, EncryptedPendingOutboxRecord[]>();
      for (const rec of allPending) {
        const list = pendingByConv.get(rec.conversationId) ?? [];
        list.push(rec);
        pendingByConv.set(rec.conversationId, list);
      }

      // Paint the thread list on metadata alone, then hydrate encrypted previews
      // row by row: a slow peer-key fetch or heavy decrypt must never hold back the
      // whole inbox. Rows already carrying a decrypted preview keep it through the
      // merge, so only genuinely new rows show an empty preview for a moment.
      setConversations(rows.map((row) => mapApiConversation(row, existingById.get(row.id), null, [])));
      setConversationsLoadError(false);
      writeChatCacheUserId(uid);

      const hydrated = await Promise.all(
        rows.map(async (row) => {
          const prev = existingById.get(row.id);
          const latestDecrypted = row.latestMessage
            ? await decryptEnvelope(row.latestMessage, row.friend)
            : null;
          const convPendingRaw = (pendingByConv.get(row.id) ?? []).filter(
            (p) => p.clientId !== row.latestMessage?.clientId,
          );
          const pendingMsgs = await decryptPendingRecords(convPendingRaw);
          // Merge against the live row at patch time, so SSE updates landing during
          // hydration (typing, fresh messages) are never clobbered by this older read.
          setConversations((current) =>
            current.map((c) => (c.id === row.id ? mapApiConversation(row, c, latestDecrypted, pendingMsgs) : c)),
          );
          return mapApiConversation(row, prev, latestDecrypted, pendingMsgs);
        }),
      );

      writeInboxCache(uid, hydrated);
      void flushAllPendingOutbox(hydrated);
    } catch {
      setConversationsLoadError(true);
    } finally {
      lastConversationsRefreshAtRef.current = Date.now();
    }
  }, [decryptEnvelope, decryptPendingRecords, flushAllPendingOutbox]);

  /**
   * Coalesced public refresh: SSE bursts (one event per message/peer update) collapse into a
   * single in-flight run plus at most one trailing rerun, instead of a full inbox fetch per
   * event. `isLoadingConversations` stays up for the whole batch.
   */
  const refreshConversations = useCallback(async (): Promise<void> => {
    if (!currentUserIdRef.current) return;
    if (refreshInflightRef.current) {
      refreshQueuedRef.current = true;
      return refreshInflightRef.current;
    }
    setIsLoadingConversations(true);
    const run = (async () => {
      try {
        do {
          refreshQueuedRef.current = false;
          await refreshConversationsOnce();
        } while (refreshQueuedRef.current);
      } finally {
        setIsLoadingConversations(false);
        refreshInflightRef.current = null;
      }
    })();
    refreshInflightRef.current = run;
    return run;
  }, [refreshConversationsOnce]);

  const loadMessages = useCallback(
    (conversationId: string): Promise<void> => {
      if (conversationId.startsWith("opening-")) return Promise.resolve();
      const conv = conversationsRef.current.find((c) => c.id === conversationId);
      const uid = currentUserIdRef.current;
      // Silent bail while auth or the inbox row hasn't arrived yet, the retry effect below
      // re-fires this load as soon as both exist, so the thread can't skeleton forever.
      if (!conv || !uid) return Promise.resolve();

      if (conv.messagesLoadError) {
        setConversations((prev) => withThreadLoadError(prev, conversationId, false));
      }

      // One network load per conversation at a time: rapid re-opens, SSE syncs and the
      // retry effect share the same in-flight page fetch.
      return dedupeKeyed(messagesInflightRef.current, conversationId, async () => {
        try {
          // Bounded end-to-end: the fetch has its own timeout, but outbox reads and the
          // decrypt chain do not. Without this ceiling a single stalled await pins the dedupe
          // slot forever and even Retry cannot re-enter, the thread skeletons indefinitely.
          const { decrypted, pendingMsgs, nextCursor } = await withTimeout(
            loadFirstMessagePage({
              conversationId,
              userId: uid,
              friend: conv.friend,
              deps: {
                loadPending: loadPendingOutboxForConversation,
                decryptEnvelope,
                decryptPending: decryptPendingRecords,
                dropPending: deletePendingOutboxItem,
              },
            }),
            MESSAGE_PIPELINE_TIMEOUT_MS,
            "Message pipeline timed out",
          );

          setConversations((prev) =>
            prev.map((c) => {
              if (c.id !== conversationId) return c;
              // Merge (not replace) so a background refresh keeps older pages already loaded.
              const merged = mergeChatMessages(mergeChatMessages(c.messages, decrypted), pendingMsgs);
              const last = merged[merged.length - 1] ?? null;
              return {
                ...c,
                messagesLoaded: true,
                messagesLoadError: false,
                messages: merged,
                nextCursor,
                lastMessage: last ? previewTextFor(last) : c.lastMessage,
                unreadCount: 0,
              };
            }),
          );

          const peerId = conv.friend.userId ?? conv.friend.id;
          const peerKeyVersion = conv.friend.activeKeyVersion ?? null;
          if (pendingMsgs.length > 0 && peerKeyVersion && conv.friend.publicKeys?.[peerKeyVersion]) {
            void flushPendingOutboxForConversation(conversationId, peerId, peerKeyVersion, conv.friend.publicKeys);
          }

          void fetch(`/api/chat/conversations/${conversationId}/state`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "read" }),
          });
        } catch {
          // ANY failure (timeout, non-OK, non-JSON body, decrypt throw) exits the skeleton
          // into the retryable error state instead of hanging the thread forever.
          setConversations((prev) => withThreadLoadError(prev, conversationId, true));
        }
      });
    },
    [decryptEnvelope, decryptPendingRecords, flushPendingOutboxForConversation],
  );

  const revalidateUnlockedMessages = useCallback(async (): Promise<void> => {
    // Threads that loaded while keys were locked hold "Encrypted message" placeholder
    // bubbles. Invalidate exactly those, then reload the open thread immediately so the
    // plaintext appears without a manual navigation or reload.
    setConversations((prev) =>
      prev.map((c) =>
        c.messagesLoaded && c.messages.some((m) => m.decryptError)
          ? { ...c, messagesLoaded: false }
          : c,
      ),
    );
    await refreshConversations();
    const activeId = activeConvIdRef.current;
    if (activeId) {
      // A page load already in flight may have started while the key was still locked. Joining
      // that deduped promise would reuse its decrypt-failed rows, so let it finish first and
      // then start the post-unlock load after the dedupe slot has been released.
      const inflight = messagesInflightRef.current.get(activeId);
      if (inflight) await inflight.catch(() => {});
      await loadMessages(activeId);
    }
  }, [loadMessages, refreshConversations]);

  /** Infinite scroll up: fetches the page older than nextCursor and prepends it. */
  const loadOlderMessages = useCallback(
    async (conversationId: string) => {
      const conv = conversationsRef.current.find((c) => c.id === conversationId);
      const cursor = conv?.nextCursor;
      if (!conv || !cursor || olderInflightRef.current.has(conversationId)) return;
      olderInflightRef.current.add(conversationId);
      setConversations((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, loadingOlderMessages: true } : c)),
      );
      try {
        const res = await fetch(
          `/api/chat/conversations/${conversationId}/messages?limit=20&before=${encodeURIComponent(cursor)}`,
          { cache: "no-store", signal: AbortSignal.timeout(MESSAGE_LOAD_TIMEOUT_MS) },
        ).catch(() => null);
        if (!res?.ok) return;
        const data = (await res.json().catch(() => null)) as {
          messages?: ApiMessageEnvelope[];
          nextCursor?: string | null;
        } | null;
        if (!data || !Array.isArray(data.messages)) return;
        const freshConv = conversationsRef.current.find((c) => c.id === conversationId);
        const decrypted = await Promise.all(
          data.messages.map((m) => decryptEnvelope(m, (freshConv ?? conv).friend)),
        );
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: mergeChatMessages(c.messages, decrypted),
                  nextCursor: data.nextCursor,
                }
              : c,
          ),
        );
      } finally {
        olderInflightRef.current.delete(conversationId);
        setConversations((prev) =>
          prev.map((c) => (c.id === conversationId ? { ...c, loadingOlderMessages: false } : c)),
        );
      }
    },
    [decryptEnvelope],
  );

  /**
   * E2EE bootstrap, deduped like refreshConversations. Any number of triggers (mount,
   * navigation, the session-ready event, tab focus, the unauthenticated retry loop)
   * share ONE in-flight run, and a run always finishes its state transitions: no
   * per-run `cancelled` flag, so navigating mid-bootstrap can never strand
   * `e2eeStatus` on "loading" again, that was the infinite-skeleton bug.
   */
  /**
   * Self-recovery for transient bootstrap failures (cold popup networks, dropped sockets,
   * a flaky cellular moment right as chat opens): without it a failed run stranded
   * `e2eeStatus` on "idle" with no uid ever resolving, so thread loads bailed silently and
   * skeletons never cleared. Retries re-enter through the dedupe with capped exponential
   * backoff, and they NEVER stop while a chat surface is open: the strict gate renders
   * nothing until the bootstrap resolves, so giving up after four tries left mobile users
   * on the skeleton forever once a bad network moment outlasted the first fifteen seconds.
   * Thirty seconds of backoff costs less than the notifications polling the app already
   * does, the count resets the moment any 200 lands, and leaving chat stops the cycle -
   * re-entering re-fires the bootstrap through the surface-open effect.
   */
  const [e2eeRetryNonce, setE2eeRetryNonce] = useState(0);
  const scheduleE2eeRetry = useCallback(() => {
    const attempt = (e2eeRetryCountRef.current += 1);
    const delay = Math.min(30_000, 1_000 * 2 ** (attempt - 1));
    if (e2eeRetryTimerRef.current !== undefined) clearTimeout(e2eeRetryTimerRef.current);
    e2eeRetryTimerRef.current = setTimeout(() => {
      e2eeRetryTimerRef.current = undefined;
      // Retries belong to the open chat surface only; without one, navigation re-arms them.
      if (!isChatSurfaceOpenRef.current) return;
      // The nonce bump re-fires the bootstrap through the effect below; a successful run or
      // a terminal state in the meantime makes that fire a deduped no-op.
      setE2eeRetryNonce((n) => n + 1);
    }, delay);
  }, []);

  const ensureE2eeBootstrap = useCallback((): Promise<void> => {
    if (e2eeInitRef.current) {
      // A bootstrap whose network legs are all time-bounded still cannot wedge the dedupe
      // forever: mobile WebViews can strand IndexedDB or crypto promises with no settlement
      // at all, and every retry would otherwise rejoin the same dead run. Past the watchdog
      // the slot is dropped so the next retry starts fresh; if the abandoned run ever does
      // settle, its outcome converges to the same server state on its own.
      if (Date.now() - e2eeInitStartedAtRef.current < 45_000) return e2eeInitRef.current;
      e2eeInitRef.current = null;
    }
    const curStatus = e2eeStatusRef.current;
    const retryable =
      curStatus === "idle" ||
      curStatus === "loading" ||
      (curStatus === "unauthenticated" && pathname !== "/sign-in");
    if (!retryable) return Promise.resolve();
    if (curStatus !== "unauthenticated") setE2eeStatus("loading");

    const run = (async () => {
      try {
        // Deduped + short TTL: StrictMode remounts and back-to-back navigations share one request.
        const fetchKeys = () =>
          dedupedJsonMeta<{
            userId: string;
            activeKeyVersion: number | null;
            fingerprint: string | null;
            publicKeys: Record<number, JsonWebKey>;
            backup: (EncryptedKeyBackup & { keyVersion: number }) | null;
          }>("/api/chat/keys", { ttlMs: 10_000, timeoutMs: MESSAGE_LOAD_TIMEOUT_MS });
        let { status, data: keyData } = await fetchKeys();
        if (status === 0 || status >= 500) {
          // One quick retry absorbs a dropped WebView socket or a cold-start 5xx.
          await sleep(600);
          ({ status, data: keyData } = await fetchKeys());
        }
        if (status === 401) {
          setE2eeStatus("unauthenticated");
          return;
        }
        if (status !== 200 || !keyData) {
          setE2eeStatus("idle");
          scheduleE2eeRetry();
          return;
        }
        // A 200 proves the network is healthy, drop any scheduled recovery.
        e2eeRetryCountRef.current = 0;
        if (e2eeRetryTimerRef.current !== undefined) {
          clearTimeout(e2eeRetryTimerRef.current);
          e2eeRetryTimerRef.current = undefined;
        }

        setCurrentUserId(keyData.userId);
        currentUserIdRef.current = keyData.userId;
        const cachedUid = readChatCacheUserId();
        if (cachedUid !== keyData.userId) {
          // Seeded inbox rows belong to a different account, never show them.
          setConversations([]);
          clearChatCaches();
          writeChatCacheUserId(keyData.userId);
        }
        setServerBackup(keyData.backup);
        setServerPublicKeys(keyData.publicKeys ?? {});

        if (!keyData.activeKeyVersion) {
          hasServerKeyRef.current = false;
          // Silent Part 1 provisioning: publish public key so other Fazer users can message this user before /chat PIN setup
          try {
            const pair = await generateIdentityKeyPair();
            const postRes = await fetch("/api/chat/keys", {
              method: "POST",
              headers: { "content-type": "application/json" },
              signal: AbortSignal.timeout(MESSAGE_LOAD_TIMEOUT_MS),
              body: JSON.stringify({
                publicKeyJwk: pair.publicKeyJwk,
                fingerprint: pair.fingerprint,
              }),
            });
            if (postRes.ok) {
              const postData = (await postRes.json()) as {
                keyVersion: number;
                fingerprint: string;
                publicKeyJwk?: JsonWebKey;
              };
              hasServerKeyRef.current = true;
              if (postData.publicKeyJwk) {
                setServerPublicKeys({ [postData.keyVersion]: postData.publicKeyJwk });
              }
              if (postData.fingerprint.toLowerCase() === pair.fingerprint.toLowerCase()) {
                const record: LocalChatKeyRecord = {
                  userId: keyData.userId,
                  keyVersion: postData.keyVersion,
                  privateKeyJwk: pair.privateKeyJwk,
                  publicKeyJwk: pair.publicKeyJwk,
                  fingerprint: postData.fingerprint,
                };
                await saveLocalChatKey(record).catch(() => {});
                setMyKey(record);
                myKeyRef.current = record;
              } else {
                const latestWinnerLocal = await loadLocalChatKey(keyData.userId).catch(() => null);
                const winnerLocal =
                  latestWinnerLocal?.keyVersion === postData.keyVersion
                    ? latestWinnerLocal
                    : await loadLocalChatKeyByVersion(keyData.userId, postData.keyVersion).catch(() => null);
                if (winnerLocal && winnerLocal.keyVersion === postData.keyVersion) {
                  setMyKey(winnerLocal);
                  myKeyRef.current = winnerLocal;
                }
              }
            }
          } catch {
            // Keep needs_setup fallback cleanly if silent registration fails
          }
          setE2eeStatus("needs_setup");
          void refreshSettingsAndBlocks();
          return;
        }

        hasServerKeyRef.current = true;
        const latestLocal = await loadLocalChatKey(keyData.userId).catch(() => null);
        const local =
          latestLocal?.keyVersion === keyData.activeKeyVersion
            ? latestLocal
            : await loadLocalChatKeyByVersion(keyData.userId, keyData.activeKeyVersion).catch(() => null);

        if (currentUserIdRef.current !== keyData.userId) return;
        if (local && local.keyVersion === keyData.activeKeyVersion &&
            (!keyData.fingerprint || local.fingerprint?.toLowerCase() === keyData.fingerprint.toLowerCase())) {
          if (latestLocal?.keyVersion !== keyData.activeKeyVersion) {
            // The versioned vault entry is the source of truth for historical keys. Promote the
            // server's active version back to the latest slot instead of treating it as missing.
            await saveLocalChatKey(local).catch(() => {});
          }
          setMyKey(local);
          myKeyRef.current = local;
          if (keyData.backup) {
            setE2eeStatus("ready");
            // Fire-and-forget, NEVER awaited: inbox hydration decrypts rows, and decryption
            // checkpoints on this very bootstrap promise (see getConversationCryptoKey).
            // Awaiting here deadlocks the circle bootstrap -> refresh -> decrypt -> bootstrap,
            // which pinned e2eeInitRef forever and skeletoned every thread. Fire-and-forget
            // keeps the ordering correct too: decrypts proceed the moment this run settles.
            void refreshSettingsAndBlocks().catch(() => {});
            void refreshConversations().catch(() => {});
          } else {
            setE2eeStatus("needs_setup");
            void refreshSettingsAndBlocks();
            void refreshConversations().catch(() => {});
          }
        } else if (keyData.backup) {
          setE2eeStatus("needs_unlock");
          // Inbox rows hydrate while locked too: previews fail-closed to placeholders, the
          // thread surfaces the inline unlock CTA, and unlock re-decrypts everything. Without
          // this a first-use popup (no cached rows) shows an empty inbox with no path forward.
          void refreshSettingsAndBlocks();
          void refreshConversations().catch(() => {});
        } else {
          setE2eeStatus("needs_setup");
          void refreshSettingsAndBlocks();
          void refreshConversations().catch(() => {});
        }
      } catch {
        setE2eeStatus("idle");
        scheduleE2eeRetry();
      } finally {
        e2eeInitRef.current = null;
      }
    })();
    e2eeInitRef.current = run;
    e2eeInitStartedAtRef.current = Date.now();
    return run;
  }, [pathname, refreshConversations, refreshSettingsAndBlocks, scheduleE2eeRetry]);

  // Backoff retry re-entry: a failed run schedules a nonce bump, this effect re-fires the
  // bootstrap through the dedupe. In a healthy state the bootstrap's own retryable gate
  // makes the fire a no-op, so no self-reference trampoline is needed anywhere.
  useEffect(() => {
    // No minimal-window gate here on purpose: the nonce is only ever nonzero after a
    // bootstrap actually ran and failed, and bootstraps in minimal windows only run once
    // the user opens chat there, so this can never fire in a pure payment popup.
    if (e2eeRetryNonce === 0) return;
    if (e2eeStatusRef.current !== "idle" && e2eeStatusRef.current !== "loading") return;
    void ensureE2eeBootstrap();
  }, [e2eeRetryNonce, ensureE2eeBootstrap]);

  /**
   * Manual recovery from the thread error UI: re-kicks the bootstrap (covers the auth/keys
   * failure paths where the first load never even started) and re-fires the page load. Both
   * sides are deduped, so hammering Retry costs at most one in-flight run each.
   */
  const retryThreadLoad = useCallback(
    (conversationId: string) => {
      void ensureE2eeBootstrap();
      void loadMessages(conversationId);
    },
    [ensureE2eeBootstrap, loadMessages],
  );

  // Fire the bootstrap when a chat surface is open (or first opens), dedupe makes re-entry free.
  useEffect(() => {
    if (isMinimalExtensionWindow()) return;
    if (!isChatSurfaceOpen) return;
    void ensureE2eeBootstrap();
  }, [ensureE2eeBootstrap, isChatSurfaceOpen]);

  // Another tab can finish PIN recovery while this view is already mounted.
  // Only signal availability. Each listener verifies its own local vault entry.
  useEffect(() => {
    if (e2eeStatus === "ready" && myKey && currentUserId === myKey.userId) {
      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel("fazer:chat-vault-ready");
        channel.postMessage("ready");
        channel.close();
      }
      window.dispatchEvent(new Event("fazer:call-state-resync"));
      return;
    }
    if (e2eeStatus !== "needs_unlock" || !currentUserId || !serverBackup) return;
    const version = serverBackup.keyVersion;
    const expected = serverPublicKeys[version];
    if (!expected?.x || !expected.y) return;
    let cancelled = false;
    let checking = false;
    const checkVault = async () => {
      if (checking || cancelled) return;
      checking = true;
      const local = await loadLocalChatKeyByVersion(currentUserId, version).catch(() => null);
      checking = false;
      if (cancelled || currentUserIdRef.current !== currentUserId || e2eeStatusRef.current !== "needs_unlock" ||
          !local || local.publicKeyJwk?.x !== expected.x || local.publicKeyJwk?.y !== expected.y ||
          local.privateKeyJwk?.x !== expected.x || local.privateKeyJwk?.y !== expected.y || !local.privateKeyJwk.d) return;
      cancelled = true;
      myKeyRef.current = local;
      setMyKey(local);
      derivedKeyCacheRef.current.clear();
      selfOutboxKeyCacheRef.current = null;
      setE2eeStatus("ready");
      void revalidateUnlockedMessages().catch(() => {});
    };
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("fazer:chat-vault-ready");
    if (channel) channel.onmessage = () => void checkVault();
    window.addEventListener("focus", checkVault);
    void checkVault();
    return () => {
      cancelled = true;
      channel?.close();
      window.removeEventListener("focus", checkVault);
    };
  }, [currentUserId, e2eeStatus, myKey, revalidateUnlockedMessages, serverBackup, serverPublicKeys]);

  // Session can land a moment after the first keys probe (Telegram Mini App handoff,
  // sign-in completing while Messages is already open): retry a few times while the
  // page reports unauthenticated, then stop, a signed-out user is not polled forever.
  useEffect(() => {
    if (isMinimalExtensionWindow() || e2eeStatus !== "unauthenticated" || pathname === "/sign-in") return;
    let cancelled = false;
    let attempts = 0;
    const tick = async () => {
      while (!cancelled && attempts < 24) {
        await sleep(2_500);
        if (cancelled) return;
        attempts += 1;
        await ensureE2eeBootstrap();
        if (e2eeStatusRef.current !== "unauthenticated") return;
      }
    };
    void tick();
    return () => {
      cancelled = true;
    };
  }, [e2eeStatus, pathname, ensureE2eeBootstrap]);

  // Refire the moment the session resolves (TMA handoff finishing behind an open
  // sheet, sign-in completing) and on every tab regain, a suspended SSE can't be
  // trusted to have kept the inbox fresh. Both calls are deduped/coalesced, so a
  // focus storm costs at most one request.
  useEffect(() => {
    if (isMinimalExtensionWindow()) return;
    if (!isChatSurfaceOpen) return;
    const kick = () => {
      // Bootstrap stays eager only until ready; a dropped stream also re-arms it.
      if (e2eeStatusRef.current !== "ready" || !chatStreamConnectedRef.current) {
        void ensureE2eeBootstrap();
      }
      // A live SSE already pushes every inbox mutation, and a refresh inside the 60s
      // cooldown is pure churn, so focus/visible wakes only fetch when both are false.
      if (chatStreamConnectedRef.current) return;
      if (Date.now() - lastConversationsRefreshAtRef.current < CHAT_FOCUS_REFRESH_COOLDOWN_MS) return;
      void refreshConversations();
    };
    const onSignedIn = () => {
      void ensureE2eeBootstrap();
      void refreshConversations();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") kick();
    };
    window.addEventListener("fazer:session-signed-in", onSignedIn);
    window.addEventListener("focus", kick);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("fazer:session-signed-in", onSignedIn);
      window.removeEventListener("focus", kick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ensureE2eeBootstrap, refreshConversations, isChatSurfaceOpen]);

  // Reopening the Messages sheet always resyncs behind the cached rows. In minimal
  // extension windows (popup/panel) the mount-time bootstrap is deliberately skipped so
  // pure payment surfaces boot fast - but the moment the user opens chat there, chat IS
  // the workload: fire the bootstrap lazily or no uid ever resolves, every thread load
  // silent-bails, and the skeletons never clear (the popup infinite-skeleton bug).
  useEffect(() => {
    if (!isOpen) return;
    if (isMinimalExtensionWindow()) {
      void ensureE2eeBootstrap();
      return;
    }
    void refreshConversations();
  }, [isOpen, refreshConversations, ensureE2eeBootstrap]);

  useEffect(() => {
    // Hidden tabs keep their chat SSE for a 30s grace window (short alt-tabs stay live),
    // then pause; returning before the deadline cancels the pause, after it resumes once.
    const visibilityController = createVisibilitySseController({
      onPause: () => setIsDocumentVisible(false),
      onResume: () => setIsDocumentVisible(true),
    });
    const onVisibilityChange = () => {
      visibilityController.handleVisibilityChange();
    };
    const clearChatSecretsInMemory = () => {
      myKeyRef.current = null;
      setMyKey(null);
      derivedKeyCacheRef.current.clear();
      selfOutboxKeyCacheRef.current = null;
    };
    const onAppLockEvent = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      const parsed = parseSharedAppLockState(typeof detail === "string" ? detail : null);
      if (parsed) {
        setAppLockedOverride(parsed.locked);
        if (parsed.locked) clearChatSecretsInMemory();
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== APP_LOCK_STORAGE_KEY) return;
      const parsed = parseSharedAppLockState(event.newValue);
      const locked = parsed?.locked === true;
      setAppLockedOverride(locked);
      if (locked) clearChatSecretsInMemory();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener(APP_LOCK_EVENT, onAppLockEvent);
    window.addEventListener(APP_LOCK_EXTERNAL_EVENT, onAppLockEvent);
    window.addEventListener("storage", onStorage);
    return () => {
      visibilityController.dispose();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener(APP_LOCK_EVENT, onAppLockEvent);
      window.removeEventListener(APP_LOCK_EXTERNAL_EVENT, onAppLockEvent);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const isAppLocked =
    appLockedOverride ??
    (typeof window !== "undefined" && Boolean(currentUserId)
      ? readSharedAppLockState(currentUserId)?.locked === true
      : false);

  // Real-time SSE connection only when signed in, unlocked, visible, and viewing Chat
  useEffect(() => {
    if (
      !shouldConnectChatStream({
        isMinimalExtension: isMinimalExtensionWindow(),
        userId: currentUserId,
        isAppLocked,
        isVisible: isDocumentVisible,
        isChatSurfaceOpen,
      })
    ) {
      return;
    }

    const es = new EventSource("/api/chat/stream");

    es.onopen = () => {
      chatStreamConnectedRef.current = true;
    };
    es.onerror = () => {
      chatStreamConnectedRef.current = false;
    };

    es.addEventListener("chat", (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          type: string;
          conversationId?: string;
          messageId?: string;
          userId?: string;
          data?: Record<string, unknown>;
        };
        chatEventSubscribersRef.current.forEach((listener) => {
          try {
            listener(payload);
          } catch {
            /* a broken listener must not take the stream down */
          }
        });

        if (payload.type === "message:new" && payload.conversationId) {
          const rawMsg = payload.data?.message as ApiMessageEnvelope | undefined;
          const conv = conversationsRef.current.find((c) => c.id === payload.conversationId);
          if (!rawMsg || !conv) {
            void refreshConversations();
            return;
          }
          const liveSender = payload.data?.sender as { id?: string; name?: string; avatar?: string | null } | undefined;
          void (async () => {
            const dec = await decryptEnvelope(rawMsg, conv.friend);
            const isActive = activeConvIdRef.current === payload.conversationId;
            setConversations((prev) => {
              const updated = prev.map((c) => {
                if (c.id !== payload.conversationId) return c;
                const friend =
                  !dec.isOutgoing && liveSender && (liveSender.name || liveSender.avatar)
                    ? {
                        ...c.friend,
                        ...(liveSender.name ? { name: liveSender.name } : {}),
                        ...(liveSender.avatar ? { avatar: liveSender.avatar } : {}),
                      }
                    : c.friend;
                return {
                  ...c,
                  friend,
                  messages: mergeChatMessages(c.messages, [dec]),
                  lastMessage: previewTextFor(dec),
                  lastMessageTime: formatInboxTime(rawMsg.createdAt),
                  lastMessageAtIso: rawMsg.createdAt,
                  unreadCount: dec.isOutgoing || isActive ? 0 : (c.unreadCount ?? 0) + 1,
                };
              });
              return [...updated].sort((a, b) => {
                if (Boolean(a.isPinned) !== Boolean(b.isPinned)) return a.isPinned ? -1 : 1;
                return Date.parse(b.lastMessageAtIso ?? "0") - Date.parse(a.lastMessageAtIso ?? "0");
              });
            });

            if (!dec.isOutgoing) {
              // Coalesce read/delivered receipts: a burst of incoming messages flushes one PATCH
              // per conversation after 400ms of quiet instead of one per message.
              const convId = payload.conversationId!;
              const action = isActive ? "read" : "delivered";
              const pending = receiptFlushTimersRef.current.get(convId);
              const mergedAction = pending?.action === "read" || action === "read" ? "read" : "delivered";
              if (pending) clearTimeout(pending.timer);
              const timer = setTimeout(() => {
                receiptFlushTimersRef.current.delete(convId);
                void fetch(`/api/chat/conversations/${convId}/state`, {
                  method: "PATCH",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ action: mergedAction }),
                });
              }, 400);
              receiptFlushTimersRef.current.set(convId, { timer, action: mergedAction });
            }
          })();
          return;
        }

        if (payload.type === "message:sync" && payload.conversationId) {
          if (activeConvIdRef.current === payload.conversationId) {
            void loadMessages(payload.conversationId);
          } else {
            void refreshConversations();
          }
          return;
        }

        if (payload.type === "message:edit" && payload.conversationId && payload.messageId) {
          if (activeConvIdRef.current === payload.conversationId) {
            void loadMessages(payload.conversationId);
          } else {
            void refreshConversations();
          }
          return;
        }

        if (payload.type === "message:delete" && payload.conversationId && payload.messageId) {
          const isForMe = payload.data?.scope === "me";
          setConversations((prev) =>
            prev.map((c) =>
              c.id === payload.conversationId
                ? {
                    ...c,
                    messages: isForMe
                      ? c.messages.filter((m) => m.id !== payload.messageId)
                      : c.messages.map((m) =>
                          m.id === payload.messageId
                            ? { ...m, text: "This message was deleted", payment: undefined, isDeleted: true, isPinned: false }
                            : m,
                        ),
                  }
                : c,
            ),
          );
          return;
        }

        if (payload.type === "conversation:state" && payload.conversationId) {
          const action = payload.data?.action;
          if (action === "clear") {
            setConversations((prev) =>
              prev.map((c) =>
                c.id === payload.conversationId
                  ? { ...c, messages: [], lastMessage: "Chat cleared", unreadCount: 0 }
                  : c,
              ),
            );
          } else if (action === "delete") {
            setConversations((prev) => prev.filter((c) => c.id !== payload.conversationId));
            if (activeConvIdRef.current === payload.conversationId) setActiveConversationIdRaw(null);
          }
          return;
        }

        if (payload.type === "message:pin" && payload.conversationId && payload.messageId) {
          const isPinned = Boolean(payload.data?.isPinned);
          setConversations((prev) =>
            prev.map((c) =>
              c.id === payload.conversationId
                ? {
                    ...c,
                    messages: c.messages.map((m) => (m.id === payload.messageId ? { ...m, isPinned } : m)),
                  }
                : c,
            ),
          );
          return;
        }

        if (payload.type === "receipt:delivered" && payload.conversationId) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === payload.conversationId
                ? {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.isOutgoing && m.status === "sent" ? { ...m, status: "delivered" } : m,
                    ),
                  }
                : c,
            ),
          );
          return;
        }

        if (payload.type === "receipt:read" && payload.conversationId) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === payload.conversationId
                ? {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.isOutgoing && (m.status === "sent" || m.status === "delivered")
                        ? { ...m, status: "read" }
                        : m,
                    ),
                  }
                : c,
            ),
          );
          return;
        }

        if (payload.type === "presence:typing" && payload.conversationId) {
          const isTyping = Boolean(payload.data?.isTyping);
          const convId = payload.conversationId;
          const prevTimer = typingTimeoutsRef.current.get(convId);
          if (prevTimer) clearTimeout(prevTimer);

          setConversations((prev) =>
            prev.map((c) =>
              c.id === convId ? { ...c, friend: { ...c.friend, isTyping } } : c,
            ),
          );

          if (isTyping) {
            const timer = setTimeout(() => {
              setConversations((prev) =>
                prev.map((c) =>
                  c.id === convId ? { ...c, friend: { ...c.friend, isTyping: false } } : c,
                ),
              );
              typingTimeoutsRef.current.delete(convId);
            }, 4000);
            typingTimeoutsRef.current.set(convId, timer);
          }
          return;
        }

        if (payload.type === "presence:status" && payload.userId) {
          const isOnline = Boolean(payload.data?.isOnline);
          const lastSeenAt = typeof payload.data?.lastSeenAt === "string" ? payload.data.lastSeenAt : undefined;
          setConversations((prev) =>
            prev.map((c) =>
              (c.friend.userId ?? c.friend.id) === payload.userId
                ? { ...c, friend: { ...c.friend, isOnline, ...(lastSeenAt ? { lastSeenAt } : {}) } }
                : c,
            ),
          );
          return;
        }

        if (payload.type === "settings:updated" && payload.data?.settings) {
          setSettings(payload.data.settings as ChatSettingsState);
          return;
        }

        if (payload.type === "profile:updated" && payload.userId) {
          const updatedProfile = payload.data as { name?: string; avatar?: string | null; bio?: string | null } | undefined;
          setConversations((prev) =>
            prev.map((c) =>
              c.friend.id === payload.userId || c.friend.userId === payload.userId
                ? {
                    ...c,
                    friend: {
                      ...c.friend,
                      ...(updatedProfile?.name ? { name: updatedProfile.name } : {}),
                      ...(updatedProfile?.avatar ? { avatar: updatedProfile.avatar } : {}),
                      ...(updatedProfile && "bio" in updatedProfile ? { bio: updatedProfile.bio ?? null } : {}),
                    },
                  }
                : c,
            ),
          );
          return;
        }

        if (payload.type === "block:updated") {
          void refreshSettingsAndBlocks();
          void refreshConversations();
          return;
        }

        if (payload.type === "keys:published" && payload.userId) {
          const peerId = payload.userId;
          const ver = Number(payload.data?.keyVersion);
          const fp = typeof payload.data?.fingerprint === "string" ? payload.data.fingerprint : null;
          const pubJwk = payload.data?.publicKeyJwk as JsonWebKey | undefined;
          if (ver && pubJwk) {
            const matching = conversationsRef.current.filter((c) => (c.friend.userId ?? c.friend.id) === peerId);
            setConversations((prev) =>
              prev.map((c) =>
                (c.friend.userId ?? c.friend.id) === peerId
                  ? {
                      ...c,
                      friend: {
                        ...c.friend,
                        activeKeyVersion: ver,
                        fingerprint: fp ?? c.friend.fingerprint,
                        publicKeys: { ...c.friend.publicKeys, [ver]: pubJwk },
                      },
                    }
                  : c,
              ),
            );
            for (const c of matching) {
              const mergedKeys = { ...c.friend.publicKeys, [ver]: pubJwk };
              void flushPendingOutboxForConversation(c.id, peerId, ver, mergedKeys);
            }
          } else {
            void refreshConversations();
          }
          return;
        }

        if (payload.type === "keys:rotated") {
          derivedKeyCacheRef.current.clear();
          const peerId = payload.userId;
          const ver = Number(payload.data?.keyVersion);
          const pubJwk = payload.data?.publicKeyJwk as JsonWebKey | undefined;
          if (peerId && ver && pubJwk) {
            const matching = conversationsRef.current.filter((c) => (c.friend.userId ?? c.friend.id) === peerId);
            for (const c of matching) {
              const mergedKeys = { ...c.friend.publicKeys, [ver]: pubJwk };
              void flushPendingOutboxForConversation(c.id, peerId, ver, mergedKeys);
            }
          }
          void refreshConversations();
          if (activeConvIdRef.current && payload.conversationId === activeConvIdRef.current) {
            void loadMessages(activeConvIdRef.current);
          }
        }
      } catch {
        // Ignore malformed SSE frame
      }
    });

    const timers = typingTimeoutsRef.current;
    return () => {
      chatStreamConnectedRef.current = false;
      es.close();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, [
    currentUserId,
    decryptEnvelope,
    e2eeStatus,
    flushPendingOutboxForConversation,
    isAppLocked,
    isChatSurfaceOpen,
    isDocumentVisible,
    loadMessages,
    refreshConversations,
    refreshSettingsAndBlocks,
  ]);

  // A thread can be opened before auth resolves or before the inbox list lands
  // (/chat?conversation= deep links, notification taps, Telegram Mini App sign-in), and a
  // conversation can also be appended after its id became active (opening-* hydration).
  // loadMessages bails in that window, re-kick it the moment the conv + uid both exist.
  useEffect(() => {
    if (shouldRetryFirstPageLoad(conversations, activeConversationId, currentUserId)) {
      void loadMessages(activeConversationId!);
    }
  }, [conversations, activeConversationId, currentUserId, loadMessages]);

  const setActiveConversationId = useCallback(
    (id: string | null) => {
      setActiveConversationIdRaw(id);
      setIsBottomNavVisibleInChat(false);
      if (id) {
        void loadMessages(id);
      }
    },
    [loadMessages],
  );

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) || null,
    [conversations, activeConversationId],
  );

  const totalUnreadCount = useMemo(
    () => conversations.reduce((acc, c) => acc + (c.unreadCount || 0), 0),
    [conversations],
  );

  const openChat = useCallback(
    (conversationId?: string) => {
      setIsOpen(true);
      setIsMinimized(false);
      if (conversationId) {
        setActiveConversationId(conversationId);
      }
    },
    [setActiveConversationId],
  );

  const closeChat = useCallback(() => {
    setIsOpen(false);
    setIsMinimized(false);
  }, []);

  const startConversation = useCallback(
    async (peer: {
      peerUserId?: string;
      peerUsername?: string;
      preview?: {
        name: string;
        handle: string;
        avatar: string;
        isVerified?: boolean;
      };
    }): Promise<ChatConversation | null> => {
      const normalizedHandle = peer.peerUsername ? `@${peer.peerUsername.replace(/^@+/, "").toLowerCase()}` : null;
      const matchedExisting = normalizedHandle
        ? conversationsRef.current.find((c) => c.friend.handle.toLowerCase() === normalizedHandle)
        : undefined;

      if (matchedExisting) {
        setActiveConversationIdRaw(matchedExisting.id);
        void loadMessages(matchedExisting.id);
        return matchedExisting;
      }

      const tempId =
        peer.preview && peer.peerUsername
          ? `opening-${peer.peerUsername.replace(/^@+/, "").toLowerCase()}`
          : null;

      if (tempId && peer.preview) {
        const nowIso = new Date().toISOString();
        const optimisticConv: ChatConversation = {
          id: tempId,
          friend: {
            id: tempId,
            name: peer.preview.name,
            handle: peer.preview.handle,
            avatar: peer.preview.avatar,
            isVerified: peer.preview.isVerified ?? true,
          },
          lastMessage: "Start an encrypted chat",
          lastMessageTime: formatInboxTime(nowIso),
          lastMessageAtIso: nowIso,
          unreadCount: 0,
          messagesLoaded: false,
          messages: [],
        };
        setConversations((prev) => {
          if (prev.some((c) => c.id === tempId || (normalizedHandle && c.friend.handle.toLowerCase() === normalizedHandle))) {
            return prev;
          }
          return [optimisticConv, ...prev];
        });
        setActiveConversationIdRaw(tempId);
      }

      const work = (async () => {
        try {
          const res = await fetch("/api/chat/conversations", {
            method: "POST",
            headers: { "content-type": "application/json" },
            signal: AbortSignal.timeout(MESSAGE_LOAD_TIMEOUT_MS),
            body: JSON.stringify({
              ...(peer.peerUserId ? { peerUserId: peer.peerUserId } : {}),
              ...(peer.peerUsername ? { peerUsername: peer.peerUsername } : {}),
            }),
          });
          if (!res.ok) {
            const errBody = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
            throw new Error(errBody?.error?.message ?? "Could not open chat with this user.");
          }
          const data = (await res.json()) as { conversation: ApiConversationRow };
          const row = data.conversation;
          const existing = conversationsRef.current.find((c) => c.id === row.id);
          // Merge fresh peer metadata so a renamed/re-avatared friend never stays stale.
          const hydrated: ChatConversation = existing
            ? { ...existing, friend: row.friend }
            : {
            id: row.id,
            friend: row.friend,
            lastMessage: "Start an encrypted chat",
            lastMessageTime: formatInboxTime(row.lastMessageAt),
            lastMessageAtIso: row.lastMessageAt,
            unreadCount: 0,
            isPinned: row.isPinned,
            isMuted: row.isMuted,
            isArchived: row.isArchived,
            isLocked: row.isLocked,
            autoDeleteSeconds: row.autoDeleteSeconds ?? null,
            messagesLoaded: false,
            messages: [],
          };

          setConversations((prev) => {
            const withoutTemp = tempId ? prev.filter((c) => c.id !== tempId) : prev;
            if (withoutTemp.some((c) => c.id === hydrated.id)) return withoutTemp;
            return [hydrated, ...withoutTemp];
          });
          if (!tempId || activeConvIdRef.current === tempId) {
            setActiveConversationIdRaw(hydrated.id);
          }
          void loadMessages(hydrated.id);
          return hydrated;
        } catch (err) {
          if (tempId) {
            setConversations((prev) => prev.filter((c) => c.id !== tempId));
            if (activeConvIdRef.current === tempId) {
              setActiveConversationIdRaw(null);
            }
          }
          throw err;
        } finally {
          if (tempId) pendingConvCreationsRef.current.delete(tempId);
        }
      })();

      if (tempId) {
        pendingConvCreationsRef.current.set(tempId, work);
      }
      return work;
    },
    [loadMessages],
  );

  const sendEncryptedPayload = useCallback(
    async (
      rawConversationId: string,
      kind: "text" | "payment",
      payload: DecryptedChatPayload,
      opts: { replyTo?: ChatMessage["replyTo"]; paymentTransferId?: string; clientId?: string } = {},
    ) => {
      let conversationId = rawConversationId;
      if (conversationId.startsWith("opening-")) {
        const inflight = pendingConvCreationsRef.current.get(conversationId);
        if (inflight) {
          const created = await inflight;
          if (!created) return;
          conversationId = created.id;
        }
      }

      const uid = currentUserIdRef.current;
      let activeKey = myKeyRef.current;
      let conv = conversationsRef.current.find((c) => c.id === conversationId);
      if (!uid || !conv) return;
      if (!activeKey) {
        // Never silently drop a typed message while keys are still bootstrapping: wait
        // for the in-flight bootstrap (bounded), then re-check. Only if keys are truly
        // unavailable does the message surface as a visible, retryable failed bubble.
        if (e2eeInitRef.current) {
          await Promise.race([e2eeInitRef.current.catch(() => undefined), sleep(4000)]).catch(() => undefined);
          activeKey = myKeyRef.current;
        }
        if (!activeKey) {
          const failedClientId = opts.clientId ?? crypto.randomUUID();
          const failedIso = new Date().toISOString();
          const failedMsg: ChatMessage = {
            id: `opt-${failedClientId}`,
            clientId: failedClientId,
            senderId: "me",
            kind,
            text: payload.text,
            payment: payload.payment,
            replyTo: opts.replyTo,
            timestamp: formatClock(failedIso),
            createdAtIso: failedIso,
            dateGroup: "Today",
            isOutgoing: true,
            status: "failed",
          };
          setConversations((prev) =>
            prev.map((c) =>
              c.id === conversationId
                ? { ...c, messages: c.messages.some((m) => m.clientId === failedClientId) ? c.messages : [...c.messages, failedMsg] }
                : c,
            ),
          );
          throw new Error("Encryption keys are not ready yet. Tap the message to retry.");
        }
      }

      const peerId = conv.friend.userId ?? conv.friend.id;
      let peerKeyVersion = conv.friend.activeKeyVersion ?? null;
      let peerPublicKeys = conv.friend.publicKeys;

      // Refresh peer's public keys on demand if they just initialized E2EE
      if (!peerKeyVersion || !peerPublicKeys?.[peerKeyVersion]) {
        const keyRes = await fetch(`/api/chat/keys?userId=${encodeURIComponent(peerId)}`, { cache: "no-store" });
        if (keyRes.ok) {
          const k = (await keyRes.json()) as {
            activeKeyVersion: number | null;
            fingerprint: string | null;
            publicKeys: Record<number, JsonWebKey>;
          };
          peerKeyVersion = k.activeKeyVersion;
          peerPublicKeys = k.publicKeys;
          setConversations((prev) =>
            prev.map((c) =>
              c.id === conversationId
                ? {
                    ...c,
                    friend: {
                      ...c.friend,
                      activeKeyVersion: k.activeKeyVersion,
                      fingerprint: k.fingerprint,
                      publicKeys: k.publicKeys,
                    },
                  }
                : c,
            ),
          );
          conv = { ...conv, friend: { ...conv.friend, activeKeyVersion: k.activeKeyVersion, publicKeys: k.publicKeys } };
        }
      }

      if (conv.friend.isBlocked) {
        throw new Error("Unblock this user before sending messages.");
      }

      if (!peerKeyVersion || !peerPublicKeys?.[peerKeyVersion]) {
        const selfKey = await getSelfOutboxKey();
        if (!selfKey) {
          throw new Error("Unlock encrypted chat first.");
        }
        const clientId = crypto.randomUUID();
        const nowIso = new Date().toISOString();
        const replyToId =
          opts.replyTo?.id && isUuid(opts.replyTo.id) ? opts.replyTo.id : null;
        const encrypted = await encryptChatPayload(
          selfKey,
          payload,
          `outbox:${conversationId}:${clientId}`,
        );
        await savePendingOutboxItem({
          clientId,
          userId: uid,
          conversationId,
          peerUserId: peerId,
          kind,
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          paymentTransferId: opts.paymentTransferId ?? null,
          replyToId,
          createdAt: nowIso,
        });
        const pendingMsg: ChatMessage = {
          id: `pending-${clientId}`,
          clientId,
          senderId: "me",
          kind,
          text: payload.text,
          payment: payload.payment,
          replyTo: opts.replyTo,
          timestamp: formatClock(nowIso),
          createdAtIso: nowIso,
          dateGroup: formatDateGroup(nowIso),
          isOutgoing: true,
          status: "waiting_peer",
        };
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  lastMessage: previewTextFor(pendingMsg),
                  lastMessageTime: "Just now",
                  lastMessageAtIso: nowIso,
                  messages: [...c.messages, pendingMsg],
                }
              : c,
          ),
        );
        return;
      }

      const clientId = opts.clientId ?? crypto.randomUUID();
      const nowIso = new Date().toISOString();
      const optimistic: ChatMessage = {
        id: `opt-${clientId}`,
        clientId,
        senderId: "me",
        kind,
        text: payload.text,
        payment: payload.payment,
        replyTo: opts.replyTo,
        timestamp: formatClock(nowIso),
        createdAtIso: nowIso,
        dateGroup: "Today",
        isOutgoing: true,
        status: "sending",
      };

      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId
            ? {
                ...c,
                lastMessage: previewTextFor(optimistic),
                lastMessageTime: "Just now",
                lastMessageAtIso: nowIso,
                messages: [...c.messages.filter((m) => m.clientId !== clientId), optimistic],
              }
            : c,
        ),
      );

      try {
        const cryptoKey = await getConversationCryptoKey(
          conversationId,
          peerId,
          peerPublicKeys,
          activeKey.keyVersion,
          peerKeyVersion,
        );
        if (!cryptoKey) throw new Error("Unable to derive conversation encryption key");

        const tag = buildKeyPairTag(uid, activeKey.keyVersion, peerId, peerKeyVersion);
        const aad = `${conversationId}:${uid}:${tag}`;
        const encrypted = await encryptChatPayload(cryptoKey, payload, aad);

        const res = await fetch(`/api/chat/conversations/${conversationId}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            kind,
            ciphertext: encrypted.ciphertext,
            iv: encrypted.iv,
            senderKeyVersion: activeKey.keyVersion,
            recipientKeyVersion: peerKeyVersion,
            clientId,
            replyToId: opts.replyTo?.id && isUuid(opts.replyTo.id) ? opts.replyTo.id : null,
            paymentTransferId: opts.paymentTransferId ?? null,
          }),
        });

        if (!res.ok) {
          throw new Error("Send failed");
        }
        const data = (await res.json()) as { message: ApiMessageEnvelope };
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.clientId === clientId
                      ? {
                          ...m,
                          id: data.message.id,
                          status: data.message.deliveredAt ? "delivered" : "sent",
                          expiresAt: data.message.expiresAt ?? null,
                        }
                      : m,
                  ),
                }
              : c,
          ),
        );
      } catch (err) {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.clientId === clientId ? { ...m, status: "failed" } : m,
                  ),
                }
              : c,
          ),
        );
        throw err;
      }
    },
    [getConversationCryptoKey, getSelfOutboxKey],
  );

  const sendMessage = useCallback(
    async (conversationId: string, text: string, replyTo?: ChatMessage["replyTo"]) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      await sendEncryptedPayload(conversationId, "text", { text: trimmed, ...(replyTo ? { replyTo } : {}) }, { replyTo });
    },
    [sendEncryptedPayload],
  );

  const sendPaymentMessage = useCallback(
    async (conversationId: string, payment: ChatPaymentData) => {
      await sendEncryptedPayload(
        conversationId,
        "payment",
        { payment },
        { paymentTransferId: payment.transferId },
      );
    },
    [sendEncryptedPayload],
  );

  // Retry a failed outgoing bubble in place: the same clientId is reused, so the
  // server-side idempotent insert (unique conversationId+clientId) can never duplicate
  // the message even if the original attempt actually landed but its response was lost.
  const resendMessage = useCallback(
    async (conversationId: string, clientId: string) => {
      const conv = conversationsRef.current.find((c) => c.id === conversationId);
      const failed = conv?.messages.find((m) => m.clientId === clientId && m.isOutgoing);
      if (!conv || !failed) return;
      if (!failed.text && !failed.payment) return;
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId
            ? { ...c, messages: c.messages.filter((m) => m.clientId !== clientId) }
            : c,
        ),
      );
      await sendEncryptedPayload(
        conversationId,
        failed.payment ? "payment" : "text",
        failed.payment ? { payment: failed.payment } : { text: failed.text ?? "", ...(failed.replyTo ? { replyTo: failed.replyTo } : {}) },
        { replyTo: failed.replyTo, paymentTransferId: failed.payment?.transferId, clientId },
      );
    },
    [sendEncryptedPayload],
  );

  const editMessage = useCallback(
    async (conversationId: string, messageId: string, newText: string) => {
      const uid = currentUserIdRef.current;
      const activeKey = myKeyRef.current;
      const conv = conversationsRef.current.find((c) => c.id === conversationId);
      const existingMsg = conv?.messages.find((m) => m.id === messageId);
      if (!uid || !activeKey || !conv || !existingMsg) return;

      if (messageId.startsWith("pending-")) {
        const clientId = messageId.slice("pending-".length);
        const selfKey = await getSelfOutboxKey();
        if (!selfKey) return;
        const pendingList = await loadPendingOutboxForConversation(uid, conversationId).catch(() => []);
        const existingRec = pendingList.find((r) => r.clientId === clientId);
        if (!existingRec) return;
        const encrypted = await encryptChatPayload(
          selfKey,
          { text: newText.trim(), ...(existingMsg.replyTo ? { replyTo: existingMsg.replyTo } : {}) },
          `outbox:${conversationId}:${clientId}`,
        );
        await savePendingOutboxItem({
          ...existingRec,
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
        });
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === messageId ? { ...m, text: newText.trim(), isEdited: true } : m,
                  ),
                }
              : c,
          ),
        );
        return;
      }

      const peerId = conv.friend.userId ?? conv.friend.id;
      const peerVer = conv.friend.activeKeyVersion ?? 1;
      const cryptoKey = await getConversationCryptoKey(
        conversationId,
        peerId,
        conv.friend.publicKeys,
        activeKey.keyVersion,
        peerVer,
      );
      if (!cryptoKey) return;

      const tag = buildKeyPairTag(uid, activeKey.keyVersion, peerId, peerVer);
      const aad = `${conversationId}:${uid}:${tag}`;
      const encrypted = await encryptChatPayload(
        cryptoKey,
        { text: newText.trim(), ...(existingMsg.replyTo ? { replyTo: existingMsg.replyTo } : {}) },
        aad,
      );

      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId
            ? {
                ...c,
                messages: c.messages.map((m) =>
                  m.id === messageId ? { ...m, text: newText.trim(), isEdited: true } : m,
                ),
              }
            : c,
        ),
      );

      await fetch(`/api/chat/conversations/${conversationId}/messages/${messageId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "edit", ciphertext: encrypted.ciphertext, iv: encrypted.iv }),
      });
    },
    [getConversationCryptoKey, getSelfOutboxKey],
  );

  const deleteMessage = useCallback(
    async (conversationId: string, messageId: string, scope: "me" | "everyone") => {
      if (messageId.startsWith("pending-")) {
        const clientId = messageId.slice("pending-".length);
        await deletePendingOutboxItem(clientId).catch(() => {});
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? { ...c, messages: c.messages.filter((m) => m.id !== messageId) }
              : c,
          ),
        );
        return;
      }

      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId
            ? {
                ...c,
                messages:
                  scope === "me"
                    ? c.messages.filter((m) => m.id !== messageId)
                    : c.messages.map((m) =>
                        m.id === messageId
                          ? { ...m, text: "This message was deleted", payment: undefined, isDeleted: true, isPinned: false }
                          : m,
                      ),
              }
            : c,
        ),
      );

      await fetch(`/api/chat/conversations/${conversationId}/messages/${messageId}?scope=${scope}`, {
        method: "DELETE",
      });
    },
    [],
  );

  const togglePinMessage = useCallback(async (conversationId: string, messageId: string, isPinned: boolean) => {
    if (messageId.startsWith("pending-")) return;
    setConversations((prev) =>
      prev.map((c) =>
        c.id === conversationId
          ? { ...c, messages: c.messages.map((m) => (m.id === messageId ? { ...m, isPinned } : m)) }
          : c,
      ),
    );
    await fetch(`/api/chat/conversations/${conversationId}/messages/${messageId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "pin", isPinned }),
    });
  }, []);

  const toggleBookmarkMessage = useCallback(async (conversationId: string, messageId: string, isBookmarked: boolean) => {
    if (messageId.startsWith("pending-")) return;
    setConversations((prev) =>
      prev.map((c) =>
        c.id === conversationId
          ? { ...c, messages: c.messages.map((m) => (m.id === messageId ? { ...m, isBookmarked } : m)) }
          : c,
      ),
    );
    await fetch(`/api/chat/conversations/${conversationId}/messages/${messageId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "bookmark", isBookmarked }),
    });
  }, []);

  const updateConversationState = useCallback(
    async (
      conversationId: string,
      patch: {
        action?: "clear" | "delete" | "read" | "delivered";
        isPinned?: boolean;
        isMuted?: boolean;
        isArchived?: boolean;
        isLocked?: boolean;
        /** Required server-side when unlocking or deleting a locked conversation. */
        lockPin?: string;
        autoDeleteTime?: ChatAutoDeleteOption;
      },
    ) => {
      if (patch.action === "clear") {
        if (currentUserIdRef.current) {
          void clearPendingOutboxForConversation(currentUserIdRef.current, conversationId).catch(() => {});
        }
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId ? { ...c, messages: [], lastMessage: "Chat cleared", unreadCount: 0 } : c,
          ),
        );
      } else if (patch.action === "delete") {
        if (currentUserIdRef.current) {
          void clearPendingOutboxForConversation(currentUserIdRef.current, conversationId).catch(() => {});
        }
        setConversations((prev) => prev.filter((c) => c.id !== conversationId));
        if (activeConvIdRef.current === conversationId) setActiveConversationIdRaw(null);
      } else {
        const autoDeleteMap: Record<ChatAutoDeleteOption, number | null> = {
          off: null,
          "24h": 86_400,
          "7d": 604_800,
          "30d": 2_592_000,
          "90d": 7_776_000,
        };
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  ...(patch.isPinned !== undefined ? { isPinned: patch.isPinned } : {}),
                  ...(patch.isMuted !== undefined ? { isMuted: patch.isMuted } : {}),
                  ...(patch.isArchived !== undefined ? { isArchived: patch.isArchived } : {}),
                  ...(patch.isLocked !== undefined ? { isLocked: patch.isLocked } : {}),
                  ...(patch.autoDeleteTime !== undefined ? { autoDeleteSeconds: autoDeleteMap[patch.autoDeleteTime] } : {}),
                }
              : c,
          ),
        );
      }

      return await fetch(`/api/chat/conversations/${conversationId}/state`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
    },
    [],
  );

  const sendTyping = useCallback((conversationId: string, isTyping: boolean) => {
    const now = Date.now();
    const last = lastTypingSentRef.current.get(conversationId) ?? 0;
    if (isTyping && now - last < 2000) return;
    lastTypingSentRef.current.set(conversationId, now);
    void fetch(`/api/chat/conversations/${conversationId}/typing`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ isTyping }),
    });
  }, []);

  const updateSettings = useCallback(async (patch: Partial<Omit<ChatSettingsState, "hasLockPin">>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    const res = await fetch("/api/chat/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = (await res.json()) as { settings: ChatSettingsState };
      setSettings(data.settings);
    }
  }, []);

  const setChatLockPin = useCallback(async (pin: string, currentPin?: string) => {
    const res = await fetch("/api/chat/settings/lock-pin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "set", pin, ...(currentPin ? { currentPin } : {}) }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      return { ok: false, error: err?.error?.message ?? "Could not save PIN" };
    }
    const data = (await res.json()) as { settings: ChatSettingsState };
    setSettings(data.settings);
    return { ok: true };
  }, []);

  const verifyChatLockPin = useCallback(async (pin: string) => {
    const res = await fetch("/api/chat/settings/lock-pin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "verify", pin }),
    });
    return res.ok;
  }, []);

  const lockChatFolder = useCallback(async () => {
    await fetch("/api/chat/settings/lock-pin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "lock" }),
    }).catch(() => {});
  }, []);

  const removeChatLockPin = useCallback(async (pin: string) => {
    const res = await fetch("/api/chat/settings/lock-pin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "remove", pin }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      return { ok: false, error: err?.error?.message ?? "Incorrect PIN" };
    }
    const data = (await res.json()) as { settings: ChatSettingsState };
    setSettings(data.settings);
    return { ok: true };
  }, []);

  const blockUser = useCallback(async (userId: string) => {
    const res = await fetch("/api/chat/blocks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId }),
    });
    if (res.ok) {
      await Promise.all([refreshSettingsAndBlocks(), refreshConversations()]);
    }
  }, [refreshConversations, refreshSettingsAndBlocks]);

  const unblockUser = useCallback(async (userId: string) => {
    setBlockedUsers((prev) => prev.filter((b) => b.id !== userId));
    const res = await fetch(`/api/chat/blocks/${encodeURIComponent(userId)}`, { method: "DELETE" });
    if (res.ok) {
      await Promise.all([refreshSettingsAndBlocks(), refreshConversations()]);
    }
  }, [refreshConversations, refreshSettingsAndBlocks]);

  const setupE2eePin = useCallback(
    async (pin: string) => {
      const uid = currentUserIdRef.current;
      if (!uid) return { ok: false, error: "Sign in first" };
      try {
        const write = await withChatKeyMutationLock(uid, async () => {
          // Serialize first-time/reset setup across tabs, then re-read the server inside the
          // lock. The loser adopts the winner's state instead of publishing a second identity.
          const keysRes = await fetch("/api/chat/keys", { cache: "no-store" }).catch(() => null);
          if (!keysRes?.ok) return { kind: "fetch_failed" as const };
          const keyData = (await keysRes.json().catch(() => null)) as ChatKeysApiResponse | null;
          if (!keyData) return { kind: "fetch_failed" as const };

          const serverActiveVersion = keyData.activeKeyVersion;
          const publicKeys = keyData.publicKeys ?? {};
          if (serverActiveVersion && keyData.backup) {
            return {
              kind: "already_backed_up" as const,
              backup: keyData.backup,
              publicKeys,
            };
          }

          const latestLocal = myKeyRef.current ?? (await loadLocalChatKey(uid).catch(() => null));
          const reusableLocal = serverActiveVersion
            ? latestLocal?.keyVersion === serverActiveVersion
              ? latestLocal
              : await loadLocalChatKeyByVersion(uid, serverActiveVersion).catch(() => null)
            : latestLocal;

          if (reusableLocal) {
            if (
              serverActiveVersion &&
              keyData.fingerprint &&
              keyData.fingerprint.toLowerCase() !== reusableLocal.fingerprint.toLowerCase()
            ) {
              return { kind: "mismatch" as const };
            }
            const pepper = await fetchBackupPepper();
            if (!pepper) return { kind: "pepper_unavailable" as const };
            const backup = await wrapPrivateKeyWithPin(reusableLocal.privateKeyJwk, pin, undefined, pepper);
            const res = await fetch("/api/chat/keys", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(
                serverActiveVersion
                  ? { backup }
                  : {
                      publicKeyJwk: reusableLocal.publicKeyJwk,
                      fingerprint: reusableLocal.fingerprint,
                      backup,
                    },
              ),
            });
            return {
              kind: "reused" as const,
              record: reusableLocal,
              backup,
              publicKeys,
              res,
              reset: false,
            };
          }

          const pair = await generateIdentityKeyPair();
          const pepper = await fetchBackupPepper();
          if (!pepper) return { kind: "pepper_unavailable" as const };
          const backup = await wrapPrivateKeyWithPin(pair.privateKeyJwk, pin, undefined, pepper);
          const endpoint = serverActiveVersion ? "/api/chat/keys/reset" : "/api/chat/keys";
          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              publicKeyJwk: pair.publicKeyJwk,
              fingerprint: pair.fingerprint,
              backup,
            }),
          });
          return {
            kind: "created" as const,
            pair,
            backup,
            publicKeys,
            res,
            reset: Boolean(serverActiveVersion),
          };
        });

        if (write.kind === "fetch_failed") {
          return { ok: false, error: "Could not verify encryption keys. Try again." };
        }
        if (write.kind === "pepper_unavailable") {
          return { ok: false, error: "Chat backup hardening is unavailable right now. Try again later." };
        }
        if (write.kind === "already_backed_up") {
          hasServerKeyRef.current = true;
          setServerBackup(write.backup);
          setServerPublicKeys(write.publicKeys);
          setE2eeStatus("needs_unlock");
          return { ok: false, error: "Encryption keys already exist. Enter your Chat PIN to unlock." };
        }
        if (write.kind === "mismatch") {
          return { ok: false, error: "Encryption keys changed. Unlock chat first" };
        }
        if (!write.res.ok) return { ok: false, error: "Could not save encryption keys" };

        const data = (await write.res.json()) as { keyVersion: number; fingerprint: string };
        // POST /keys is deliberately conflict-safe server-side: when another tab or device wins,
        // it returns the winner's fingerprint rather than an error. Saving this tab's losing
        // private key under that response would recreate the exact split-brain key collision.
        const localFingerprint =
          write.kind === "reused" ? write.record.fingerprint : write.pair.fingerprint;
        if (data.fingerprint.toLowerCase() !== localFingerprint.toLowerCase()) {
          return { ok: false, error: "Encryption keys changed. Unlock chat first" };
        }
        if (write.reset) {
          // Retain historical keyVersion entries locally so pre-rotation messages remain readable.
          derivedKeyCacheRef.current.clear();
          selfOutboxKeyCacheRef.current = null;
        }
        const record: LocalChatKeyRecord =
          write.kind === "reused"
            ? {
                ...write.record,
                keyVersion: data.keyVersion,
                fingerprint: data.fingerprint,
              }
            : {
                userId: uid,
                keyVersion: data.keyVersion,
                privateKeyJwk: write.pair.privateKeyJwk,
                publicKeyJwk: write.pair.publicKeyJwk,
                fingerprint: data.fingerprint,
              };
        await saveLocalChatKey(record);
        setMyKey(record);
        myKeyRef.current = record;
        hasServerKeyRef.current = true;
        setServerBackup({ ...write.backup, keyVersion: data.keyVersion });
        setServerPublicKeys({ ...write.publicKeys, [data.keyVersion]: record.publicKeyJwk });
        setE2eeStatus("ready");
        await revalidateUnlockedMessages();
        return { ok: true };
      } catch {
        return { ok: false, error: "Encryption setup failed" };
      }
    },
    [revalidateUnlockedMessages],
  );

  const unlockE2eePin = useCallback(
    async (pin: string) => {
      const uid = currentUserIdRef.current;
      if (!uid) return { ok: false, error: "Sign in first" };
      try {
        const readOwnKeys = async (): Promise<ChatKeysApiResponse | null> => {
          const keyRes = await fetch("/api/chat/keys", { cache: "no-store" }).catch(() => null);
          if (!keyRes?.ok) return null;
          return (await keyRes.json().catch(() => null)) as ChatKeysApiResponse | null;
        };

        let keyData: ChatKeysApiResponse | null = null;
        let backup = serverBackup;
        if (!backup) {
          keyData = await readOwnKeys();
          if (!keyData) {
            return { ok: false, error: "Could not verify encryption keys. Try again." };
          }
          backup = keyData.backup ?? null;
          if (backup) setServerBackup(backup);
          if (keyData.publicKeys) setServerPublicKeys(keyData.publicKeys);
        }
        if (!backup) return { ok: false, error: "No key backup found" };

        // v2 backups only unwrap with the server pepper that wrapped them; v1 unwraps bare.
        const pepper = backup.kdfVersion === 2 ? await fetchBackupPepper() : null;
        if (backup.kdfVersion === 2 && !pepper) {
          return { ok: false, error: "Chat backup hardening is unavailable right now. Try again later." };
        }
        const privateKeyJwk = await unwrapPrivateKeyWithPin(backup, pin, pepper ?? undefined);
        const knownPublicKeys = keyData?.publicKeys ?? serverPublicKeys;
        const knownPublicKeysRecord = knownPublicKeys as Record<string, JsonWebKey>;
        const pub =
          knownPublicKeys[backup.keyVersion] ??
          knownPublicKeysRecord[String(backup.keyVersion)] ??
          {
            kty: privateKeyJwk.kty,
            crv: privateKeyJwk.crv,
            x: privateKeyJwk.x,
            y: privateKeyJwk.y,
            ext: true,
          };
        const record: LocalChatKeyRecord = {
          userId: uid,
          keyVersion: backup.keyVersion,
          privateKeyJwk,
          publicKeyJwk: pub,
          fingerprint: "",
        };

        if (!keyData) {
          keyData = await readOwnKeys();
        }
        if (keyData) {
          record.fingerprint = keyData.fingerprint ?? "";
          if (keyData.publicKeys) setServerPublicKeys(keyData.publicKeys);
          if (keyData.backup) setServerBackup(keyData.backup);
        }

        await saveLocalChatKey(record);
        setMyKey(record);
        myKeyRef.current = record;
        derivedKeyCacheRef.current.clear();
        selfOutboxKeyCacheRef.current = null;
        setE2eeStatus("ready");

        // A v1 backup that just opened is re-wrapped as v2 and replaces the server copy, so the
        // offline-crackable form ages out of the database on its own. Best-effort: the unlock
        // already succeeded, and the next PIN change or setup retries the migration.
        if (backup.kdfVersion !== 2) {
          void (async () => {
            const rewrapPepper = await fetchBackupPepper();
            if (!rewrapPepper) return;
            const v2 = await wrapPrivateKeyWithPin(privateKeyJwk, pin, undefined, rewrapPepper).catch(() => null);
            if (!v2) return;
            const res = await fetch("/api/chat/keys", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ backup: v2 }),
            }).catch(() => null);
            if (res?.ok) setServerBackup({ ...v2, keyVersion: backup.keyVersion });
          })();
        }

        await revalidateUnlockedMessages();
        return { ok: true };
      } catch {
        return { ok: false, error: "Incorrect 6-digit Chat PIN" };
      }
    },
    [revalidateUnlockedMessages, serverBackup, serverPublicKeys],
  );

  const changeE2eePin = useCallback(async (newPin: string) => {
    const active = myKeyRef.current;
    if (!active) return { ok: false, error: "Unlock chat first" };
    try {
      const pepper = await fetchBackupPepper();
      if (!pepper) return { ok: false, error: "Chat backup hardening is unavailable right now. Try again later." };
      const backup = await wrapPrivateKeyWithPin(active.privateKeyJwk, newPin, undefined, pepper);
      const res = await fetch("/api/chat/keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ backup }),
      });
      if (!res.ok) return { ok: false, error: "Could not update backup PIN" };
      setServerBackup({ ...backup, keyVersion: active.keyVersion });
      return { ok: true };
    } catch {
      return { ok: false, error: "Failed to re-encrypt backup" };
    }
  }, []);

  const resetE2eePin = useCallback(
    async (newPin: string) => {
      const uid = currentUserIdRef.current;
      if (!uid) return { ok: false, error: "Sign in first" };
      try {
        const resetWrite = await withChatKeyMutationLock(uid, async () => {
          const pair = await generateIdentityKeyPair();
          const pepper = await fetchBackupPepper();
          if (!pepper) return { pair, backup: null, res: null };
          const backup = await wrapPrivateKeyWithPin(pair.privateKeyJwk, newPin, undefined, pepper);
          const res = await fetch("/api/chat/keys/reset", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              publicKeyJwk: pair.publicKeyJwk,
              fingerprint: pair.fingerprint,
              backup,
            }),
          });
          return { pair, backup, res };
        });
        if (!resetWrite.backup) {
          return { ok: false, error: "Chat backup hardening is unavailable right now. Try again later." };
        }
        if (!resetWrite.res || !resetWrite.res.ok) return { ok: false, error: "Could not reset encryption keys" };
        const data = (await resetWrite.res.json()) as { keyVersion: number; fingerprint: string };
        // Keep historical ${uid}:v* entries in IndexedDB while updating latest -> data.keyVersion.
        derivedKeyCacheRef.current.clear();
        selfOutboxKeyCacheRef.current = null;
        const record: LocalChatKeyRecord = {
          userId: uid,
          keyVersion: data.keyVersion,
          privateKeyJwk: resetWrite.pair.privateKeyJwk,
          publicKeyJwk: resetWrite.pair.publicKeyJwk,
          fingerprint: data.fingerprint,
        };
        await saveLocalChatKey(record);
        setMyKey(record);
        myKeyRef.current = record;
        setServerBackup({ ...resetWrite.backup, keyVersion: data.keyVersion });
        setConversations([]);
        setActiveConversationIdRaw(null);
        setE2eeStatus("ready");
        await Promise.all([refreshSettingsAndBlocks(), refreshConversations()]);
        return { ok: true };
      } catch {
        return { ok: false, error: "Key reset failed" };
      }
    },
    [refreshConversations, refreshSettingsAndBlocks],
  );

  const getSafetyNumber = useCallback(async (friend: ChatFriend): Promise<string | null> => {
    const myFp = myKeyRef.current?.fingerprint;
    const peerFp = friend.fingerprint;
    if (!myFp || !peerFp) return null;
    return computeSafetyNumber(myFp, peerFp);
  }, []);

  return (
    <ChatContext.Provider
      value={{
        isOpen,
        setIsOpen,
        isMinimized,
        setIsMinimized,
        activeConversationId,
        setActiveConversationId,
        conversations,
        setConversations,
        activeConversation,
        currentUserId,
        e2eeStatus,
        myFingerprint: myKey?.fingerprint ?? null,
        myKeyVersion: myKey?.keyVersion ?? null,
        getConversationCryptoKey,
        subscribeChatEvents,
        isLoadingConversations,
        conversationsLoadError,
        settings,
        callsEnabled,
        blockedUsers,
        totalUnreadCount,
        openChat,
        closeChat,
        isBottomNavVisibleInChat,
        setIsBottomNavVisibleInChat,
        refreshConversations,
        loadMessages,
        retryThreadLoad,
        loadOlderMessages,
        startConversation,
        sendMessage,
        resendMessage,
        sendPaymentMessage,
        editMessage,
        deleteMessage,
        togglePinMessage,
        toggleBookmarkMessage,
        updateConversationState,
        sendTyping,
        updateSettings,
        setChatLockPin,
        verifyChatLockPin,
        removeChatLockPin,
        lockChatFolder,
        blockUser,
        unblockUser,
        setupE2eePin,
        unlockE2eePin,
        changeE2eePin,
        resetE2eePin,
        getSafetyNumber,
        registerChatSurface,
      }}
    >
      {children}
    </ChatContext.Provider>
  );
}

export function useChat() {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error("useChat must be used within a ChatProvider");
  return ctx;
}

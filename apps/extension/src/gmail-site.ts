import { isGoogleEmail } from "./handle.ts";
import { applyNativePayButtonTheme } from "./pay-button.ts";

/**
 * Gmail on mail.google.com, for the Pay button there. The button appears only inside expanded email
 * message headers, as a small inline circle right after the sender's name, and never in inbox list
 * rows, collapsed thread summaries or compose windows. The email it carries comes from the sender
 * span's own `email` attribute, and it is only a hint: the website re-validates everything before any
 * money moves. Automated senders (noreply, mailer-daemon and friends) never get a button.
 */

/** Stamped on a message container once the button is in it, with the email it was injected for. */
export const FAZER_INJECTED_ATTR = "data-fazer-injected";

/**
 * The sender's name span in an expanded message header carries the sender's address in its `email`
 * attribute and Gmail's long-stable `gD` class. Recipients in the details table carry `g2` instead,
 * and collapsed thread rows carry no `email` attribute at all, so both are excluded by construction.
 */
const SENDER_CLASS = "gD";

/** An expanded message always renders its body; collapsed rows and list items never do. */
const BODY_CLASS = "a3s";

/** Per-message containers in thread view: any of these boundaries scopes one message exactly. */
const MESSAGE_CONTAINER_ATTRS = ["data-message-id", "data-legacy-message-id"];

/** Addresses nobody pays: automated mailboxes, matched on the exact local part. */
const AUTOMATED_LOCAL_PARTS = new Set([
  "noreply",
  "no-reply",
  "donotreply",
  "do-not-reply",
  "mailer-daemon",
  "postmaster",
]);

function classText(element: Element): string {
  return element.getAttribute("class") ?? "";
}

function classTokens(element: Element): string[] {
  return classText(element).split(/\s+/).filter(Boolean);
}

/** Every element under `node`, in tree order, including `node` itself when it is an element. */
function* walkElements(node: Node): Generator<Element> {
  if (node.nodeType === 1) yield node as Element;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) yield* walkElements(child);
  }
}

/** The address a sender span carries, normalized, or null when it isn't a payable person. */
export function senderEmailFromSpan(span: Element): string | null {
  const raw = span.getAttribute("email");
  if (!raw) return null;
  const email = raw.trim().toLowerCase();
  if (!isGoogleEmail(email)) return null;
  const local = email.split("@")[0].replace(/[+.].*$/, "");
  if (AUTOMATED_LOCAL_PARTS.has(local)) return null;
  return email;
}

/** True when the span is Gmail's sender-name element in an expanded header, not a recipient or chip. */
function isSenderSpan(element: Element): boolean {
  return element.tagName === "SPAN" && classTokens(element).includes(SENDER_CLASS);
}

/**
 * The per-message container an element belongs to: the nearest ancestor carrying a message-id
 * attribute or the listitem role. Null outside thread messages (search results print view and the
 * like), where the button stays out rather than guessing.
 */
export function messageContainerOf(element: Element): Element | null {
  for (let current: Element | null = element.parentElement; current; current = current.parentElement) {
    if (MESSAGE_CONTAINER_ATTRS.some((attr) => current.getAttribute(attr) !== null)) return current;
    if (current.getAttribute("role") === "listitem") return current;
  }
  return null;
}

/** True when the container renders the message body, which only expanded messages do. */
function isExpanded(container: Element): boolean {
  for (const element of walkElements(container)) {
    if (classTokens(element).includes(BODY_CLASS)) return true;
  }
  return false;
}

/**
 * True when the span sits inside compose or reply editing surfaces. Compose overlays are dialogs,
 * and inline reply recipients live inside editable regions; neither is a message anyone reads.
 */
function insideCompose(element: Element): boolean {
  for (let current: Element | null = element; current; current = current.parentElement) {
    if (current.getAttribute("role") === "dialog") return true;
    if (current.getAttribute("contenteditable") === "true") return true;
  }
  return false;
}

export interface GmailSender {
  email: string;
  span: Element;
  container: Element;
}

/**
 * The expanded-message senders on screen right now. Inbox rows, collapsed summaries, compose
 * windows and automated addresses never appear: each fails at least one layer of the sender-class,
 * per-message-container, expanded-body and editing-surface checks.
 */
export function findGmailSenders(doc: Document | Element): GmailSender[] {
  const found: GmailSender[] = [];
  for (const element of walkElements(doc)) {
    if (!isSenderSpan(element)) continue;
    const email = senderEmailFromSpan(element);
    if (!email) continue;
    const container = messageContainerOf(element);
    if (!container || !isExpanded(container)) continue;
    if (insideCompose(element)) continue;
    found.push({ email, span: element, container });
  }
  return found;
}

/**
 * Puts the button's host inline right after the sender's name span, on the same line as the address,
 * sized small so neither the recipient summary nor the timestamp moves. Returns false when the span
 * has no parent to sit in, which a detached re-render can race into.
 */
export function placeGmailPayButton(span: Element, host: HTMLElement): boolean {
  const parent = span.parentElement;
  if (!parent) return false;
  host.style.display = "inline-flex";
  host.style.verticalAlign = "middle";
  host.style.marginLeft = "6px";
  host.style.setProperty("--dots-size", "20px");
  parent.insertBefore(host, span.nextSibling);
  applyNativePayButtonTheme(host, span, { surfaceFrom: parent, fallback: "surface" });
  return true;
}

/** What the button says to a screen reader and on hover: "Pay yashar@encode.club with Fazer". */
export function gmailPayLabel(email: string): string {
  return `Pay ${email} with Fazer`;
}

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  FAZER_INJECTED_ATTR,
  findGmailSenders,
  gmailPayLabel,
  messageContainerOf,
  placeGmailPayButton,
  senderEmailFromSpan,
} from "./gmail-site.ts";
import { isGoogleEmail } from "./handle.ts";
import { ALLOWED_EMBED_ORIGINS, isProfile, panelUrl } from "./messages.ts";

/** A minimal DOM tree for the extraction logic: elements, attributes, text and tree order. */
class El {
  nodeType = 1;
  tagName: string;
  attrs = new Map<string, string>();
  childNodes: El[] = [];
  parentElement: El | null = null;
  ownText = "";
  style = {
    values: new Map<string, string>(),
    setProperty(name: string, value: string) {
      this.values.set(name, value);
    },
    display: "",
    verticalAlign: "",
    marginLeft: "",
  };

  constructor(tag: string, attrs: Record<string, string> = {}, text = "") {
    this.tagName = tag.toUpperCase();
    for (const [key, value] of Object.entries(attrs)) this.attrs.set(key, value);
    this.ownText = text;
  }

  get firstChild(): El | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): El | null {
    if (!this.parentElement) return null;
    const siblings = this.parentElement.childNodes;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }

  get textContent(): string {
    return this.ownText + this.childNodes.map((child) => child.textContent).join("");
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  appendChild<T extends El>(child: T): T {
    child.remove();
    child.parentElement = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends El>(child: T, before: El | null): T {
    child.remove();
    child.parentElement = this;
    const index = before ? this.childNodes.indexOf(before) : -1;
    if (index >= 0) this.childNodes.splice(index, 0, child);
    else this.childNodes.push(child);
    return child;
  }

  remove(): void {
    if (!this.parentElement) return;
    const siblings = this.parentElement.childNodes;
    const index = siblings.indexOf(this);
    if (index >= 0) siblings.splice(index, 1);
    this.parentElement = null;
  }

  contains(node: El): boolean {
    for (let current: El | null = node; current; current = current.parentElement) {
      if (current === this) return true;
    }
    return false;
  }
}

function h(tag: string, attrs: Record<string, string> = {}, ...children: (El | string)[]): El {
  const element = new El(tag, attrs);
  for (const child of children) {
    if (typeof child === "string") {
      element.ownText += child;
    } else {
      element.appendChild(child);
    }
  }
  return element;
}

function doc(...children: El[]): { nodeType: number; firstChild: El | null } {
  const root = new El("#document");
  for (const child of children) root.appendChild(child);
  return { nodeType: 9, firstChild: root.firstChild };
}

/** Casts the minimal test DOM onto the real DOM types the module speaks. */
const emailOf = (el: unknown) => senderEmailFromSpan(el as Element);
const sendersIn = (root: unknown) => findGmailSenders(root as Document);
const containerOf = (el: unknown) => messageContainerOf(el as Element);
const place = (span: unknown, host: HTMLElement) => placeGmailPayButton(span as Element, host);

const SENDER = "yashar@encode.club";

/** An expanded message in Gmail's thread shape: sender span, recipient summary, timestamp and body. */
function expandedMessageFixture(
  email: string = SENDER,
  containerAttrs: Record<string, string> = { "data-message-id": "msg-1" },
): { container: El; span: El } {
  const span = h("span", { class: "gD", email }, "Yashar");
  const container = h(
    "div",
    containerAttrs,
    h(
      "div",
      { class: "headerTable" },
      h("span", { class: "g2" }, "to me"),
      h("span", { class: "g3" }, "12:35 AM"),
    ),
    span,
    h("div", { class: "a3s" }, "Hi 0x_zax, the recording is ready."),
  );
  return { container, span };
}

test("reads and normalizes the sender email from the span", () => {
  const span = h("span", { class: "gD", email: "  Yashar@Encode.Club  " });
  assert.equal(emailOf(span), "yashar@encode.club");
  assert.equal(emailOf(h("span", { class: "gD" })), null);
  assert.equal(emailOf(h("span", { class: "gD", email: "not-an-email" })), null);
  assert.equal(emailOf(h("span", { class: "gD", email: "missing-tld@localhost" })), null);
});

test("validates emails exactly as the website's Google rule does", () => {
  assert.equal(isGoogleEmail("yashar@encode.club"), true);
  assert.equal(isGoogleEmail("alex+test@gmail.com"), true);
  assert.equal(isGoogleEmail("a.b-c_d@sub.domain.co"), true);
  assert.equal(isGoogleEmail("plainstring"), false);
  assert.equal(isGoogleEmail("@nodomain.com"), false);
  assert.equal(isGoogleEmail("a@b"), false);
  assert.equal(isGoogleEmail(42), false);
  assert.equal(isGoogleEmail(null), false);
});

test("filters automated senders: noreply, donotreply, mailer-daemon and tagged variants", () => {
  for (const automated of [
    "noreply@encode.club",
    "no-reply@encode.club",
    "donotreply@encode.club",
    "do-not-reply@encode.club",
    "mailer-daemon@googlemail.com",
    "postmaster@encode.club",
    "noreply+newsletter@encode.club",
    "noreply.digest@encode.club",
  ]) {
    assert.equal(emailOf(h("span", { class: "gD", email: automated })), null, automated);
  }
  assert.equal(emailOf(h("span", { class: "gD", email: "noel@encode.club" })), "noel@encode.club");
});

test("finds the sender in an expanded message header", () => {
  const { container, span } = expandedMessageFixture();
  const found = sendersIn(doc(container) as unknown as Document);
  assert.equal(found.length, 1);
  assert.equal(found[0].email, SENDER);
  assert.equal(found[0].span, span);
  assert.equal(found[0].container, container);
});

test("message containers resolve by data-message-id, data-legacy-message-id and listitem role", () => {
  for (const attrs of [{ "data-message-id": "a" }, { "data-legacy-message-id": "b" }, { role: "listitem" }] as Record<string, string>[]) {
    const { container, span } = expandedMessageFixture(SENDER, attrs);
    assert.equal(containerOf(span), container);
  }
  const bare = h("div", {}, h("span", { class: "gD", email: SENDER }));
  assert.equal(containerOf(bare.childNodes[0]), null);
});

test("excludes collapsed thread summaries, which never render a body", () => {
  const span = h("span", { class: "gD", email: SENDER }, "Yashar");
  const collapsed = h(
    "div",
    { "data-message-id": "msg-2" },
    span,
    h("span", { class: "snippet" }, "Hi 0x_zax, the recording..."),
  );
  assert.deepEqual(sendersIn(doc(collapsed) as unknown as Document), []);
});

test("excludes inbox list rows entirely", () => {
  const inboxRow = h(
    "tr",
    { class: "inbox-row" },
    h("span", { class: "gD", email: SENDER }, "Yashar"),
    h("span", { class: "subject" }, "The Recording is Here!"),
  );
  assert.deepEqual(sendersIn(doc(inboxRow) as unknown as Document), []);
});

test("excludes recipient spans in the details table, which carry g2 not gD", () => {
  const { container } = expandedMessageFixture();
  container.appendChild(h("span", { class: "g2", email: "someone-else@encode.club" }, "me"));
  const found = sendersIn(doc(container) as unknown as Document);
  assert.equal(found.length, 1);
  assert.equal(found[0].email, SENDER);
});

test("excludes compose dialogs and inline reply editing surfaces", () => {
  const compose = h(
    "div",
    { role: "dialog" },
    h("div", { "data-message-id": "draft-1" }, h("span", { class: "gD", email: SENDER }), h("div", { class: "a3s" })),
  );
  assert.deepEqual(sendersIn(doc(compose) as unknown as Document), []);

  const inline = h(
    "div",
    { contenteditable: "true" },
    h("div", { "data-message-id": "draft-2" }, h("span", { class: "gD", email: SENDER }), h("div", { class: "a3s" })),
  );
  assert.deepEqual(sendersIn(doc(inline) as unknown as Document), []);
});

test("excludes noreply senders even in fully expanded messages", () => {
  const { container } = expandedMessageFixture("noreply@encode.club");
  assert.deepEqual(sendersIn(doc(container) as unknown as Document), []);
});

test("places the button inline right after the sender span at 20px", () => {
  const { span } = expandedMessageFixture();
  const host = new El("span") as unknown as HTMLElement;
  assert.equal(place(span, host), true);
  const parent = span.parentElement!;
  const hostIndex = parent.childNodes.indexOf(host as unknown as El);
  const spanIndex = parent.childNodes.indexOf(span);
  assert.equal(hostIndex, spanIndex + 1);
  const style = (host as unknown as El).style;
  assert.equal(style.display, "inline-flex");
  assert.equal(style.verticalAlign, "middle");
  assert.equal(style.marginLeft, "6px");
  assert.equal(style.values.get("--dots-size"), "20px");
});

test("placement returns false for a detached span", () => {
  const detached = h("span", { class: "gD", email: SENDER });
  assert.equal(place(detached, new El("span") as unknown as HTMLElement), false);
});

test("the label reads the exact email for hover and screen readers", () => {
  assert.equal(gmailPayLabel(SENDER), "Pay yashar@encode.club with Fazer");
});

test("the injected-attribute contract matches the entry's dedupe stamping", () => {
  assert.equal(FAZER_INJECTED_ATTR, "data-fazer-injected");
});

test("google profiles validate end to end for the wizard handoff", () => {
  assert.equal(isProfile({ platform: "google", handle: "yashar@encode.club" }), true);
  assert.equal(isProfile({ platform: "google", handle: "not-an-email" }), false);
  assert.equal(isProfile({ platform: "google", handle: "" }), false);
  assert.equal(isProfile({ platform: "google", handle: 42 }), false);
});

test("mail.google.com is an allowed embed origin for the wizard frame bridge", () => {
  assert.equal(ALLOWED_EMBED_ORIGINS.has("https://mail.google.com"), true);
});

test("the panel URL carries the email as the google recipient", () => {
  const url = panelUrl("https://fazer.pro", { view: "pay", platform: "google", handle: SENDER }, undefined, { modal: true });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("platform"), "google");
  assert.equal(parsed.searchParams.get("to"), SENDER);
  assert.equal(parsed.searchParams.get("modal"), "1");
});

test("the source manifest registers the gmail content script", () => {
  const manifest = JSON.parse(readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8"));
  const entry = manifest.content_scripts.find((script: { js: string[] }) => script.js.includes("gmail.js"));
  assert.ok(entry, "gmail.js content script registered");
  assert.deepEqual(entry.matches, ["https://mail.google.com/*"]);
});

test("the built manifest ships gmail.js, the host permission and the Google brand asset", () => {
  const distManifestUrl = new URL("../dist/manifest.json", import.meta.url);
  if (!existsSync(distManifestUrl)) return;
  const manifest = JSON.parse(readFileSync(distManifestUrl, "utf8"));
  const entry = manifest.content_scripts.find((script: { js: string[] }) => script.js.includes("gmail.js"));
  assert.ok(entry, "gmail.js in dist manifest");
  assert.ok(manifest.host_permissions.includes("https://mail.google.com/*"), "host permission present");
  assert.ok(existsSync(new URL("../dist/gmail.js", import.meta.url)), "gmail.js bundled");
  assert.ok(existsSync(new URL("../dist/brand/google.svg", import.meta.url)), "google.svg shipped");
});

test("the module anchors on the sender class and expanded-body proof only", () => {
  const source = readFileSync(new URL("./gmail-site.ts", import.meta.url), "utf8");
  assert.ok(source.includes('"gD"'), "sender class anchor");
  assert.ok(source.includes('"a3s"'), "expanded body anchor");
});

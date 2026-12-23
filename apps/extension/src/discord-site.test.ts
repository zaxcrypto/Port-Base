import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  discordPayLabel,
  discordProfileKind,
  discordUserIdFromCdnUrl,
  extractDiscordNames,
  extractDiscordProfile,
  extractDiscordUserId,
  FAZER_INJECTED_ATTR,
  findBannerActionRow,
  findDiscordProfileRoots,
  findModalActionRow,
  placeDiscordPayButton,
} from "./discord-site.ts";
import { isDiscordUserId } from "./handle.ts";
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
    position: "",
    top: "",
    right: "",
    zIndex: "",
    margin: "",
    alignSelf: "",
    flexShrink: "",
  };
  rect: { height: number; width?: number } | null = null;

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

  getBoundingClientRect(): { height: number } {
    return this.rect ?? { height: 0 };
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

const USER_ID = "80351110224678912";
const AVATAR = `https://cdn.discordapp.com/avatars/${USER_ID}/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.webp?size=128`;
const FRIEND_ID = "347987654321098765";
const FRIEND_AVATAR = `https://cdn.discordapp.com/avatars/${FRIEND_ID}/ffffeeeeaaaaeeeeffffeeeeaaaaeeee.png?size=32`;

test("reads the user ID from avatar, guild avatar and banner CDN URLs", () => {
  assert.equal(discordUserIdFromCdnUrl(AVATAR), USER_ID);
  assert.equal(
    discordUserIdFromCdnUrl(`https://cdn.discordapp.com/guilds/1234567890123456789/users/${USER_ID}/avatars/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.webp?size=256`),
    USER_ID,
  );
  assert.equal(discordUserIdFromCdnUrl(`https://cdn.discordapp.com/banners/${USER_ID}/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.webp?size=600`), USER_ID);
  assert.equal(discordUserIdFromCdnUrl(`https://media.discordapp.net/avatars/${USER_ID}/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.webp`), USER_ID);
});

test("rejects default avatars, foreign hosts, bad IDs and non-URLs", () => {
  assert.equal(discordUserIdFromCdnUrl("https://cdn.discordapp.com/embed/avatars/3.png"), null);
  assert.equal(discordUserIdFromCdnUrl(`https://evil.example/avatars/${USER_ID}/aaaaeeeeaaaaeeeeaaaaeeeeaaaaeeee.png`), null);
  assert.equal(discordUserIdFromCdnUrl(`http://cdn.discordapp.com/avatars/${USER_ID}/aaaaeeeeaaaaeeeeaaaaeeeeaaaaeeee.png`), null);
  assert.equal(discordUserIdFromCdnUrl("https://cdn.discordapp.com/avatars/012345678901234567/aaaaeeeeaaaaeeeeaaaaeeeeaaaaeeee.png"), null);
  assert.equal(discordUserIdFromCdnUrl("https://cdn.discordapp.com/avatars/123/aaaaeeeeaaaaeeeeaaaaeeeeaaaaeeee.png"), null);
  assert.equal(discordUserIdFromCdnUrl("not a url"), null);
  assert.equal(discordUserIdFromCdnUrl(""), null);
});

test("validates Discord user IDs exactly as the website does", () => {
  assert.equal(isDiscordUserId(USER_ID), true);
  assert.equal(isDiscordUserId("12345678901234567"), true);
  assert.equal(isDiscordUserId("1234567890123456789"), true);
  assert.equal(isDiscordUserId("patluffofficial"), false);
  assert.equal(isDiscordUserId("012345678901234567"), false);
  assert.equal(isDiscordUserId("12345678901234567890"), false);
  assert.equal(isDiscordUserId(123), false);
  assert.equal(isDiscordUserId(null), false);
});

/** A profile popout in Discord's current shape: stable class, banner, circular action buttons, avatar, names. */
function popoutFixture(): El {
  // The circular banner buttons each sit in their own wrapper, the wrappers direct siblings in one
  // horizontal flex row: `row > [addFriendWrapper > button, moreWrapper > button]`.
  const row = h("div", { class: "bannerButtonsRow_f9a4c9", style: "display: flex; flex-direction: row; flex-wrap: nowrap; align-items: center;" });
  const addFriend = h("button", { class: "bannerButton_c69a7b", "aria-label": "Add Friend" });
  addFriend.rect = { height: 32 };
  const more = h("button", { class: "bannerButton_c69a7b", "aria-label": "More" });
  more.rect = { height: 32 };
  row.appendChild(h("div", { class: "buttonWrapper_aa11bb" }, addFriend));
  row.appendChild(h("div", { class: "buttonWrapper_cc22dd" }, more));
  return h(
    "div",
    { class: "user-profile-popout custom-user-profile-theme" },
    h(
      "div",
      { class: "banner_ab876d" },
      row,
      h(
        "div",
        { class: "avatarWrapper_c69a7b" },
        h("img", { class: "avatar_c69a7b", src: AVATAR }),
      ),
    ),
    h(
      "div",
      { class: "userPopoutInner_c69a7b" },
      h("div", { class: "displayName_abc123" }, "Ali"),
      h("div", { class: "userTagUsername_def456" }, "patluffofficial"),
    ),
  );
}

/** The full profile modal: left pane with the rectangular action row `[Add Friend] [Chat] [...]`, plus a close X at top-right. */
function modalFixture(): El {
  const addFriend = h("button", { class: "button_primary_aa11bb" }, "Add Friend");
  const chat = h("button", { class: "button_icon_bb22cc", "aria-label": "Message" });
  chat.rect = { height: 32 };
  const more = h("button", { class: "button_icon_bb22cc", "aria-label": "More" });
  more.rect = { height: 32 };
  return h(
    "div",
    { class: "user-profile-modal-v2 custom-user-profile-theme" },
    h(
      "div",
      { class: "modalHeader_dd33ee" },
      h("button", { class: "closeButton_ee44ff", "aria-label": "Close" }, "X"),
    ),
    h(
      "div",
      { class: "profilePaneLeft_ff55aa" },
      h("img", { class: "avatar_c69a7b", src: AVATAR }),
      h("div", { class: "displayName_abc123" }, "Ali"),
      h("div", { class: "userTagUsername_def456" }, "patluffofficial"),
      h("div", { class: "profileButtons_a1b2c3", style: "display: flex; flex-direction: row;" }, addFriend, chat, more),
    ),
  );
}

test("extracts the exact username, display name and user ID from a profile popout", () => {
  const root = popoutFixture();
  assert.equal(discordProfileKind(root as unknown as Element), "popout");
  assert.equal(extractDiscordUserId(root as unknown as Element), USER_ID);
  const names = extractDiscordNames(root as unknown as Element);
  assert.equal(names.username, "patluffofficial");
  assert.equal(names.displayName, "Ali");
  const profile = extractDiscordProfile(root as unknown as Element);
  assert.equal(profile?.userId, USER_ID);
  assert.equal(profile?.username, "patluffofficial");
  assert.equal(profile?.kind, "popout");
});

test("reads the user ID from a banner background-image when the avatar is Discord's default", () => {
  const root = h(
    "div",
    { class: "user-profile-modal-v2" },
    h("div", {
      class: "banner_ab876d",
      style: `background-image: url("https://cdn.discordapp.com/banners/${USER_ID}/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.webp?size=600");`,
    }),
    h("img", { class: "avatar_c69a7b", src: "https://cdn.discordapp.com/embed/avatars/2.png" }),
  );
  assert.equal(discordProfileKind(root as unknown as Element), "modal");
  assert.equal(extractDiscordUserId(root as unknown as Element), USER_ID);
});

test("reads guild member avatars", () => {
  const root = h(
    "div",
    { class: "userPopoutOuter_c69a7b" },
    h("img", { class: "avatar_c69a7b", src: `https://cdn.discordapp.com/guilds/1234567890123456789/users/${USER_ID}/avatars/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.webp?size=128` }),
  );
  assert.equal(extractDiscordUserId(root as unknown as Element), USER_ID);
});

test("never mistakes a mutual friend's or tab panel avatar for the profile owner's", () => {
  const root = h(
    "div",
    { class: "user-profile-popout" },
    h("img", { class: "avatar_c69a7b", src: "https://cdn.discordapp.com/embed/avatars/4.png" }),
    h(
      "div",
      { class: "mutualFriendsRow_aa11bb", role: "tabpanel" },
      h("img", { class: "avatar_c69a7b", src: FRIEND_AVATAR }),
    ),
  );
  assert.equal(extractDiscordUserId(root as unknown as Element), null);

  const withTabPanel = h(
    "div",
    { class: "user-profile-modal" },
    h("img", { class: "avatar_c69a7b", src: AVATAR }),
    h("div", { role: "tabpanel" }, h("img", { class: "avatar_c69a7b", src: FRIEND_AVATAR })),
  );
  assert.equal(extractDiscordUserId(withTabPanel as unknown as Element), USER_ID);
});

test("returns null when only a default avatar exists, rather than guessing", () => {
  const root = h(
    "div",
    { class: "user-profile-popout" },
    h("img", { class: "avatar_c69a7b", src: "https://cdn.discordapp.com/embed/avatars/0.png" }),
    h("div", { class: "userTagUsername_def456" }, "patluffofficial"),
  );
  assert.equal(extractDiscordUserId(root as unknown as Element), null);
  assert.equal(extractDiscordProfile(root as unknown as Element), null);
});

test("finds only outermost profile surfaces and nothing in chat, member lists or sidebars", () => {
  const modal = h("div", { class: "user-profile-modal-v2 custom-user-profile-theme" }, h("div", { class: "userPopoutOuter_inner" }));
  const chat = h(
    "div",
    { class: "chatContent_a9d558" },
    h("li", { id: "chat-messages-123-456" }, h("img", { class: "avatar_c69a7b", src: FRIEND_AVATAR })),
    h("div", { "data-list-item-id": `members-${FRIEND_ID}`, class: "member_aa11bb" }),
    h("aside", { class: "user-profile-sidebar" }),
  );
  const popout = popoutFixture();
  const selfPopout = h("div", { class: "user-profile-popout accountProfilePopout_aa11bb" });
  const tree = doc(chat, popout, modal, selfPopout);

  const roots = findDiscordProfileRoots(tree as unknown as Document);
  assert.equal(roots.length, 2);
  assert.equal(roots[0], popout as unknown as Element);
  assert.equal(roots[1], modal as unknown as Element);
});

test("popout: the Pay button is a direct sibling in the outer flex row, first on one horizontal line", () => {
  const root = popoutFixture();
  const host = new El("span") as unknown as HTMLElement;
  assert.equal(placeDiscordPayButton(root as unknown as Element, host), true);

  const row = findBannerActionRow(root as unknown as Element)!;
  assert.ok(row);
  const fixtureRow = row as unknown as El;
  // The row holds the two button wrappers as direct siblings, and the host joins them directly, first.
  assert.equal(fixtureRow.childNodes[0], host as unknown as El);
  assert.equal(fixtureRow.childNodes.length, 3);
  assert.equal((host as unknown as El).parentElement, fixtureRow);
  // Never inside a wrapper: the wrappers still hold exactly their own button.
  assert.equal((fixtureRow.childNodes[1] as El).childNodes.length, 1);
  assert.equal((fixtureRow.childNodes[2] as El).childNodes.length, 1);
  assert.equal((host as unknown as El).style.values.get("--dots-size"), "32px");
  assert.equal((host as unknown as El).style.flexShrink, "0");
  // No absolute positioning on the row path: one straight horizontal line comes from the flex row itself.
  assert.equal((host as unknown as El).style.position, "");

  // Placing again never duplicates the host.
  assert.equal(placeDiscordPayButton(root as unknown as Element, host), true);
  assert.equal(fixtureRow.childNodes.filter((child) => (child as unknown) === host).length, 1);
});

test("modal: the Pay button appends at the end of the Add Friend / Chat / More action row, never top-right", () => {
  const root = modalFixture();
  const host = new El("span") as unknown as HTMLElement;
  assert.equal(placeDiscordPayButton(root as unknown as Element, host), true);

  const row = findModalActionRow(root as unknown as Element)! as unknown as El;
  assert.ok(row);
  // [Add Friend] [Chat] [...] [Fazer]: the host is the row's last child.
  assert.equal(row.childNodes.length, 4);
  assert.equal(row.childNodes[3], host as unknown as El);
  assert.equal((row.childNodes[0] as El).textContent, "Add Friend");
  assert.equal((host as unknown as El).style.values.get("--dots-size"), "32px");
  assert.equal((host as unknown as El).style.margin, "0 0 0 8px");
  assert.equal((host as unknown as El).style.flexShrink, "0");
  // Never absolutely positioned over the modal's close (X) corner.
  assert.equal((host as unknown as El).style.position, "");
  assert.equal((host as unknown as El).style.top, "");
  assert.equal((host as unknown as El).style.right, "");
  // And never a direct child of the modal root itself.
  assert.notEqual((host as unknown as El).parentElement, root);
});

test("modal: use the square footprint only for compact siblings within the size limit", () => {
  for (const [width, height, expected] of [[36, 32, 36], [32, 36, 36], [120, 32, 32], [54, 48, 48]] as const) {
    const root = modalFixture() as unknown as Element;
    const row = findModalActionRow(root) as unknown as El;
    row.childNodes[2]!.rect = { width, height };
    const host = new El("span");
    assert.equal(placeDiscordPayButton(root, host as unknown as HTMLElement), true);
    assert.equal(host.style.values.get("--dots-size"), expected + "px");
  }
});

test("modal: without the action row there is no injection and no top-right fallback", () => {
  const root = h(
    "div",
    { class: "user-profile-modal-v2" },
    h("button", { class: "closeButton_ee44ff", "aria-label": "Close" }, "X"),
    h("img", { class: "avatar_c69a7b", src: AVATAR }),
  );
  const host = new El("span") as unknown as HTMLElement;
  assert.equal(placeDiscordPayButton(root as unknown as Element, host), false);
  assert.equal((host as unknown as El).parentElement, null);
  assert.equal((host as unknown as El).style.position, "");
  assert.equal((host as unknown as El).style.top, "");
});

test("modal: the action row is also found by its Add Friend button text without the class hint", () => {
  const addFriend = h("button", { class: "button_primary_aa11bb" }, "Add Friend");
  const more = h("button", { class: "button_icon_bb22cc", "aria-label": "More" });
  const row = h("div", { class: "actionsGeneric_00ffee" }, addFriend, more);
  const root = h(
    "div",
    { class: "user-profile-modal" },
    h("img", { class: "avatar_c69a7b", src: AVATAR }),
    row,
  );
  assert.equal(findModalActionRow(root as unknown as Element) as unknown as El, row);
  const host = new El("span") as unknown as HTMLElement;
  assert.equal(placeDiscordPayButton(root as unknown as Element, host), true);
  assert.equal((host as unknown as El).parentElement, row);
});

test("popout: falls back to an absolute top-right position when no banner actions exist yet", () => {
  const root = h(
    "div",
    { class: "user-profile-popout" },
    h("img", { class: "avatar_c69a7b", src: AVATAR }),
  );
  const host = new El("span") as unknown as HTMLElement;
  assert.equal(placeDiscordPayButton(root as unknown as Element, host), true);
  const fixtureHost = host as unknown as El;
  assert.equal(fixtureHost.style.position, "absolute");
  assert.equal(fixtureHost.style.top, "12px");
  assert.equal(fixtureHost.style.right, "12px");
  assert.equal(fixtureHost.parentElement, root);
});

test("popout: a single wrapped circular button still yields the outer row, not the wrapper", () => {
  const more = h("button", { class: "bannerButton_c69a7b", "aria-label": "More" });
  const wrapper = h("div", { class: "buttonWrapper_cc22dd" }, more);
  const row = h("div", { class: "bannerButtonsRow_f9a4c9" }, wrapper);
  const root = h(
    "div",
    { class: "user-profile-popout" },
    h("div", { class: "banner_ab876d" }, row),
    h("img", { class: "avatar_c69a7b", src: AVATAR }),
  );
  assert.equal(findBannerActionRow(root as unknown as Element) as unknown as El, row);
  const host = new El("span") as unknown as HTMLElement;
  assert.equal(placeDiscordPayButton(root as unknown as Element, host), true);
  assert.equal((host as unknown as El).parentElement, row);
  assert.equal(wrapper.childNodes.length, 1);
});

test("labels the button with the username, the display name, or plainly", () => {
  const profile = extractDiscordProfile(popoutFixture() as unknown as Element)!;
  assert.equal(discordPayLabel(profile), "Pay @patluffofficial on Discord with Fazer");
  assert.equal(discordPayLabel({ ...profile, username: null }), "Pay Ali on Discord with Fazer");
  assert.equal(discordPayLabel({ ...profile, username: null, displayName: null }), "Pay on Discord with Fazer");
});

test("a Discord profile is a valid pay recipient only by numeric user ID, never by username", () => {
  assert.equal(isProfile({ platform: "discord", handle: USER_ID }), true);
  assert.equal(isProfile({ platform: "discord", handle: "patluffofficial" }), false);
  assert.equal(isProfile({ platform: "discord", handle: "jack" }), false);
  assert.equal(isProfile({ platform: "discord", handle: `<@${USER_ID}>` }), false);
  assert.equal(ALLOWED_EMBED_ORIGINS.has("https://discord.com"), true);
  assert.equal(
    panelUrl("https://fazer.pro", { view: "pay", platform: "discord", handle: USER_ID }, "dark"),
    `https://fazer.pro/panel?to=${USER_ID}&platform=discord&theme=dark`,
  );
});

test("the injection stays out of chat and member list structures by construction", () => {
  const site = readFileSync(new URL("./discord-site.ts", import.meta.url), "utf8");
  const entry = readFileSync(new URL("./discord.ts", import.meta.url), "utf8");
  for (const source of [site, entry]) {
    assert.equal(source.includes("chat-messages"), false);
    assert.equal(source.includes("data-list-item-id"), false);
    assert.equal(source.includes("peopleList"), false);
    assert.equal(source.includes("member__"), false);
  }
  // The duplicate-injection guard is stamped per user, and placement never guesses from page text.
  assert.equal(FAZER_INJECTED_ATTR, "data-fazer-injected");
  assert.ok(entry.includes("root.setAttribute(FAZER_INJECTED_ATTR, profile.userId)"));
  assert.ok(entry.includes("existing?.host.remove()"));
});

test("the built manifest registers discord.js on discord.com with its host permission", () => {
  const manifest = JSON.parse(readFileSync(new URL("../dist/manifest.json", import.meta.url), "utf8"));
  const entry = manifest.content_scripts.find((script: { js: string[] }) => script.js.includes("discord.js"));
  assert.ok(entry, "discord.js content script registered");
  assert.deepEqual(entry.matches, ["https://discord.com/*"]);
  assert.equal(entry.run_at, "document_idle");
  assert.ok(manifest.host_permissions.includes("https://discord.com/*"));
  assert.ok(existsSync(new URL("../dist/discord.js", import.meta.url)), "discord.js bundled");
  assert.ok(existsSync(new URL("../dist/brand/discord.svg", import.meta.url)), "discord brand icon shipped for the wizard splash");
});

test("the public manifest source registers the discord content script", () => {
  const manifest = JSON.parse(readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8"));
  const entry = manifest.content_scripts.find((script: { js: string[] }) => script.js.includes("discord.js"));
  assert.ok(entry, "discord.js content script in source manifest");
  assert.deepEqual(entry.matches, ["https://discord.com/*"]);
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeUsername, RESERVED_USERNAMES, validateUsername } from "./username";

const selfProfileSrc = readFileSync(join(__dirname, "..", "features", "profile", "use-self-profile.ts"), "utf8");
const sessionSrc = readFileSync(join(__dirname, "..", "components", "session.tsx"), "utf8");
const profilesSrc = readFileSync(join(__dirname, "profiles.ts"), "utf8");
const sendFazerSrc = readFileSync(join(__dirname, "..", "app", "api", "send", "fazer", "route.ts"), "utf8");
const authSrc = readFileSync(join(__dirname, "auth.ts"), "utf8");
const schemaSrc = readFileSync(join(__dirname, "..", "db", "schema.ts"), "utf8");
const migrationSrc = readFileSync(join(__dirname, "..", "..", "drizzle", "0059_profiles_username_immutable.sql"), "utf8");
const editWizardSrc = readFileSync(join(__dirname, "..", "features", "profile", "edit-profile-wizard.tsx"), "utf8");

describe("Fazer ID normalization, validation and reserved words", () => {
  it("normalizes leading @, whitespace, and uppercase before storage", () => {
    expect(normalizeUsername("  @Zax_Crypto  ")).toBe("zax_crypto");
    expect(validateUsername("  @Alice_01 ")).toEqual({ ok: true, username: "alice_01" });
  });

  it("rejects leading/trailing underscores, consecutive underscores, and invalid lengths", () => {
    expect(validateUsername("_alice").ok).toBe(false);
    expect(validateUsername("alice_").ok).toBe(false);
    expect(validateUsername("al__ice").ok).toBe(false);
    expect(validateUsername("ab").ok).toBe(false);
    expect(validateUsername("a".repeat(21)).ok).toBe(false);
  });

  it("blocks all reserved Fazer IDs", () => {
    const required = [
      "admin",
      "fazer",
      "support",
      "security",
      "system",
      "help",
      "official",
      "root",
      "null",
      "undefined",
      "pay",
      "claim",
      "wallet",
      "api",
    ];
    for (const word of required) {
      expect(RESERVED_USERNAMES.has(word)).toBe(true);
      expect(validateUsername(word).ok).toBe(false);
      expect(validateUsername(word.toUpperCase()).ok).toBe(false);
    }
  });
});

describe("Fazer ID email-prefix elimination and signup safety", () => {
  it("never derives a Fazer ID from email.split('@')[0] in profile hooks or AppLockGate", () => {
    expect(selfProfileSrc).not.toContain('split("@")');
    expect(selfProfileSrc).not.toContain("split('@')");
    expect(selfProfileSrc).toContain("if (!claimedUsername) return null;");
    expect(sessionSrc).not.toContain("session.profile?.username ?? session.user.email");
  });

  it("never auto-inserts a profiles row during auth signup or OAuth callbacks", () => {
    expect(authSrc).not.toContain("insert(profiles)");
  });
});

describe("Fazer ID permanence, DB trigger, and payment routing", () => {
  it("enforces case-insensitive uniqueness in schema and blocks overwrites in API + DB trigger", () => {
    expect(schemaSrc).toContain('uniqueIndex("profiles_username_lower_uidx")');
    expect(profilesSrc).toContain('reason: "immutable"');
    expect(profilesSrc).toContain("params.username !== undefined");
    expect(migrationSrc).toContain("BEFORE UPDATE ON \"profiles\"");
    expect(migrationSrc).toContain('OLD."username" IS NOT NULL AND NEW."username" IS DISTINCT FROM OLD."username"');
    expect(editWizardSrc).toContain("Fazer IDs are permanent and cannot be changed.");
  });

  it("routes internal Fazer payments strictly via exact case-insensitive claimed profiles.username", () => {
    expect(sendFazerSrc).toContain("getPublicProfileByUsername(db(), recipientUsername)");
    expect(sendFazerSrc).not.toContain("users.email");
    expect(profilesSrc).toContain("where(sql`lower(${profiles.username}) = ${normalized}`)");
  });
});

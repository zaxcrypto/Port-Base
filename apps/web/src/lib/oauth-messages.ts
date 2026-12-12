import type { OAuthError } from "./api/contract";
import { PLATFORM_NAMES, type Platform } from "./platforms";

/** What each `?<platform>_error=` from linking means to the person who just came back from the platform. */
function linkMessages(name: string): Record<OAuthError, string> {
  return {
    no_flow: `That link to ${name} expired or was opened in another browser. Start again from here.`,
    state_mismatch: `${name} sent back something Fazer didn't expect. Try linking again.`,
    expired: "Linking took too long. Try again.",
    already_used: `That approval from ${name} was already used. Try linking again.`,
    wrong_user: `You were signed in to a different Fazer account when ${name} sent you back. Sign in again, then link ${name}.`,
    cancelled: `You cancelled on ${name}, so nothing was linked.`,
    provider_failed: `${name} didn't confirm the account. Try again in a moment.`,
    linked_elsewhere: `That ${name} account is already linked to another Fazer account.`,
    already_linked: `Unlink your current ${name} account before linking another.`,
    unavailable: `Linking ${name} isn't available yet. Try again later.`,
  };
}

/** The message for a link's error code; anything unrecognised gets a general one. */
export function linkErrorMessage(platform: Platform, code: string): string {
  const name = PLATFORM_NAMES[platform];
  const messages = linkMessages(name);
  return Object.hasOwn(messages, code) ? messages[code as OAuthError] : `Couldn't link your ${name} account. Try again.`;
}

/** The same callback errors, when someone signed in to claim rather than to link. */
export function claimSignInErrorMessage(platform: Platform, code: string): string {
  const name = PLATFORM_NAMES[platform];
  const messages: Record<string, string> = {
    cancelled: `You cancelled on ${name}, so nothing was claimed. Sign in again when you're ready.`,
    provider_failed: `${name} didn't confirm your account. Try again in a moment.`,
    no_flow: "That sign-in expired or was opened in another browser. Start again from here.",
    expired: "Signing in took too long. Try again.",
    already_used: "That sign-in was already used. Try again.",
    state_mismatch: `${name} sent back something Fazer didn't expect. Try again.`,
    unavailable: `Signing in with ${name} isn't available yet. Try again later.`,
  };
  return Object.hasOwn(messages, code) ? messages[code] : `Couldn't sign you in with ${name}. Try again.`;
}

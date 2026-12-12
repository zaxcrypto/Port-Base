/**
 * What a Fazer password must be (#122). It approves payments and settings changes when a passkey isn't
 * there, so it has to hold up on its own: long enough, and not one of the first passwords anyone tries.
 * The server checks these again; the forms use them to say what's wrong before saving.
 */

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/** Passwords of eight or more characters that top every leaked-password list, and Fazer's own name. */
const COMMON = new Set([
  "password",
  "password1",
  "password12",
  "password123",
  "passw0rd",
  "12345678",
  "123456789",
  "1234567890",
  "87654321",
  "11111111",
  "00000000",
  "qwertyui",
  "qwertyuiop",
  "qwerty123",
  "1q2w3e4r",
  "1qaz2wsx",
  "abcd1234",
  "abc12345",
  "iloveyou",
  "sunshine",
  "princess",
  "football",
  "baseball",
  "superman",
  "starwars",
  "whatever",
  "trustno1",
  "welcome1",
  "letmein1",
  "admin123",
  "fazerpay",
  "fazer123",
]);

/** Why a password won't do, in words for the person choosing it, or null when it's fine. */
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (password.length > PASSWORD_MAX_LENGTH) return `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password)) return "That password is too easy to guess. Try a longer phrase.";
  return null;
}

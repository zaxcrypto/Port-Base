/**
 * Validation rules for Fazer's 6-digit Payment PIN.
 * Enforced identically on both frontend (instant feedback) and backend (strict rejection).
 */

export const PIN_LENGTH = 6;
export const PIN_HASH_PREFIX = "pin:v1:";

/** Well-known trivial, sequential, or pattern-based 6-digit PINs. */
const WEAK_PINS = new Set([
  "000000",
  "111111",
  "222222",
  "333333",
  "444444",
  "555555",
  "666666",
  "777777",
  "888888",
  "999999",
  "012345",
  "123456",
  "234567",
  "345678",
  "456789",
  "567890",
  "987654",
  "876543",
  "765432",
  "654321",
  "543210",
  "098765",
  "121212",
  "123123",
  "123321",
  "112233",
  "001122",
  "111222",
  "222333",
  "000111",
  "111000",
  "101010",
  "010101",
  "131313",
  "696969",
  "102030",
  "147258",
  "159357",
  "789456",
  "456123",
  "258000",
  "112211",
  "122112",
]);

/** Returns true when a stored hash in `approval_passwords` is a 6-digit Payment PIN hash. */
export function isPinHash(storedHash: string | null | undefined): boolean {
  return typeof storedHash === "string" && storedHash.startsWith(PIN_HASH_PREFIX);
}

/** Returns true when the input is syntactically a 6-digit numeric PIN. */
export function isSixDigitPin(pin: string): boolean {
  return /^\d{6}$/.test(pin);
}

/**
 * Checks whether a candidate 6-digit PIN is acceptable.
 * Returns a crisp user-facing error message when rejected, or `null` when valid.
 */
export function pinProblem(pin: string): string | null {
  if (!isSixDigitPin(pin)) {
    return "PIN must be exactly 6 digits.";
  }
  if (/^(.)\1{5}$/.test(pin) || WEAK_PINS.has(pin)) {
    return "This PIN is too easy to guess. Choose a stronger 6-digit PIN.";
  }
  // Reject 6-digit constant-step arithmetic sequences (e.g., 024680 not caught above, or any +/-1)
  const d = Array.from(pin, (c) => Number(c));
  const step = d[1] - d[0];
  if (Math.abs(step) === 1 && d.every((v, i) => i === 0 || v - d[i - 1] === step)) {
    return "This PIN is too easy to guess. Avoid sequential numbers.";
  }
  return null;
}

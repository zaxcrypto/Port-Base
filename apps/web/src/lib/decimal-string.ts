/**
 * Normalizes a JS number to a plain decimal string truncated to `maxDecimals` fraction digits,
 * expanding scientific notation first. Vault amounts travel as numbers, and the passkey approval
 * must hash exactly what the server computes - never a float artifact like "0.30000000000000004" -
 * so the client binding and the route both use this one implementation.
 */
export function decimalString(amount: number, maxDecimals: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "0";
  let str = amount.toString();
  if (/[eE]/.test(str)) {
    const [mantissa, expStr] = str.toLowerCase().split("e");
    const exponent = parseInt(expStr, 10);
    const digits = mantissa.replace(".", "");
    const pointIndex = mantissa.indexOf(".");
    const intDigits = pointIndex === -1 ? digits.length : pointIndex;
    const newPoint = intDigits + exponent;
    str =
      newPoint <= 0
        ? `0.${"0".repeat(-newPoint)}${digits}`
        : newPoint >= digits.length
          ? `${digits}${"0".repeat(newPoint - digits.length)}`
          : `${digits.slice(0, newPoint)}.${digits.slice(newPoint)}`;
  }
  const [intPart, fracPart = ""] = str.split(".");
  const frac = fracPart.slice(0, maxDecimals).replace(/0+$/, "");
  return frac ? `${intPart}.${frac}` : intPart;
}

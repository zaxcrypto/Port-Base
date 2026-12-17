import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { encode as encodeQr } from "uqr";
import { describe, expect, it, vi } from "vitest";
import { parsePaymentQr } from "@/lib/qr-parser";
import {
  createCameraAttemptGate,
  decodeImageDataWithJsQr,
  stopMediaStream,
  trackSupportsTorch,
} from "./qr-scanner-overlay";

/** Renders a real QR code matrix to RGBA pixels (like a gallery photo on canvas). */
function renderQrToRgba(payload: string, scale = 4, quietZone = 4) {
  const qr = encodeQr(payload, { ecc: "M" });
  const modules = qr.size;
  const totalModules = modules + quietZone * 2;
  const width = totalModules * scale;
  const height = width;
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255); // white background

  for (let row = 0; row < modules; row += 1) {
    for (let col = 0; col < modules; col += 1) {
      if (!qr.data[row][col]) continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const px = (col + quietZone) * scale + dx;
          const py = (row + quietZone) * scale + dy;
          const idx = (py * width + px) * 4;
          data[idx] = 0;
          data[idx + 1] = 0;
          data[idx + 2] = 0;
          data[idx + 3] = 255;
        }
      }
    }
  }
  return { data, width, height };
}

describe("QrScannerOverlay helpers & real jsQR decoding", () => {
  it("decodes a real Fazer pay link QR image locally via jsQR and parses it", () => {
    const img = renderQrToRgba("https://fazer.pro/send?fazer=0xzaxcrypto");
    const raw = decodeImageDataWithJsQr(img.data, img.width, img.height);
    expect(raw).toBe("https://fazer.pro/send?fazer=0xzaxcrypto");
    expect(parsePaymentQr(raw!)).toEqual({
      kind: "fazer",
      username: "0xzaxcrypto",
      handle: "@0xzaxcrypto",
    });
  });

  it("decodes a real EVM address QR image locally via jsQR and parses it", () => {
    const addr = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
    const img = renderQrToRgba(addr);
    const raw = decodeImageDataWithJsQr(img.data, img.width, img.height);
    expect(raw).toBe(addr);
    expect(parsePaymentQr(raw!)).toEqual({
      kind: "evm",
      address: addr,
    });
  });

  it("decodes a real Solana address QR image locally via jsQR and parses it", () => {
    const sol = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
    const img = renderQrToRgba(`solana:${sol}?amount=10`);
    const raw = decodeImageDataWithJsQr(img.data, img.width, img.height);
    expect(raw).toBe(`solana:${sol}?amount=10`);
    expect(parsePaymentQr(raw!)).toEqual({
      kind: "solana",
      address: sol,
      amount: "10",
    });
  });

  it("decodes a phishing QR image via jsQR but strictly rejects it in parsePaymentQr", () => {
    const img = renderQrToRgba("https://evil.example/drain");
    const raw = decodeImageDataWithJsQr(img.data, img.width, img.height);
    expect(raw).toBe("https://evil.example/drain");
    expect(parsePaymentQr(raw!)).toBeNull();
  });

  it("stops every MediaStream track on cleanup without throwing", () => {
    const stopA = vi.fn();
    const stopB = vi.fn(() => {
      throw new Error("already stopped");
    });
    const fakeStream = {
      getTracks: () => [{ stop: stopA }, { stop: stopB }],
    } as unknown as MediaStream;

    expect(() => stopMediaStream(fakeStream)).not.toThrow();
    expect(stopA).toHaveBeenCalledTimes(1);
    expect(stopB).toHaveBeenCalledTimes(1);
    expect(() => stopMediaStream(null)).not.toThrow();
  });

  it("single-flight camera gate allows exactly one getUserMedia per open", () => {
    const gate = createCameraAttemptGate();
    // First open: exactly one attempt may start; queued calls are refused.
    expect(gate.tryBegin()).toBe(true);
    expect(gate.tryBegin()).toBe(false);
    expect(gate.tryBegin()).toBe(false);
    // After the request settles (allow OR deny), still no automatic re-attempt.
    gate.finish();
    expect(gate.tryBegin()).toBe(false);
    // Reopen (or explicit retry): exactly one fresh attempt is allowed again.
    gate.reset();
    expect(gate.tryBegin()).toBe(true);
    expect(gate.tryBegin()).toBe(false);
  });

  it("camera gate reset releases a still-pending request so reopen never wedges", () => {
    const gate = createCameraAttemptGate();
    expect(gate.tryBegin()).toBe(true);
    // Simulate closing while the OS prompt is still up, then reopening quickly.
    gate.reset();
    expect(gate.tryBegin()).toBe(true);
  });

  it("only enables torch capability when the video track explicitly supports torch", () => {
    const supportedTrack = {
      getCapabilities: () => ({ torch: true }),
    } as unknown as MediaStreamTrack;
    const unsupportedTrack = {
      getCapabilities: () => ({ torch: false }),
    } as unknown as MediaStreamTrack;
    const safariTrack = {} as unknown as MediaStreamTrack;

    expect(trackSupportsTorch(supportedTrack)).toBe(true);
    expect(trackSupportsTorch(unsupportedTrack)).toBe(false);
    expect(trackSupportsTorch(safariTrack)).toBe(false);
    expect(trackSupportsTorch(null)).toBe(false);
  });
});

describe("Send screen QR scanner integration & scope boundaries", () => {
  const webRoot = resolve(__dirname, "..");
  const sendWizardSrc = readFileSync(
    resolve(webRoot, "app/(app)/send/send-wizard.tsx"),
    "utf8",
  );
  const scannerSrc = readFileSync(
    resolve(webRoot, "components/qr-scanner-overlay.tsx"),
    "utf8",
  );
  const receiveDrawerSrc = readFileSync(
    resolve(webRoot, "components/receive-drawer.tsx"),
    "utf8",
  );
  const walletHomeSrc = ["wallet-overview.tsx", "wallet-hero-card.tsx"]
    .map((file) => readFileSync(resolve(webRoot, "app/(app)/wallet", file), "utf8"))
    .join("\n");

  it("renders accessible QR scan triggers inside Send screen inputs and lands directly on Amount Entry (zero flash)", () => {
    const scanBtnMatches = sendWizardSrc.match(/aria-label="Scan QR code"/g) ?? [];
    expect(scanBtnMatches.length).toBeGreaterThanOrEqual(2);
    expect(sendWizardSrc).toContain("<QrScannerOverlay");
    expect(sendWizardSrc).toContain("onScan={handleQrScanned}");
    expect(sendWizardSrc).toContain("onOpenMyQr={() => setIsReceiveDrawerOpen(true)}");

    // Verify handleQrScanned jumps directly to Amount Entry and never auto-sends
    const handlerStart = sendWizardSrc.indexOf("const handleQrScanned =");
    const handlerBody = sendWizardSrc.slice(handlerStart, handlerStart + 2600);
    expect(handlerBody).toContain('setStep("amount")');
    expect(handlerBody).not.toContain('setStep("crypto-address")');
    expect(handlerBody).not.toContain("handleConfirmSend");
    expect(handlerBody).not.toContain("/api/send");

    // Verify Back button on Amount Entry lands on the relevant recipient input (never re-opens scanner)
    const backSwitch = sendWizardSrc.indexOf('case "amount":');
    const backBody = sendWizardSrc.slice(backSwitch, backSwitch + 400);
    // Swipe-preselection made the fazer back-target conditional: a preset stock skips the chain
    // picker and returns to the user picker instead, so the literal is the ternary form.
    expect(backBody).toContain('"fazer-chain"');
    expect(backBody).toContain('setStep("crypto-address")');
    expect(backBody).not.toContain("setIsQrScannerOpen(true)");
  });

  it("keeps Receive drawer untouched and wires 4th Scan quick action on Home", () => {
    expect(receiveDrawerSrc).not.toContain("QrScannerOverlay");
    expect(receiveDrawerSrc).not.toContain("Scan QR code");
    expect(walletHomeSrc).toContain('label="Scan"');
    expect(walletHomeSrc).toContain("QrScanIcon");
    expect(walletHomeSrc).toContain("<QrScannerOverlay");
  });

  it("implements Google Pay-style scanner UX, Telegram fallback, and visibilitychange cleanup", () => {
    expect(scannerSrc).toContain('facingMode: { ideal: "environment" }');
    expect(scannerSrc).toContain("playsInline");
    expect(scannerSrc).toContain("visibilitychange");
    expect(scannerSrc).toContain("Upload from gallery");
    expect(scannerSrc).toContain("Use Telegram Camera");
    expect(scannerSrc).toContain("Try camera again");
    expect(scannerSrc).toContain("My QR");
    expect(scannerSrc).toContain("Scan any QR code to pay");
    expect(scannerSrc).toContain("Fazer · EVM · Solana · USDC");
  });

  it("requests the camera exactly once per open, single-flight gate, no retry loops", () => {
    // Exactly one getUserMedia call site, with the single safe non-throwing constraint.
    const gumCalls = scannerSrc.match(/getUserMedia\(/g) ?? [];
    expect(gumCalls).toHaveLength(1);
    expect(scannerSrc).not.toContain('exact: "environment"');
    // Single-flight gate guards the only request.
    expect(scannerSrc).toContain("createCameraAttemptGate");
    expect(scannerSrc).toContain("gate.tryBegin()");
    // The camera-init effect must depend only on [isOpen, mounted] + stable callbacks, never on
    // changing props/state, or every parent re-render fires another permission prompt.
    const depLines = scannerSrc.match(/\}, \[[^\]]*\]\);/g) ?? [];
    const lifecycleDeps = depLines.filter((l) => l.includes("isOpen"));
    expect(lifecycleDeps).toHaveLength(1);
    expect(lifecycleDeps[0]).toBe(
      "}, [isOpen, mounted, attemptCamera, releaseCameraHardware, stopCamera]);",
    );
    // Denied/safely-blocked errors settle immediately; there is no automatic retry path.
    expect(scannerSrc).toContain('"NotAllowedError"');
    expect(scannerSrc).toContain('"SecurityError"');
    expect(scannerSrc).toContain('"AbortError"');
    expect(scannerSrc).not.toMatch(/setTimeout\([^,]*attemptCamera/);
    // Callbacks the lifecycle needs are read through refs, not effect deps.
    expect(scannerSrc).toContain("handleDecodedRawRef.current(decoded)");
    expect(scannerSrc).toContain("onCloseRef.current()");
  });
});

import { vi } from "vitest";

// The suite pins the legacy mainnet product default: hundreds of mode-agnostic payment, wallet
// and settings fixtures were written against mainnet rows and implicit default resolution, and
// what they prove (payment logic, limits, escrow math) is mode-independent. The flipped
// production rule - unset means testnet - is covered explicitly in network-mode.test.ts and
// settings-defaults.test.ts by stubbing the variable per test, which overrides this baseline.
if (process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE === undefined) {
  process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE = "mainnet";
}


vi.mock("next/font/google", () => ({
  Outfit: () => ({ className: "", variable: "", style: {} }),
  Quicksand: () => ({ className: "", variable: "", style: {} }),
  Plus_Jakarta_Sans: () => ({ className: "", variable: "", style: {} }),
  Instrument_Sans: () => ({ className: "", variable: "", style: {} }),
}));

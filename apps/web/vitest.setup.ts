import { vi } from "vitest";

vi.mock("next/font/google", () => ({
  Outfit: () => ({ className: "", variable: "", style: {} }),
  Plus_Jakarta_Sans: () => ({ className: "", variable: "", style: {} }),
  Instrument_Sans: () => ({ className: "", variable: "", style: {} }),
}));

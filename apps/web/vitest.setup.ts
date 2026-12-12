import { vi } from "vitest";

vi.mock("next/font/google", () => ({
  Outfit: () => ({ className: "", variable: "", style: {} }),
}));

import { afterEach, describe, expect, it } from "vitest";
import { computePortalZ, parseZIndexClass, PORTAL_Z_CAP, registerPortalZ } from "./portal-z";

const releases: Array<() => void> = [];

afterEach(() => {
  while (releases.length) releases.pop()!();
});

describe("parseZIndexClass", () => {
  it("reads plain and bracket z classes, falling back for anything else", () => {
    expect(parseZIndexClass("z-50")).toBe(50);
    expect(parseZIndexClass("z-[110]")).toBe(110);
    expect(parseZIndexClass("z-[9999]")).toBe(9999);
    expect(parseZIndexClass("z-full")).toBe(100);
    expect(parseZIndexClass(undefined)).toBe(100);
    expect(parseZIndexClass("z-[auto]", 42)).toBe(42);
  });
});

describe("computePortalZ", () => {
  it("keeps a portal's own z while nothing else is open", () => {
    expect(computePortalZ("z-[110]")).toBe(110);
    expect(computePortalZ("z-50")).toBe(50);
  });

  it("stacks a later portal above ones already open, whatever its class", () => {
    releases.push(registerPortalZ(110));
    expect(computePortalZ("z-50")).toBe(111);
    releases.push(registerPortalZ(computePortalZ("z-50")));
    expect(computePortalZ("z-[100]")).toBe(112);
  });

  it("drops back down once the top portal closes", () => {
    releases.push(registerPortalZ(110));
    const releaseTop = registerPortalZ(computePortalZ("z-50"));
    expect(computePortalZ("z-50")).toBe(112);
    releaseTop();
    expect(computePortalZ("z-50")).toBe(111);
  });

  it("never reaches the toast / call island layers", () => {
    for (let z = 8998; z <= PORTAL_Z_CAP; z++) releases.push(registerPortalZ(z));
    expect(computePortalZ("z-[110]")).toBe(PORTAL_Z_CAP);
  });
});

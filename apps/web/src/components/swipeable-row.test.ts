import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(resolve(process.cwd(), "src/components/swipeable-row.tsx"), "utf8");

describe("SwipeableRow GPU-driven drag", () => {
  it("moves the row through direct DOM refs, never per-pixel React state", () => {
    // No dragX render state: a drag must never re-render React per pixel.
    expect(src).not.toContain("setDragX");
    expect(src).not.toContain("const [dragX");
    expect(src).toContain("const [dragging, setDragging] = useState(false)");
    // The foreground and both reveal panels are mutated through refs.
    for (const ref of [
      "fgRef",
      "receivePanelRef",
      "receiveIconRef",
      "receiveLabelRef",
      "sendPanelRef",
      "sendIconRef",
      "sendLabelRef",
    ]) {
      expect(src).toContain(`${ref} = useRef`);
      expect(src).toContain(`ref={${ref}}`);
    }
    // GPU-composited transform, applied inline on the foreground element.
    expect(src).toContain("fg.style.transform = x === 0 ? \"\" : `translate3d(${x}px, 0, 0)`");
  });

  it("locks the gesture axis: horizontal captures, vertical stays native", () => {
    expect(src).toContain('axis: null as "x" | "y" | null');
    // Horizontal lock requires a clear 10px intent beating the vertical delta.
    expect(src).toContain("Math.abs(dx) >= 10 && Math.abs(dx) > Math.abs(dy) * 1.25");
    expect(src).toContain('state.axis = "x"');
    expect(src).toContain("event.currentTarget.setPointerCapture(event.pointerId)");
    // A clear vertical intent locks to "y" and abandons the row gesture entirely.
    expect(src).toContain("Math.abs(dy) >= 10 && Math.abs(dy) >= Math.abs(dx)");
    expect(src).toContain('state.axis = "y"');
    expect(src).toContain("state.active = false");
    expect(src).toContain('touchAction: enabled ? "pan-y" : undefined');
  });

  it("splits commit from cancel: up fires actions, cancel only snaps back", () => {
    // The cancel path can never fire onTap/onSend/onReceive.
    const cancelBody = src.slice(src.indexOf("const cancelGesture = ()"), src.indexOf("const cancelRef"));
    expect(cancelBody).toContain("resetGesture()");
    expect(cancelBody).toContain("resetVisuals()");
    expect(cancelBody).not.toContain("onTap");
    expect(cancelBody).not.toContain("onSend");
    expect(cancelBody).not.toContain("onReceive");
    // onPointerCancel is wired to the dedicated cancel handler, not the commit handler.
    expect(src).toContain("onPointerCancel={handlePointerCancel}");
    expect(src).toContain("onPointerUp={handlePointerUp}");
    expect(src).not.toContain("onPointerCancel={handlePointerEnd}");
    const cancelHandler = src.slice(src.indexOf("const handlePointerCancel ="), src.indexOf("<div\n      ref={rootRef}"));
    expect(cancelHandler).toContain("cancelGesture()");
    expect(cancelHandler).not.toContain("onTap");
    expect(cancelHandler).not.toContain("onSend");
    expect(cancelHandler).not.toContain("onReceive");
    // Taps require no axis lock and a sub-10px total move.
    expect(src).toContain("!state.captured && state.axis === null && Math.hypot(dx, dy) < 10");
    expect(src).toContain("x <= -TRIGGER_PX && onSend");
    expect(src).toContain("x >= TRIGGER_PX && onReceive");
    // Window-level interruptions cancel too; window pointerup commits the same way.
    expect(src).toContain('window.addEventListener("pointercancel", cancel)');
    expect(src).toContain('window.addEventListener("blur", cancel)');
    expect(src).toContain('window.addEventListener("pointerup", terminate)');
  });

  it("anchors drag at capture point and disables CSS transition synchronously for smooth iOS drags", () => {
    expect(src).toContain("anchorX: 0");
    expect(src).toContain("state.anchorX = event.clientX;");
    expect(src).toContain('fgRef.current.style.transition = "none";');
    expect(src).toContain('fgRef.current.style.willChange = "transform";');
    expect(src).toContain('rootRef.current.style.touchAction = "none";');
    expect(src).toContain("const dragDx = event.clientX - state.anchorX;");
  });
});

describe("Android touch ghost-click and smoothness guards", () => {
  it("suppresses trailing synthetic touch clicks in SwipeableRow and DrawerPortal", () => {
    expect(src).toContain("suppressClickUntilRef");
    expect(src).toContain("onClickCapture");

    const drawerShell = readFileSync(resolve(process.cwd(), "src/components/drawer-shell.tsx"), "utf8");
    expect(drawerShell).toContain("backdropPointerDownRef");
    expect(drawerShell).toContain("openedAtRef");
  });

  it("removes expensive Framer Motion layout prop from AssetDetailSheet root", () => {
    const sheet = readFileSync(resolve(process.cwd(), "src/components/asset-detail-sheet.tsx"), "utf8");
    const frameStart = sheet.indexOf("function AssetDetailSheetFrame");
    const dialogStart = sheet.indexOf('role="dialog"', frameStart);
    const motionBlock = sheet.slice(dialogStart - 60, dialogStart);
    expect(motionBlock).not.toMatch(/\blayout\b/);
  });

  it("lazy-mounts MobileMoreDrawer connected drawers and removes duplicate VaultProvider on /vaults", () => {
    const more = readFileSync(resolve(process.cwd(), "src/components/mobile-more-drawer.tsx"), "utf8");
    expect(more).toContain('renderedDrawer === "bridge"');
    expect(more).toContain('renderedDrawer === "vault"');
    expect(more).toContain("renderedScan ?");

    const vaultsPage = readFileSync(resolve(process.cwd(), "src/app/(app)/vaults/page.tsx"), "utf8");
    expect(vaultsPage).not.toContain("VaultProvider");
  });
});

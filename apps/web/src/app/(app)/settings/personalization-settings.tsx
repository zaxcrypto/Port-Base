"use client";

import { Bell, Moon, Palette } from "lucide-react";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  NOTIFICATION_POSITIONS,
  palettesForMode,
  type ColorPalette,
  type NotificationPosition,
  usePersonalization,
} from "@/lib/personalization";
import { useNetworkMode } from "@/lib/network-mode-client";
import { useMediaQuery } from "@/lib/use-media-query";
import { toast } from "@/components/dynamic-island-toast";
import { Row, RowIcon } from "./rows";

const subscribe = () => () => {};

export function PersonalizationSettings({
  section = "all",
}: {
  section?: "appearance" | "notifications" | "all";
} = {}) {
  const showAppearance = section === "all" || section === "appearance";
  const showNotifications = section === "all" || section === "notifications";
  const { setTheme, resolvedTheme } = useTheme();
  const { palette, setPalette, toastPosition, setToastPosition } = usePersonalization();
  const [networkMode] = useNetworkMode();
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);
  const isMobile = useMediaQuery("(max-width: 767px)");

  // On Mobile, show only 2 clean choices: Top and Bottom
  const availablePositions = isMobile
    ? [
        { id: "top-middle" as const, label: "Top" },
        { id: "bottom-middle" as const, label: "Bottom" },
      ]
    : NOTIFICATION_POSITIONS;

  // Normalise current position for mobile if set to a desktop variant
  const currentSelectValue = isMobile
    ? toastPosition.startsWith("top")
      ? "top-middle"
      : "bottom-middle"
    : toastPosition;

  if (!mounted) {
    return (
      <>
        {showAppearance ? (
          <>
            <Row
              icon={<RowIcon icon={Moon} />}
              label="Night Mode"
              end={<div className="h-7 w-12 rounded-full bg-input" />}
            />
            <Row
              icon={<RowIcon icon={Palette} />}
              label="Theme Colour"
              end={<div className="h-9 w-28 rounded-full bg-input/40" />}
            />
          </>
        ) : null}
        {showNotifications ? (
          <Row
            icon={<RowIcon icon={Bell} />}
            label="Notification Position"
            end={<div className="h-9 w-32 rounded-full bg-input/40" />}
          />
        ) : null}
      </>
    );
  }

  const isDark = resolvedTheme === "dark";

  return (
    <>
      {showAppearance ? (
        <>
          {/* 1. Night Mode Toggle (No explanation hint, clean) */}
          <Row
            icon={<RowIcon icon={Moon} />}
            label="Night Mode"
            end={
              <Switch
                checked={isDark}
                onCheckedChange={(checked) => setTheme(checked ? "dark" : "light")}
                aria-label="Toggle Night Mode"
              />
            }
          />

          {/* 2. Theme Colour Custom Radix Select (Clean curved border pill, modern popover) */}
          <Row
            icon={<RowIcon icon={Palette} />}
            label="Theme Colour"
            end={
              <Select
                value={palette}
                onValueChange={(val) => setPalette(val as ColorPalette)}
              >
                <SelectTrigger aria-label="Color palette" className="h-9 rounded-full px-4 border border-border/80 bg-muted/60 hover:bg-muted text-[13.5px] font-semibold shadow-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end" className="rounded-[28px] border-border bg-card p-2 min-w-[145px] shadow-[0_12px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)]">
                  {palettesForMode(networkMode).map((item) => (
                    <SelectItem
                      key={item.id}
                      value={item.id}
                      className="rounded-[20px] text-[13.5px] py-2.5 px-3.5 cursor-pointer focus:bg-muted font-medium"
                    >
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
        </>
      ) : null}

      {showNotifications ? (
        <Row
          icon={<RowIcon icon={Bell} />}
          label="Notification Position"
          end={
            <Select
              value={currentSelectValue}
              onValueChange={(val) => {
                const pos = val as NotificationPosition;
                setToastPosition(pos);
                // Trigger preview toast so user immediately feels the new position
                const optionLabel = availablePositions.find((p) => p.id === pos)?.label ?? pos;
                toast.success(`Position set to ${optionLabel}`);
              }}
            >
              <SelectTrigger aria-label="Dock position" className="h-9 rounded-full px-4 border border-border/80 bg-muted/60 hover:bg-muted text-[13.5px] font-semibold shadow-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end" className="rounded-[28px] border-border bg-card p-2 min-w-[155px] shadow-[0_12px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)]">
                {availablePositions.map((pos) => (
                  <SelectItem
                    key={pos.id}
                    value={pos.id}
                    className="rounded-[20px] text-[13.5px] py-2.5 px-3.5 cursor-pointer focus:bg-muted font-medium"
                  >
                    {pos.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      ) : null}
    </>
  );
}

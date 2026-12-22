"use client";

import { Check, ChevronRight, SlidersHorizontal, X } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { FazerOrbIcon } from "@/components/fazer-orb-icon";
import { WizardBody, WizardFooter } from "@/components/wizard-footer";
import { useCompanionSize, useFloatingCompanion, type FloatingCompanion } from "@/lib/use-floating-button";
import { cn } from "@/lib/utils";
import atlas from "../../../../../extension/public/mika.webp";

const characters = [
  { id: "orb", name: "Orb", preview: () => <FazerOrbIcon size="md" /> },
  { id: "mika", name: "Mika", preview: MikaPreview },
] as const;

function MikaPreview({ size }: { size: number }) {
  // Use the extension's first atlas cell. The orb sits at (176,348) in a 352x512 frame.
  return (
    <span aria-hidden="true" className="relative block h-32 w-[88px]" style={{ transform: `scale(${size / 100})` }}>
      <span className="absolute top-[75px] left-8 size-6 rounded-full bg-cover" style={{ backgroundImage: "url(/brand/fazer-icon-3d.svg)" }} />
      <span className="absolute inset-0" style={{ backgroundImage: `url(${atlas.src})`, backgroundSize: "200% 1800%", imageRendering: "pixelated" }} />
    </span>
  );
}

export function CompanionSettings() {
  const { companion, set } = useFloatingCompanion();
  const size = useCompanionSize();
  const [draft, edit] = useState<{ id: FloatingCompanion; size: number } | null>(null);
  if (!companion) return null;
  const close = () => edit(null);
  const current = characters.find((item) => item.id === companion);
  return (
    <>
      <button type="button" onClick={() => edit({ id: companion, size: size.value ?? 80 })}
        className="flex w-full cursor-pointer items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted/40">
        <SlidersHorizontal className="mx-1.5 size-5 text-muted-foreground" aria-hidden="true" />
        <span className="flex-1 text-[15px] font-medium">Customize</span>
        <span className="text-sm text-muted-foreground">{current?.name}</span>
        <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
      </button>
      <DrawerPortal isOpen={draft !== null} onClose={close} zIndex="z-[110]">
        {draft && (
          <motion.div role="dialog" aria-modal="true" aria-label="Customize companion"
            initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[36px] border-t border-border bg-card text-foreground shadow-2xl">
            <div className="mx-auto mt-3 h-1.5 w-12 shrink-0 rounded-full bg-muted-foreground/30" />
            <div className="relative flex h-14 shrink-0 items-center justify-center border-b border-border/40">
              <h2 className="text-[17px] font-bold tracking-tight">Customize companion</h2>
              <button type="button" aria-label="Close" onClick={close} className="absolute right-5 grid size-8 cursor-pointer place-items-center rounded-full bg-muted text-muted-foreground">
                <X className="size-4" />
              </button>
            </div>
            <WizardBody className="px-5 pt-5">
              <fieldset className="grid grid-cols-2 gap-3">
                <legend className="sr-only">Character</legend>
                {characters.map(({ id, name, preview: Preview }) => (
                  <label key={id} className={cn("relative flex cursor-pointer flex-col items-center rounded-[24px] border pb-3 text-sm font-semibold has-focus-visible:ring-2",
                    draft.id === id ? "border-foreground bg-muted/60" : "border-border hover:bg-muted/30")}>
                    <input type="radio" name="companion" className="sr-only" checked={draft.id === id}
                      onChange={() => edit({ ...draft, id })} />
                    {draft.id === id && <span className="absolute right-3 top-3 grid size-5 place-items-center rounded-full bg-foreground text-background"><Check className="size-3.5" /></span>}
                    <span className="grid h-32 place-items-center"><Preview size={draft.size} /></span>
                    {name}
                  </label>
                ))}
              </fieldset>
              {draft.id === "mika" && size.value !== null && (
                <label className="mt-5 block">
                  <span className="flex justify-between text-sm font-medium">Size <span className="tabular-nums text-muted-foreground">{draft.size}%</span></span>
                  <input type="range" aria-label="Mika size" aria-valuetext={draft.size + "%"} min={60} max={100} step={5}
                    className="h-10 w-full cursor-pointer accent-foreground" value={draft.size}
                    onChange={(event) => edit({ ...draft, size: event.currentTarget.valueAsNumber })} />
                </label>
              )}
            </WizardBody>
            <WizardFooter>
              <button type="button" className="bg-theme-btn h-12 w-full cursor-pointer rounded-full font-semibold text-white" onClick={() => {
                if (draft.id === "mika" && size.value !== null && draft.size !== size.value) size.set(draft.size);
                if (draft.id !== companion) set(draft.id);
                close();
              }}>Save</button>
            </WizardFooter>
          </motion.div>
        )}
      </DrawerPortal>
    </>
  );
}

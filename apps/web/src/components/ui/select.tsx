"use client"

import * as React from "react"
import { Check, ChevronDown, ChevronUp } from "lucide-react"
import { Select as SelectPrimitive } from "radix-ui"
import { cn } from "cn"
import { usePortalContentZ } from "@/lib/use-portal-content-z"

function Select({ ...props }: React.ComponentProps<typeof SelectPrimitive.Root>) {
  // Prevent Radix react-remove-scroll from locking body scroll and removing the page scrollbar
  React.useEffect(() => {
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "childList") {
          for (const node of m.addedNodes) {
            if (node instanceof HTMLStyleElement && node.innerHTML.includes("data-scroll-locked")) {
              node.remove();
            }
          }
        } else if (m.type === "attributes" && m.attributeName === "data-scroll-locked") {
          document.body.removeAttribute("data-scroll-locked");
        }
      }
    });

    observer.observe(document.head, { childList: true });
    observer.observe(document.body, { attributes: true, attributeFilter: ["data-scroll-locked"] });

    return () => observer.disconnect();
  }, []);

  return <SelectPrimitive.Root data-slot="select" {...props} />
}

function SelectValue({ ...props }: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />
}

/** A pill that shows the choice, with a chevron that turns while the list is open. */
function SelectTrigger({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        "inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-muted/60 border border-border/80 pr-2.5 pl-3.5 text-[14px] font-semibold fazer-num shadow-xs transition-colors outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring data-[state=open]:bg-muted [&[data-state=open]>svg]:rotate-180",
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDown className="size-3.5 text-muted-foreground transition-transform duration-200" aria-hidden="true" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

/** The open list: a rounded card under the trigger that scrolls when the choices run long. */
function SelectContent({
  className,
  children,
  position = "popper",
  align = "end",
  sideOffset = 6,
  ref,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  const portalZRef = usePortalContentZ<HTMLDivElement>();
  const setRefs = React.useCallback(
    (node: HTMLDivElement | null) => {
      portalZRef(node);
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [portalZRef, ref],
  );
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        ref={setRefs}
        data-slot="select-content"
        position={position}
        align={align}
        sideOffset={sideOffset}
        /* disableOutsideScrollPrevent avoids Radix locking the body scroll and removing the window scrollbar */
        /* In Radix SelectPrimitive.Content, disableOutsidePointerEvents/collision attributes or onEscape/interactOutside handle outside */
        className={cn(
          "relative z-50 max-h-[min(26rem,var(--radix-select-content-available-height))] min-w-36 origin-(--radix-select-content-transform-origin) overflow-hidden rounded-[28px] border border-border bg-card text-foreground shadow-[0_12px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)] select-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
          className
        )}
        {...props}
      >
        <SelectPrimitive.Viewport
          className={cn(
            "p-1.5 overflow-y-auto overscroll-contain max-h-[min(26rem,var(--radix-select-content-available-height))] thin-scrollbar",
            position === "popper" && "w-full min-w-[var(--radix-select-trigger-width)]"
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

/** One choice. `hint` sits after the label in the list only, never in the trigger. */
function SelectItem({
  className,
  children,
  hint,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item> & { hint?: string }) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex h-9 w-full cursor-pointer items-center gap-2 rounded-xl pr-9 pl-3 text-[14px] fazer-num outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-muted data-[state=checked]:font-semibold",
        className
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      {hint ? <span className="text-[12px] font-normal text-muted-foreground">{hint}</span> : null}
      <span className="absolute right-3 flex size-4 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check className="size-4 text-primary" aria-hidden="true" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  )
}

export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue }

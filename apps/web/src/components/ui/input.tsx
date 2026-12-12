import * as React from "react"
import { cn } from "cn"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-12 w-full min-w-0 rounded-2xl bg-secondary px-4 py-2 text-base shadow-[inset_0_0_0_1px_var(--input)] transition-[box-shadow,background-color] duration-200 outline-none placeholder:text-muted-foreground/70 hover:shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--input),var(--foreground)_15%)] focus-visible:shadow-[inset_0_0_0_2px_var(--ring),0_0_0_4px_color-mix(in_srgb,var(--ring)_15%,transparent)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:shadow-[inset_0_0_0_2px_var(--destructive)]",
        className
      )}
      {...props}
    />
  )
}

export { Input }

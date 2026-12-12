/** Marks a part of the scaffold that is not wired up yet. */
export function NotWired({ children }: { children: React.ReactNode }) {
  return (
    <div role="note" className="rounded-[24px] border border-dashed border-input px-5 py-4 text-sm">
      <p className="flex items-center gap-2 font-semibold">
        <span className="size-1.5 rounded-full bg-muted-foreground/70" aria-hidden="true" />
        Not wired yet
      </p>
      <p className="mt-1.5 text-pretty text-muted-foreground [&_code]:text-foreground/80">{children}</p>
    </div>
  );
}

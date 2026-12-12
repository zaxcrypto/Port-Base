/** Shown while the setup route blocks on the server: the same shell proportions as the
    wizard itself, so the handoff from sign-in never dead-freezes. */
export default function SetupLoading() {
  return (
    <main data-palette="purple" className="grid min-h-dvh p-3 max-sm:p-0 sm:p-5 lg:p-6 bg-[#e8ebf2] dark:bg-[#0c0617]">
      <div className="mx-auto grid w-full max-w-[1360px] overflow-hidden rounded-[32px] max-sm:rounded-none bg-white dark:bg-[#050308] md:grid-cols-[1.02fr_1fr] max-sm:min-h-dvh">
        <div className="h-[110px] md:h-auto bg-[#1c0f33] max-sm:shrink-0" aria-hidden="true" />
        <section className="flex flex-col items-center justify-center px-6 py-10 max-sm:justify-start max-sm:pt-10">
          <div className="w-full max-w-md space-y-6 animate-pulse">
            <div className="mx-auto h-2.5 w-40 rounded-full bg-muted/70" />
            <div className="mx-auto size-14 rounded-2xl bg-muted/70" />
            <div className="mx-auto h-5 w-48 rounded-full bg-muted/70" />
            <div className="mx-auto h-3.5 w-64 rounded-full bg-muted/50" />
            <div className="h-12 w-full rounded-full bg-muted/70" />
          </div>
        </section>
      </div>
    </main>
  );
}

import Link from "next/link";
import { Wordmark } from "@/components/wordmark";
import { LegalToc } from "@/components/legal/legal-toc";
import {
  LEGAL_DRAFT_NOTICE,
  LEGAL_LAST_UPDATED,
  LEGAL_NAV,
  LEGAL_PARTY,
  type LegalDoc,
  type LegalSection,
} from "@/content/legal/meta";

function NavLinks({ current }: { current: string }) {
  const groups = ["POLICIES", "PRIVACY & SECURITY"] as const;
  return (
    <nav aria-label="Policies" className="text-[14px]">
      {groups.map((group) => (
        <div key={group} className="first:mt-0 mt-8">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/80">{group}</p>
          <ul className="mt-3 space-y-1 border-l border-border">
            {LEGAL_NAV.filter((entry) => entry.group === group).map((entry) => {
              const active = entry.href === current;
              return (
                <li key={entry.href}>
                  <Link
                    href={entry.href}
                    aria-current={active ? "page" : undefined}
                    className={`-ml-px block border-l py-1 pl-4 transition-colors ${
                      active
                        ? "border-foreground font-medium text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {entry.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function SectionBlock({ section, index }: { section: LegalSection; index: number }) {
  const number = index + 1;
  return (
    <section id={section.id} aria-labelledby={`${section.id}-title`} className="scroll-mt-24">
      <h2 id={`${section.id}-title`} className="text-[22px] font-semibold tracking-[-0.02em]">
        {number}. {section.heading}
      </h2>
      <div className="mt-4 space-y-4 text-[15.5px] leading-[1.75] text-foreground/85">
        {section.paragraphs?.map((paragraph, i) => <p key={i}>{paragraph}</p>)}
        {section.list ? (
          <ul className="list-disc space-y-2 pl-6 marker:text-muted-foreground">
            {section.list.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        ) : null}
        {section.table ? (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[14px] leading-[1.6]">
              <thead>
                <tr>
                  {section.table.head.map((cell, i) => (
                    <th key={i} scope="col" className="border-b border-border py-2 pr-6 font-semibold text-foreground">
                      {cell}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {section.table.rows.map((row, i) => (
                  <tr key={i}>
                    {row.map((cell, j) => (
                      <td key={j} className="border-b border-border/60 py-2 pr-6 align-top">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {section.subsections?.map((sub, subIndex) => (
          <div key={sub.id} id={sub.id} className="scroll-mt-24">
            <h3 className="text-[16px] font-semibold text-foreground">
              {number}.{subIndex + 1} {sub.heading}
            </h3>
            <div className="mt-2 space-y-3">
              {sub.paragraphs?.map((paragraph, i) => <p key={i}>{paragraph}</p>)}
              {sub.list ? (
                <ul className="list-disc space-y-2 pl-6 marker:text-muted-foreground">
                  {sub.list.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * Shared editorial shell for every legal document: left policy nav, center article,
 * right sticky table of contents. Text, thin borders and spacing only - no icons,
 * badges or imagery beyond the Fazer wordmark.
 */
export function LegalLayout({ doc }: { doc: LegalDoc }) {
  const tocItems = doc.sections.map((section) => ({ id: section.id, label: section.heading }));
  return (
    <div className="min-h-full bg-background text-foreground">
      <a
        href="#legal-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:shadow-md"
      >
        Skip to content
      </a>

      {/* Header: wordmark, breadcrumb, back link. */}
      <header className="border-b border-border print:hidden">
        <div className="mx-auto flex h-16 max-w-[1200px] items-center gap-6 px-4 sm:px-6">
          <Link href="/" prefetch={false} aria-label="Fazer home" className="shrink-0">
            <Wordmark className="inline-flex" />
          </Link>
          <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-2 text-[13.5px] text-muted-foreground sm:flex">
            <Link href="/terms" prefetch={false} className="shrink-0 hover:text-foreground transition-colors">
              Policies
            </Link>
            <span aria-hidden="true">/</span>
            <span className="truncate text-foreground">{doc.title}</span>
          </nav>
          <div className="ml-auto">
            {/* /wallet is the app entry: signed-out visitors bounce to sign-in from there. */}
            <Link
              href="/wallet"
              prefetch={false}
              className="text-[13.5px] font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline transition-colors"
            >
              Back to App
            </Link>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1200px] px-4 sm:px-6">
        <div className="flex gap-12 xl:gap-16">
          {/* Left policy nav: sticky on lg+, collapsible Menu on mobile. */}
          <aside className="sticky top-16 hidden h-[calc(100dvh-4rem)] w-[220px] shrink-0 overflow-y-auto py-10 no-scrollbar lg:block print:hidden">
            <NavLinks current={`/${doc.slug}`} />
          </aside>

          <main id="legal-content" className="min-w-0 flex-1 py-10 lg:py-14">
            {/* Mobile collapsible policy menu - native details/summary, keyboard accessible. */}
            <details className="mb-10 rounded-[16px] border border-border lg:hidden print:hidden">
              <summary className="cursor-pointer select-none list-none px-5 py-3.5 text-[14px] font-medium">
                <span className="inline-flex w-full items-center justify-between">
                  Menu
                  <span aria-hidden="true" className="text-muted-foreground">+</span>
                </span>
              </summary>
              <div className="border-t fazer-hairline px-5 py-4">
                <NavLinks current={`/${doc.slug}`} />
              </div>
            </details>

            <header>
              <h1 className="text-[clamp(30px,5vw,42px)] leading-[1.1] font-semibold tracking-[-0.03em]">
                {doc.title}
              </h1>
              <p className="mt-3 text-[14px] text-muted-foreground">Last updated: {LEGAL_LAST_UPDATED}</p>
              <p className="mt-2 text-[13.5px] text-muted-foreground/80">{LEGAL_DRAFT_NOTICE}</p>
            </header>

            <div className="mt-8 border-l-2 border-border pl-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/80">Summary</p>
              <div className="mt-2 space-y-3 text-[15px] leading-[1.7] text-muted-foreground">
                {doc.summary.map((paragraph, i) => (
                  <p key={i}>{paragraph}</p>
                ))}
              </div>
            </div>

            <div className="mt-12 max-w-[72ch] space-y-12">
              {doc.sections.map((section, index) => (
                <SectionBlock key={section.id} section={section} index={index} />
              ))}
            </div>

            {/* Footer: links to the other policies + contact. */}
            <footer className="mt-16 border-t fazer-hairline pt-6 text-[13.5px] text-muted-foreground">
              <p>
                {LEGAL_NAV.filter((entry) => entry.href !== `/${doc.slug}`).map((entry, i, arr) => (
                  <span key={entry.href}>
                    <Link href={entry.href} prefetch={false} className="underline-offset-4 hover:text-foreground hover:underline transition-colors">
                      {entry.label}
                    </Link>
                    {i < arr.length - 1 ? <span aria-hidden="true"> · </span> : null}
                  </span>
                ))}
              </p>
              <p className="mt-3">
                Questions:{" "}
                <a href={`mailto:${LEGAL_PARTY.contactEmail}`} className="underline-offset-4 hover:text-foreground hover:underline transition-colors">
                  {LEGAL_PARTY.contactEmail}
                </a>
              </p>
            </footer>
          </main>

          {/* Right "On this page" TOC: sticky, xl+ only. */}
          <aside className="sticky top-16 hidden h-[calc(100dvh-4rem)] w-[200px] shrink-0 overflow-y-auto py-14 no-scrollbar xl:block print:hidden">
            <LegalToc items={tocItems} />
          </aside>
        </div>
      </div>
    </div>
  );
}

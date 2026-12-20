import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { RefundsContent, RefundsSkeleton } from "./refunds-view";

export default function RefundsPage() {
  return (
    <>
      <PageHeader title="Refunds" />
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar w-full md:max-w-lg mx-auto px-4 sm:px-6 md:px-0 pb-0 md:pb-6">
        <div className="pb-28 md:pb-0">
          <section aria-label="Refunds" className="md:surface md:rounded-[28px] md:px-6 md:pt-4 md:pb-5">
            <Suspense fallback={<RefundsSkeleton />}>
              <RefundsContent variant="page" />
            </Suspense>
          </section>
        </div>
      </div>
    </>
  );
}

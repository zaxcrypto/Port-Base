import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { RefundsContent, RefundsSkeleton } from "./refunds-view";

export default function RefundsPage() {
  return (
    <>
      <PageHeader title="Refunds" />
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <div className="pb-28 xl:pb-0">
          <section aria-label="Refunds" className="xl:surface xl:rounded-[28px] xl:px-6 xl:pt-4 xl:pb-5">
            <Suspense fallback={<RefundsSkeleton />}>
              <RefundsContent variant="page" />
            </Suspense>
          </section>
        </div>
      </div>
    </>
  );
}

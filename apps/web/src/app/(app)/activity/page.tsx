import { ActivityList } from "@/components/activity";
import { PageHeader } from "@/components/page-header";

export default function ActivityPage() {
  return (
    <>
      <PageHeader title="Activity" />
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <section aria-label="Payments" className="surface rounded-[28px] px-6 pt-4 pb-5 sm:px-7">
          <ActivityList />
        </section>
      </div>
    </>
  );
}

import { Suspense } from "react";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { isAdminUser } from "@/lib/admin";
import { mockMode } from "@/lib/mock-mode";
import { currentUser } from "@/lib/session";
import { AdminClient } from "./admin-client";

async function AdminContent() {
  // Mock mode (local dev fixtures, never production) renders the admin shell for the fixture
  // sign-in lifecycle; the fixture APIs it calls are intercepted per test, like every other route.
  if (!mockMode()) {
    const user = await currentUser();
    if (!isAdminUser(user)) {
      notFound();
    }
  }
  return <AdminClient />;
}

export default function AdminPage() {
  return (
    <>
      <PageHeader title="Admin" />

      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar w-full xl:max-w-4xl mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <div className="pb-28 xl:pb-0">
          <Suspense
            fallback={
              <div className="surface rounded-[24px] p-5 text-[14px] text-muted-foreground">
                Checking admin access...
              </div>
            }
          >
            <AdminContent />
          </Suspense>
        </div>
      </div>
    </>
  );
}

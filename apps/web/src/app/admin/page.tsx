import { Suspense } from "react";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { isAdminUser } from "@/lib/admin";
import { currentUser } from "@/lib/session";
import { AdminBridgeClient } from "./admin-bridge-client";

async function AdminContent() {
  const user = await currentUser();
  if (!isAdminUser(user)) {
    notFound();
  }
  return <AdminBridgeClient />;
}

export default function AdminPage() {
  return (
    <>
      <PageHeader title="Admin" />

      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar w-full xl:max-w-2xl mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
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

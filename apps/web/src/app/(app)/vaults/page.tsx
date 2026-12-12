import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { RouteLoadingSkeleton } from "@/components/route-loading-skeleton";
import { VaultProvider } from "@/features/vaults/vault-context";
import { VaultsView } from "@/features/vaults/vaults-view";

export default function VaultsPage() {
  return (
    <VaultProvider>
      <PageHeader title="Vaults" />
      <Suspense fallback={<RouteLoadingSkeleton route="/vaults" hideHeader />}>
        <VaultsView />
      </Suspense>
    </VaultProvider>
  );
}

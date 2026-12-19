import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { RouteSkeleton } from "@/components/route-skeleton";
import { VaultProvider } from "@/features/vaults/vault-context";
import { VaultsView } from "@/features/vaults/vaults-view";

export default function VaultsPage() {
  return (
    <VaultProvider>
      <PageHeader title="Vaults" />
      <Suspense fallback={<RouteSkeleton variant="cards" hideHeader />}>
        <VaultsView />
      </Suspense>
    </VaultProvider>
  );
}

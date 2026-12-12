import { NotificationsBell } from "@/components/notifications-bell";
import { PageHeader } from "@/components/page-header";
import { WalletShell } from "./wallet-shell";

export default function WalletPage() {
  return (
    <>
      <PageHeader title="Home" hideOnMobile rightAction={<NotificationsBell />} />

      <WalletShell />
    </>
  );
}

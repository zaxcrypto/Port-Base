import { PageHeader } from "@/components/page-header";
import { GatewayView } from "@/features/gateway/gateway-view";
import { GatewayHowItWorksTrigger } from "@/features/gateway/components/gateway-how-it-works";

export default function GatewayPage() {
  return (
    <>
      <PageHeader
        title="Circle Gateway"
        rightAction={<GatewayHowItWorksTrigger />}
      />
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <div className="pb-28 xl:pb-44">
          <GatewayView />
        </div>
      </div>
    </>
  );
}


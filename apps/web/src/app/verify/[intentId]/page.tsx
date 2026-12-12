import { VerifyIntentView } from "./verify-intent-view";

export const instant = false;

export default async function VerifyIntentPage({
  params,
}: {
  params: Promise<{ intentId: string }>;
}) {
  const { intentId } = await params;
  return <VerifyIntentView intentId={intentId} />;
}

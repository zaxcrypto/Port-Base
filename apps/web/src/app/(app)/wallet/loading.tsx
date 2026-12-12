import { RouteSkeleton } from "@/components/route-skeleton";

// Instant middle-column loading state: painted inside the persistent app shell while
// this segment streams in, so navigation transitions immediately instead of waiting
// on the server. Never a full-screen splash and never replacing either rail.
export default function Loading() {
  return <RouteSkeleton variant="cards" />;
}

import { notFound } from "next/navigation";
import { PublicProfileView } from "@/components/public-profile-view";
import { FAZER_USERNAME_REGEX, normalizeUsername } from "@/lib/username";

// Usernames resolve at request time - a blocking route, never prerendered.
export const instant = false;

/**
 * Canonical public profile route: `/@<fazer_id>`.
 * Only `@`-prefixed segments resolve here - every other unmatched top-level path is a real
 * 404, so this segment never swallows app routes or static files.
 */
export default async function HandleProfilePage({
  params,
}: {
  params: Promise<{ handle: string }>;
}) {
  const { handle } = await params;
  const decoded = decodeURIComponent(handle);
  if (!decoded.startsWith("@")) notFound();

  const username = normalizeUsername(decoded);
  if (!FAZER_USERNAME_REGEX.test(username)) notFound();

  return <PublicProfileView username={username} />;
}

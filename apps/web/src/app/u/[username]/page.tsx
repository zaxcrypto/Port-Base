import { notFound } from "next/navigation";
import { PublicProfileView } from "@/components/public-profile-view";
import { FAZER_USERNAME_REGEX, normalizeUsername } from "@/lib/username";

// Usernames resolve at request time - a blocking route, never prerendered.
export const instant = false;

/** Alias public profile route: `/u/<fazer_id>` resolves to the same profile as `/@<fazer_id>`. */
export default async function UserProfilePage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  const normalized = normalizeUsername(decodeURIComponent(username));
  if (!FAZER_USERNAME_REGEX.test(normalized)) notFound();

  return <PublicProfileView username={normalized} />;
}

/** Builds a strictly user-scoped localStorage key: `fazer:u:<userId>:<suffix>`. */
export function scopedUserKey(userId: string, suffix: string): string {
  return `fazer:u:${userId}:${suffix}`;
}

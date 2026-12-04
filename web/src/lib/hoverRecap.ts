/** A cleared recap has no timestamp; a later nonempty recap has a newer one. */
export function recapRequestComplete(updatedAt: number | null, requestedAt: number | null): boolean {
  return updatedAt !== null && (requestedAt === null || updatedAt > requestedAt);
}

/** Move one existing identity relative to another, preserving every other relative position. */
export function move_manager(
  ids: readonly string[],
  id: string,
  anchor: string,
  after: boolean,
): string[] {
  const next = ids.filter((candidate) => candidate !== id);
  next.splice(next.indexOf(anchor) + Number(after), 0, id);
  return next;
}

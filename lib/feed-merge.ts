/**
 * Appends a freshly loaded page to the clips already on screen, skipping any clip that is already there.
 *
 * Order is kept exactly: what is on screen does not move, and new clips land after it in the order the server sent
 * them. A page can legitimately repeat a clip (the like count changed between two pages, a request was retried), and a
 * repeated id would render two cards under one React key. When nothing is new the same array is returned so React
 * does not re-render.
 */
export function appendUnique<T extends { id: string }>(current: T[], incoming: T[]): T[] {
  if (incoming.length === 0) return current;
  const seen = new Set(current.map((item) => item.id));
  const fresh: T[] = [];
  for (const item of incoming) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    fresh.push(item);
  }
  return fresh.length === 0 ? current : [...current, ...fresh];
}

/** Appends only IDs the destination has not seen, preserving its values and order. */
export function appendNewById<T>(existing: T[], incoming: T[], key: (value: T) => string): T[] {
  const seen = new Set(existing.map(key));
  const additions = incoming.filter((entry) => {
    const id = key(entry);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return additions.length ? [...existing, ...additions] : existing;
}

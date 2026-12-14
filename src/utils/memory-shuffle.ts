export function pickRandomMemoryId(ids: string[], previousId: string | null = null, random = Math.random) {
  if (!ids.length) return null;
  if (ids.length === 1) return ids[0];
  const choices = previousId ? ids.filter((id) => id !== previousId) : ids;
  return choices[Math.floor(random() * choices.length)] ?? choices[0] ?? null;
}

// Exhaust the current pool before repeating. Only IDs are held during this visit.
export function pickUnseenMemoryId(ids: string[], previousId: string | null, seen: Set<string>, random = Math.random) {
  if (previousId) seen.add(previousId);
  let choices = ids.filter((id) => !seen.has(id));
  if (!choices.length) {
    seen.clear();
    choices = ids;
  }
  const next = pickRandomMemoryId(choices, previousId, random);
  if (next) seen.add(next);
  return next;
}

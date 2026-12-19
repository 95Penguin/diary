import type { JournalBackup } from '@/domain/journal';

// SQLite's BINARY collation on UTF-8 sorts by code point. JS "<" sorts by
// UTF-16 code unit instead, which can reverse pairs imported with non-BMP IDs.
function inStorageOrder(left: string, right: string) {
  for (let i = 0; i < left.length && i < right.length; i++) {
    const a = left.codePointAt(i)!;
    const b = right.codePointAt(i)!;
    if (a !== b) return a < b;
    if (a > 0xffff) i++;
  }
  return left.length < right.length;
}

export function validateEntryLinks(backup: Partial<JournalBackup>, ids?: Set<string>) {
  const links = backup.entryLinks;
  if (backup.version !== 18) {
    if (links !== undefined) throw new Error('invalid-backup');
    return;
  }
  if (!Array.isArray(links) || !links.length) throw new Error('invalid-backup');
  const entries = ids ?? new Set(backup.entries?.map(entry => entry.id));
  const seen = new Set<string>();
  for (const link of links) {
    if (!link || typeof link.leftId !== 'string' || typeof link.rightId !== 'string'
      || !entries.has(link.leftId) || !entries.has(link.rightId) || !inStorageOrder(link.leftId, link.rightId)
      || typeof link.deleted !== 'boolean' || typeof link.updatedAt !== 'string'
      || link.updatedAt.length !== 24 || !Number.isFinite(Date.parse(link.updatedAt))
      || new Date(link.updatedAt).toISOString() !== link.updatedAt) throw new Error('invalid-backup');
    const pair = JSON.stringify([link.leftId, link.rightId]);
    if (seen.has(pair)) throw new Error('invalid-backup');
    seen.add(pair);
  }
}

export function snapshotKind(name: string) {
  if (/^拾时恢复前快照-\d{8}-\d{6}-[a-z0-9]+\.zip$/.test(name)) return 'zip';
  if (/^sleep-before-correction-\d+\.json$/.test(name)) return 'sleep';
  return null;
}

// The source of an active restore may be the oldest file. Defer its cleanup.
export function expiredSnapshots<T extends { name: string; uri: string }>(
  files: T[], newestUri: string, restoringUri: string | null, limit = 3,
) {
  return files.filter((file) => snapshotKind(file.name) === 'zip' && file.uri !== newestUri)
    .sort((a, b) => b.name.localeCompare(a.name))
    .slice(Math.max(0, limit - 1))
    .filter((file) => file.uri !== restoringUri);
}

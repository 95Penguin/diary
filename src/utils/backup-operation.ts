let previousOperation: Promise<void> = Promise.resolve();

/** Keep automatic archive creation serial so two ZIP jobs cannot compete for memory. */
export async function withBackupOperation<T>(operation: () => Promise<T>): Promise<T> {
  const previous = previousOperation;
  let release = () => {};
  previousOperation = new Promise<void>((resolve) => { release = resolve; });
  await previous.catch(() => undefined);
  try { return await operation(); }
  finally { release(); }
}

// No queued timers: a late update cannot overwrite the next phase or the result.
export function backupProgress(
  report: (progress: { label: string; value: number }) => void,
  label: string, emptyLabel: string, start: number, end: number,
) {
  let last = -Infinity;
  return (completed: number, total: number) => {
    const now = Date.now();
    if (completed < total && now - last < 100) return;
    last = now;
    const fraction = total ? Math.min(1, completed / total) : 1;
    report({
      label: total ? label + ' ' + completed + '/' + total : emptyLabel,
      value: start + (end - start) * fraction,
    });
  };
}

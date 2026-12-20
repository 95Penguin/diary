import type { SQLiteDatabase } from 'expo-sqlite';

// Keep unrelated app writes out of a multi-step edit. Expo only supports
// exclusive transactions on native platforms.
export async function withWriteTransaction(
  db: SQLiteDatabase,
  task: (txn: SQLiteDatabase) => Promise<void>,
  verifyCommit?: () => Promise<boolean>,
) {
  if (typeof document !== 'undefined') {
    await db.withTransactionAsync(() => task(db));
    return;
  }
  let canVerifyCommit = false;
  try {
    await db.withExclusiveTransactionAsync(async txn => {
      await task(txn as SQLiteDatabase);
      canVerifyCommit = txn !== db;
    });
  } catch (error) {
    // Expo also closes the native writer after COMMIT. Only an independent
    // reader can confirm a completed write when that final step rejects.
    if (!canVerifyCommit || !verifyCommit || !await verifyCommit().catch(() => false)) throw error;
  }
}

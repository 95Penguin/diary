import type { SQLiteDatabase } from 'expo-sqlite';

// Keep unrelated app writes out of a multi-step edit. Expo only supports
// exclusive transactions on native platforms.
export async function withWriteTransaction(db: SQLiteDatabase, task: (txn: SQLiteDatabase) => Promise<void>) {
  if (typeof document === 'undefined') {
    await db.withExclusiveTransactionAsync(async txn => task(txn as SQLiteDatabase));
  } else {
    await db.withTransactionAsync(() => task(db));
  }
}

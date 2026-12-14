// Run with Node 24+. The test adapter only opens an in-memory SQLite database.
import { performance } from 'node:perf_hooks';
import { createTestDatabase } from '../tests/sqlite-test-adapter.mjs';
import { migrateDatabase } from '../src/database/migrate.ts';
import * as journal from '../src/database/journal-repository.ts';

const size = Number(process.argv[2] ?? 50000);
if (!Number.isInteger(size) || size < 1000 || size > 200000) throw new Error('请指定 1000 至 200000 条记录');
const db = createTestDatabase();
try {
  await migrateDatabase(db);
  await db.execAsync(`
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM seq WHERE n < ${size}),
    dates AS (SELECT n, strftime('%Y-%m-%dT%H:%M:%fZ', '2010-01-01', '+' || (n * 90) || ' minutes') AS stamp FROM seq)
    INSERT INTO entries(id, content, occurred_at, created_at, updated_at, location_name)
    SELECT 'item-' || n, '今天晚饭以后去散步，天气很好。' || CASE WHEN n % 501 = 0 THEN '海边看日落' ELSE '' END,
      stamp, stamp, stamp, CASE WHEN n % 1001 = 0 THEN '海边看日落' WHEN n % 8 = 0 THEN '公园' END
    FROM dates;
    INSERT INTO entry_images(id, entry_id, uri, created_at)
    SELECT 'img-' || id, id, 'file:///example.png', created_at FROM entries WHERE rowid % 5 = 0;
  `);
  const offset = Math.floor(size * 0.8);
  const row = await db.getFirstAsync('SELECT id, occurred_at AS occurredAt, created_at AS createdAt FROM entries ORDER BY occurred_at DESC LIMIT 1 OFFSET ?', offset - 1);
  const checkpoint = await journal.searchEntrySummaries(db, '散步', { cursor: row, limit: 1 });
  if (checkpoint.results[0]?.entry.id !== 'item-' + (size - offset)) throw new Error('分页位置不正确');
  const day = row.occurredAt.slice(0, 10);
  const month = new Date(day + 'T00:00:00');
  month.setDate(1);
  const end = new Date(month);
  end.setMonth(end.getMonth() + 1);
  console.log(size + ' 条模拟日记，SQLite 内存库，预热 2 次后取 9 次中位数');
  async function measure(name, run) {
    const times = [];
    for (let i = 0; i < 11; i++) {
      const start = performance.now();
      const result = await run();
      const elapsed = performance.now() - start;
      if (!(Array.isArray(result) ? result.length : result.entries?.length ?? result.results?.length ?? Object.keys(result).length)) throw new Error(name);
      if (i >= 2) times.push(elapsed);
    }
    console.log(name, times.sort((a, b) => a - b)[4].toFixed(3), 'ms');
  }
  await measure('时间轴首屏', () => journal.listEntryPage(db));
  await measure('时间轴深翻页', () => journal.listEntryPage(db, { cursor: row }));
  await measure('月份索引', () => journal.listEntryMonthIndex(db));
  await measure('日历月计数', () => journal.listCalendarMonthCounts(db, month.toISOString(), end.toISOString()));
  await measure('日历当天', () => journal.listEntriesForDate(db, day, 'card'));
  await measure('日期筛选', () => journal.searchEntrySummaries(db, '', { filters: { time: 'range:' + day + ':' + day } }));
  await measure('长词搜索', () => journal.searchEntrySummaries(db, '海边看日落'));
  await measure('常用短词', () => journal.searchEntrySummaries(db, '散步'));
  await measure('短词深翻页', () => journal.searchEntrySummaries(db, '散步',
    { cursor: row }));
} finally {
  db.close();
}

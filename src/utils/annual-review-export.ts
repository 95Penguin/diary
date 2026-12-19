import { formatAnnualReview } from './annual-review';
import { shareReadableExport } from './readable-export';

export async function shareAnnualReview(...args: Parameters<typeof formatAnnualReview>) {
  const markdown = formatAnnualReview(...args);
  const year = new Date(args[0].range.start).getFullYear();
  await shareReadableExport(markdown, `拾时年度回顾-${year}.md`, 'text/markdown');
}

import { useEffect, useMemo, useState } from 'react';
import { useSQLiteContext } from 'expo-sqlite';

import { listEntryFilterOptions, type EntryFilterOptions } from '@/database/journal-repository';

function firstMatches(items: string[], input: string, excluded: string[] = []) {
  const needle = input.trim().toLocaleLowerCase();
  const matches: string[] = [];
  for (const item of items) {
    if (excluded.includes(item) || (needle && !item.toLocaleLowerCase().includes(needle))) continue;
    matches.push(item);
    if (matches.length === 4) break;
  }
  return matches;
}

export function useComposeSuggestions(panel: string | null, location: string, tag: string, tags: string[]) {
  const db = useSQLiteContext();
  const [options, setOptions] = useState<EntryFilterOptions | null>(null);
  const needed = panel === 'location' || panel === 'tags';
  useEffect(() => {
    if (!needed || options) return;
    let active = true;
    void listEntryFilterOptions(db).then((items) => {
      if (active) setOptions(items);
    }).catch(() => { /* Keep manual input available and retry on the next open. */ });
    return () => { active = false; };
  }, [db, needed, options]);

  const locations = useMemo(() => panel === 'location' && options
    ? firstMatches(options.locations, location) : [], [location, options, panel]);
  const suggestedTags = useMemo(() => panel === 'tags' && options && tags.length < 5
    ? firstMatches(options.tags, tag, tags) : [], [options, panel, tag, tags]);
  return { locations, suggestedTags };
}

import { useRef, useState } from 'react';

// A progress message may disappear before the picker finishes copying thumbnails.
export function useMediaTask() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  async function run(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try { await task(); }
    finally { running.current = false; setBusy(false); }
  }
  return { busy, run, running };
}

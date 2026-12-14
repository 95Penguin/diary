export function createId() { return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`; }

export function parseJsonArray<T>(value: string): T[] {
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed as T[] : []; }
  catch { return []; }
}

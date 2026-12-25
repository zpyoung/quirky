import { relativePathInsideRoot } from '../../../../shared/cross-platform-path'
import { resolveRealPathSync } from '../../../../shared/real-path-sync'

const KEPT_MS = 60 * 60 * 1000
const MAX_FILES = 200
// Why: saves closer than this share a span, which keeps the record bounded while someone types.
const SAME_SPAN_MS = 1000

/** The first and last of saves that followed each other closely. */
type SaveSpan = { first: number; last: number }

/** Path → save spans, least recently saved first. */
const saves = new Map<string, SaveSpan[]>()

export function recordEditorSave(filePath: string): void {
  const now = Date.now()
  const spans = (saves.get(filePath) ?? []).filter(({ last }) => now - last <= KEPT_MS)
  const latest = spans.at(-1)
  if (latest && now >= latest.first && now - latest.last < SAME_SPAN_MS) {
    latest.last = Math.max(latest.last, now)
  } else {
    spans.push({ first: now, last: now })
  }
  saves.delete(filePath)
  saves.set(filePath, spans)
  for (const oldest of saves.keys()) {
    if (saves.size <= MAX_FILES) {
      break
    }
    saves.delete(oldest)
  }
}

/** Whether the record still holds every save made since `from`. */
export function editorSavesKnownSince(from: number): boolean {
  return Date.now() - from <= KEPT_MS && saves.size < MAX_FILES
}

/** Files under `root` saved from a Quirky editor between `from` and `to`, named from `root`. */
export function editorSavesUnder(root: string, from: number, to: number): { name: string }[] {
  const realRoot = resolveRealPathSync(root) ?? root
  const earliest = Math.max(from, Date.now() - KEPT_MS)
  const names = new Set<string>()
  for (const [filePath, spans] of saves) {
    if (!spans.some(({ first, last }) => last >= earliest && first <= to)) {
      continue
    }
    const name = relativePathInsideRoot(realRoot, resolveRealPathSync(filePath) ?? filePath)
    if (name) {
      names.add(name)
    }
  }
  return [...names].map((name) => ({ name }))
}

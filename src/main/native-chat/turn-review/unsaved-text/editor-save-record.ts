import { relativePathInsideRoot } from '../../../../shared/cross-platform-path'
import { resolveRealPathSync } from '../../../../shared/real-path-sync'

const KEPT_MS = 60 * 60 * 1000
const MAX_FILES = 200
// Why: autosave writes every second while someone types.
const SAME_SAVE_MS = 1000

/** Path → save times, least recently saved first. */
const saves = new Map<string, number[]>()

export function recordEditorSave(filePath: string): void {
  const now = Date.now()
  const times = (saves.get(filePath) ?? []).filter((at) => now - at <= KEPT_MS)
  if (times.length === 0 || now - (times.at(-1) ?? 0) >= SAME_SAVE_MS) {
    times.push(now)
  }
  saves.delete(filePath)
  saves.set(filePath, times)
  for (const oldest of saves.keys()) {
    if (saves.size <= MAX_FILES) {
      break
    }
    saves.delete(oldest)
  }
}

/** Files under `root` saved from a Quirky editor between `from` and `to`, named from `root`. */
export function editorSavesUnder(root: string, from: number, to: number): { name: string }[] {
  const realRoot = resolveRealPathSync(root) ?? root
  const earliest = Math.max(from, Date.now() - KEPT_MS)
  const names = new Set<string>()
  for (const [filePath, times] of saves) {
    if (!times.some((at) => at >= earliest && at <= to)) {
      continue
    }
    const name = relativePathInsideRoot(realRoot, resolveRealPathSync(filePath) ?? filePath)
    if (name) {
      names.add(name)
    }
  }
  return [...names].map((name) => ({ name }))
}

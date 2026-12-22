function removeLocalAgentContextEntries<T>(
  entries: Record<string, T>,
  contextKeys: ReadonlySet<string>
): Record<string, T> {
  let filtered = entries
  for (const contextKey of contextKeys) {
    if (!(contextKey in filtered)) {
      continue
    }
    if (filtered === entries) {
      filtered = { ...entries }
    }
    delete filtered[contextKey]
  }
  return filtered
}

export function removeLocalAgentContextEntry<T>(entries: Record<string, T>, contextKey: string) {
  return removeLocalAgentContextEntries(entries, new Set([contextKey]))
}

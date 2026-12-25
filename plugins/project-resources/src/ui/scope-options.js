/** Two projects can share a name, so a repeated name also shows its group, kind or key. */
export function scopeOptions(projects, t) {
  const count = (texts) => {
    const counts = new Map()
    for (const text of texts) {
      counts.set(text, (counts.get(text) ?? 0) + 1)
    }
    return counts
  }
  const names = count(projects.map(({ label }) => label))
  const detailed = projects.map(({ label, group, kind }) =>
    names.get(label) > 1 ? `${label} · ${group ?? t(kind)}` : label
  )
  const repeats = count(detailed)
  return projects.map(({ key }, index) => ({
    key,
    text:
      repeats.get(detailed[index]) > 1 ? `${detailed[index]} · ${key.slice(-6)}` : detailed[index]
  }))
}

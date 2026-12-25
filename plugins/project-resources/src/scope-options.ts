import type { ApprovedProject } from './approved-projects'

/** Two projects can share a name, so a repeated name also shows its group, kind or key. */
export function scopeOptions(
  projects: Pick<ApprovedProject, 'key' | 'label' | 'group' | 'kind'>[],
  t: (kind: ApprovedProject['kind']) => string
): { key: string; text: string }[] {
  const count = (texts: string[]) => {
    const counts = new Map<string, number>()
    for (const text of texts) {
      counts.set(text, (counts.get(text) ?? 0) + 1)
    }
    return counts
  }
  const names = count(projects.map(({ label }) => label))
  const detailed = projects.map(({ label, group, kind }) =>
    (names.get(label) ?? 0) > 1 ? `${label} · ${group ?? t(kind)}` : label
  )
  const repeats = count(detailed)
  return projects.map(({ key }, index) => ({
    key,
    text:
      (repeats.get(detailed[index] ?? '') ?? 0) > 1
        ? `${detailed[index]} · ${key.slice(-6)}`
        : detailed[index]
  }))
}

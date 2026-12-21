export function run(values: string[]): string[] {
  const families = new Set<string>()
  for (const value of values) {
    const family = value.trim()
    if (family.length > 0 && !family.startsWith('.')) {
      families.add(family)
    }
  }
  return [...families].sort((a, b) => a.localeCompare(b))
}

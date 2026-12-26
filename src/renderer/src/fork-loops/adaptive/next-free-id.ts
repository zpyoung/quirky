/** The first `prefix-n` that isn't taken yet, which it then is. */
export function nextFreeId(prefix: string, taken: Set<string>): string {
  let index = 1
  while (taken.has(`${prefix}-${index}`)) {
    index += 1
  }
  const id = `${prefix}-${index}`
  taken.add(id)
  return id
}

export const SOURCE_TREES = ['src/renderer/src', 'src/shared', 'src/main']
export const GLOB_MAGIC = /[?*[{]|[+!@]\(/u
const UNSAFE_PATH_CHARACTERS = /[:\\\p{Cc}]/u

export function checkLocalPath(path: string): void {
  if (path.startsWith('//') || UNSAFE_PATH_CHARACTERS.test(path)) {
    throw new Error('Local module paths must refer to a native local folder.')
  }
}

export function inside(id: string, directory: string): boolean {
  return id === directory || id.startsWith(`${directory}/`)
}

export function safeSegment(segment: string): boolean {
  const lower = segment.toLowerCase()
  return (
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    lower !== '.git' &&
    lower !== 'node_modules' &&
    !UNSAFE_PATH_CHARACTERS.test(segment)
  )
}

export function globRoots(value: string): string[] {
  const parts = value.split('/')
  const prefix = parts
    .slice(
      0,
      parts.findIndex((part) => GLOB_MAGIC.test(part))
    )
    .join('/')
  return SOURCE_TREES.flatMap((tree) => {
    if (inside(prefix, tree)) {
      return [prefix]
    }
    return prefix === '' || inside(tree, prefix) ? [tree] : []
  })
}

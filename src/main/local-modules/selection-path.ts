import { UNSAFE_LOCAL_PATH_CHARACTERS } from '../../shared/local-modules/source-root'

export const SOURCE_TREES = [
  'src/renderer/src',
  'src/shared',
  'src/main',
  'src/preload',
  'src/cli',
  'mobile/app',
  'mobile/src',
  'mobile/modules',
  'native'
]
export const SOURCE_FILES = ['package.json', 'pnpm-lock.yaml']
const GENERATED_OUTPUT = /^(?:dist|out|build|target|Pods|DerivedData|coverage|\.build|\.gradle)$/u
const SECRET_SEGMENT = /^\.env|\.(?:pem|key)$/iu
export const GLOB_MAGIC = /[?*[{]|[+!@]\(/u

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
    !SECRET_SEGMENT.test(segment) &&
    !UNSAFE_LOCAL_PATH_CHARACTERS.test(segment)
  )
}

/** Whether a path is a selectable first-party source file or tree, ignoring what exists on disk. */
export function inSourceScope(id: string): boolean {
  return SOURCE_FILES.includes(id) || SOURCE_TREES.some((tree) => inside(id, tree))
}

/** Build output inside the host trees, which is never first-party source. */
export function generatedOutput(id: string): boolean {
  return (
    (inside(id, 'mobile') || inside(id, 'native')) &&
    id.split('/').some((segment) => GENERATED_OUTPUT.test(segment))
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

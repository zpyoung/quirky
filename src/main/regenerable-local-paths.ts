// Dependency, build and cache output that a fresh checkout regenerates.
const REGENERABLE_DIRECTORY_NAMES: ReadonlySet<string> = new Set([
  'node_modules',
  'bower_components',
  '.pnpm-store',
  '.yarn',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.angular',
  '.expo',
  '.output',
  '.vite',
  '.turbo',
  '.parcel-cache',
  '.cache',
  'target',
  '.gradle',
  '.dart_tool',
  'Pods',
  'vendor',
  '_build',
  '.terraform',
  'DerivedData',
  '.build',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  'coverage',
  '.nyc_output'
])
const HUSKY_GENERATED_FILE_NAMES: ReadonlySet<string> = new Set([
  '.gitignore',
  'h',
  'husky.sh',
  'applypatch-msg',
  'commit-msg',
  'post-applypatch',
  'post-checkout',
  'post-commit',
  'post-merge',
  'post-rewrite',
  'pre-applypatch',
  'pre-auto-gc',
  'pre-commit',
  'pre-merge-commit',
  'pre-push',
  'pre-rebase',
  'prepare-commit-msg'
])
const DISPOSABLE_FILE_NAMES: ReadonlySet<string> = new Set(['.DS_Store', '.eslintcache'])
const DISPOSABLE_FILE_SUFFIXES = ['.pyc', '.pyo', '.tsbuildinfo', '.log']

export function isRegenerablePath(relativePath: string): boolean {
  if (relativePath.startsWith('.husky/_/')) {
    return HUSKY_GENERATED_FILE_NAMES.has(relativePath.slice('.husky/_/'.length))
  }
  const isDirectory = relativePath.endsWith('/')
  const segments = relativePath.split('/').filter((segment) => segment.length > 0)
  const name = segments.pop() ?? ''
  return (
    segments.some((segment) => REGENERABLE_DIRECTORY_NAMES.has(segment)) ||
    isRegenerableEntry(name, isDirectory)
  )
}

export function isRegenerableEntry(name: string, isDirectory: boolean): boolean {
  return isDirectory ? REGENERABLE_DIRECTORY_NAMES.has(name) : isDisposableFileName(name)
}

function isDisposableFileName(name: string): boolean {
  return (
    DISPOSABLE_FILE_NAMES.has(name) ||
    DISPOSABLE_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix))
  )
}

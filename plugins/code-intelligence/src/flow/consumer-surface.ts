/** The folders Quirky keeps each of its processes in. The first match wins. */
const SURFACES: readonly (readonly [RegExp, string])[] = [
  [/(^|\/)mobile\//, 'mobile'],
  [/(^|\/)preload\//, 'preload'],
  [/(^|\/)renderer\//, 'desktop-renderer'],
  [/(^|\/)cli\//, 'cli'],
  [/(^|\/)main\/runtime\//, 'runtime'],
  [/(^|\/)main\//, 'desktop-main'],
  [/(^|\/)(?:shared|packages)\//, 'shared']
]

/** Where the code of a file runs, as far as its folder tells. */
export function surfaceOf(path: string, plugin: string | null): string {
  return plugin === null
    ? (SURFACES.find(([pattern]) => pattern.test(path))?.[1] ?? 'other')
    : `plugin:${plugin}`
}

export function isTestPath(path: string): boolean {
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path) ||
    /(^|\/)(?:tests?|__tests__|__mocks__|fixtures|__fixtures__)\//.test(path)
  )
}

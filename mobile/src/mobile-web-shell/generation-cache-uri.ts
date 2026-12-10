/**
 * One spelling of the cache's path arithmetic.
 *
 * Its own module, and deliberately importing nothing: `generation-store-file-system.ts` owns the
 * same uri dialect but loads `expo-file-system` for the adapter, and the store's whole testability
 * rests on never importing that. A value taken from there would pull the native module into every
 * module that addresses the cache.
 */
export function joinUri(...segments: readonly string[]): string {
  return segments.map((segment) => segment.replace(/\/+$/, '')).join('/')
}

const FILE_URI_PREFIX = 'file://'

/**
 * The `file://` uri the store works in, as the absolute path the native shell view requires.
 *
 * The two sides speak different dialects of the same location: `expo-file-system` hands out uris,
 * and both native loaders refuse anything that does not start with `/`. Percent-decoded because a
 * uri escapes what a path spells literally, and left alone when it is already a path so a caller
 * cannot double-decode one.
 */
export function generationDirectoryPath(uri: string): string {
  if (!uri.startsWith(FILE_URI_PREFIX)) {
    return uri
  }
  return decodeURIComponent(uri.slice(FILE_URI_PREFIX.length))
}

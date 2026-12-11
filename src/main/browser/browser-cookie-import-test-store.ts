import type { CookieImportWriter } from './browser-cookie-import-clear'

export function directCookieImportTestWrites<T>(
  this: CookieImportWriter,
  run: (writes: CookieImportWriter) => Promise<T>
): Promise<T> {
  return run(this)
}

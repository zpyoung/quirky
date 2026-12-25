// How much of a workspace the plugin is asked to index for a question. A workspace that doesn't fit is
// asked for by folder, which the plugin's own limits tell its users to do.

import { dirname } from 'node:path/posix'

/** Folders deep, from the largest part to try. Each miss costs the time to index what didn't fit. */
const DEPTHS = [2, 3]
const WHOLE = ''

export class IndexScope {
  private readonly tooLarge = new Set<string>()

  /** The largest part around `path` that isn't known to be too large: `''` for all, null for none. */
  around(path: string | null): string | null {
    const folders = path === null || dirname(path) === '.' ? [] : dirname(path).split('/')
    const parts = [...DEPTHS, folders.length].map((depth) => folders.slice(0, depth).join('/'))
    return [WHOLE, ...parts].find((part) => !this.tooLarge.has(part)) ?? null
  }

  doesNotFit(part: string): void {
    this.tooLarge.add(part)
  }
}

export const isInPart = (path: string, part: string): boolean =>
  part === WHOLE || path.startsWith(`${part}/`)

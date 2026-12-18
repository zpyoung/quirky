import { createHash } from 'node:crypto'
import type { LocalCliBuildOverlay } from '../../shared/local-modules/cli-build'

/** Stable across overlay order; changes with any overlay digest or the installed version. */
export function computeLocalCliBuildId(
  overlays: readonly LocalCliBuildOverlay[],
  installedVersion: string
): string {
  const ordered = overlays
    .map(({ id, digest }) => [id, digest])
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return createHash('sha256')
    .update(JSON.stringify([installedVersion, ordered]))
    .digest('hex')
}

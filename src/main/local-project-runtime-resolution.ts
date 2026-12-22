import type { Store } from './persistence'
import type { GlobalSettings } from '../shared/global-settings-types'
import type { LocalPtyShellOptions } from '../shared/agent-launch-runtime'

/**
 * The slice of the store runtime resolution actually reads. Structural rather
 * than the full `Store` so narrowed stores -- the Quirky runtime's `RuntimeStore`,
 * worktree root preparation -- resolve the same runtime the create path does
 * instead of silently falling back to host placement.
 *
 * Members stay optional because those stores declare them optional; the
 * `typeof` guards below are what actually decide whether resolution can run.
 */
export type ProjectRuntimeResolutionStore = {
  getProjects?: Store['getProjects']
  getRepo?: Store['getRepo']
  getSettings?: () => Partial<{}>
}

type LocalPtySettings = Partial<Pick<GlobalSettings, 'terminalDefaultShell'>>

/** A local PTY's shell: the requested one, else the configured default. */
export function resolveLocalPtyOptions(
  settings: LocalPtySettings | undefined,
  requestedShellOverride: string | undefined
): LocalPtyShellOptions {
  return {
    shellOverride: requestedShellOverride ?? (settings?.terminalDefaultShell || undefined)
  }
}

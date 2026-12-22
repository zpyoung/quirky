import type { Repo } from './repo-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ParsedExecutionHost
} from './execution-host'

/** SSH relays and Quirky servers put plain `quirky` on PATH; the Linux `quirky-ide` rename is for local desktops and WSL. */
export function launchHostIsRemote(hostKind: ParsedExecutionHost['kind']): boolean {
  return hostKind !== 'local'
}

export function repoIsRemote(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'> & { path?: string | null }
): boolean {
  const hostKind = parseExecutionHostId(getRepoExecutionHostId(repo))?.kind ?? 'local'
  return launchHostIsRemote(hostKind)
}

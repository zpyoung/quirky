import { TerminalSessionOwnerUnverifiedError } from '../../../daemon/daemon-errors'
import type { IPtyProvider, PtyProcessInfo } from '../../../providers/pty-provider-contract'

export type OwnerQualifiedListing = {
  processes: PtyProcessInfo[]
  ambiguousIds: ReadonlySet<string>
}

/**
 * Read-only view listing that survives a session id reported by several daemons without owner
 * proof. Exact owner rows come back unchanged; each ambiguous id comes back as an id-only row so
 * the view neither loses it (false exit proof) nor shows one candidate's workspace as its owner.
 * Rethrows when the provider cannot attribute its rows or the inventory itself is unverified.
 */
export async function listProcessesWithAmbiguousOwners(
  provider: Pick<IPtyProvider, 'listProcesses'>
): Promise<OwnerQualifiedListing> {
  try {
    return { processes: await provider.listProcesses(), ambiguousIds: new Set() }
  } catch (error) {
    if (!(error instanceof TerminalSessionOwnerUnverifiedError)) {
      throw error
    }
    const candidatesById = new Map<string, PtyProcessInfo[]>()
    for (const candidate of await provider.listProcesses({ includeUnrouted: true })) {
      if (candidate.inventorySourceId === undefined) {
        throw error
      }
      candidatesById.set(candidate.id, [...(candidatesById.get(candidate.id) ?? []), candidate])
    }
    const processes: PtyProcessInfo[] = []
    const ambiguousIds = new Set<string>()
    for (const [id, candidates] of candidatesById) {
      const owner = candidates.find((candidate) => candidate.routed === true)
      if (!owner) {
        processes.push({ id, cwd: '', title: '' })
        ambiguousIds.add(id)
        continue
      }
      const row: PtyProcessInfo = { ...owner }
      delete row.inventorySourceId
      delete row.routed
      processes.push(row)
    }
    return { processes, ambiguousIds }
  }
}

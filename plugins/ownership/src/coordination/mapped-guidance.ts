import { createHash } from 'node:crypto'
import {
  lookupOwnership,
  type OwnershipAnswer,
  type OwnershipChange,
  type OwnershipMap,
  type OwnershipMechanism
} from '@quirky/plugin-sdk/ownership'
import type { Guidance } from '../store/ownership-records'

export function digestOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** Leaves out file digests, so reviewing an entry again without changing its rules expires nothing. */
export function guidanceOf(mechanism: OwnershipMechanism): Guidance {
  const { id, domain, revision, behavior, authority, constraints, reviewRule, exceptions } =
    mechanism
  const modules = authority.modules.map(({ path, declares }) => [path, declares])
  return {
    mechanism: id,
    digest: digestOf([
      id,
      domain,
      revision,
      behavior,
      modules,
      authority.provider,
      constraints,
      reviewRule,
      exceptions
    ])
  }
}

/** The SDK lookup over evidence this host read at one baseline. */
export function lookupAt(
  map: OwnershipMap,
  baseline: string,
  evidence: Record<string, string | null>,
  changes: OwnershipChange[]
): Extract<OwnershipAnswer, { status: 'answered' }> {
  const manifest = digestOf([baseline])
  const input = { kind: 'folder-manifest' as const, manifest }
  const { project, member } = map.scope
  const answer = lookupOwnership(
    { version: 1, project, member, input, changes },
    {
      map,
      grant: { id: 'plugin', revision: baseline, project, members: [member] },
      snapshot: { input, files: evidence }
    }
  )
  if (answer.status !== 'answered') {
    throw new Error(answer.status === 'unavailable' ? answer.reason : 'scope_denied')
  }
  return answer
}

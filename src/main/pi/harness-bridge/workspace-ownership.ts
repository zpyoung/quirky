// What the workspace's own ownership map says about files that change. Nothing else counts as an
// owner: no name is guessed from history or folders.

import { createHash } from 'node:crypto'
import { lookupOwnership, ownershipEvidencePaths } from '../../../packages/plugin-sdk/ownership'
import type { ImpactOwners } from '../../../shared/harness-bridge/change-impact-contract'
import {
  ownershipBaseInput,
  usableOwnershipMap
} from '../../fork-heimdall-objective/ownership-base'
import { DEFAULT_OWNERSHIP_MAP_PATH } from '../../fork-heimdall-objective/ownership-review-mode'
import { readContainedSource, sourceDirectoryCheck } from '../../plugins/contained-source-file'

const MECHANISMS = 8
const RULE_LENGTH = 300

export async function ownersOf(
  root: string,
  paths: readonly string[],
  signal: AbortSignal
): Promise<ImpactOwners> {
  const inside = sourceDirectoryCheck(root)
  const file = await readContainedSource(root, DEFAULT_OWNERSHIP_MAP_PATH, inside, signal)
  if (file.kind !== 'file') {
    return { status: file.kind === 'absent' ? 'none' : 'unreadable' }
  }
  try {
    const files: Record<string, string | null> = {}
    const base = {
      mapPath: DEFAULT_OWNERSHIP_MAP_PATH,
      map: JSON.parse(file.bytes.toString('utf8')),
      commit: null,
      files
    }
    // Checked before a file it names is read: only a usable map is sure to stay in the workspace.
    const map = usableOwnershipMap(base)
    if (!map) {
      return { status: 'unreadable' }
    }
    for (const path of ownershipEvidencePaths(map)) {
      const read = await readContainedSource(root, path, inside, signal)
      files[path] =
        read.kind === 'file' ? createHash('sha256').update(read.bytes).digest('hex') : null
    }
    const { project, member } = map.scope
    const input = ownershipBaseInput(base)
    const change = { id: 'change', behavior: null, contracts: [], newMechanism: null }
    const answer = lookupOwnership(
      { version: 1, project, member, input, changes: [{ ...change, paths: [...paths] }] },
      {
        map,
        // The chat's agent can already read every file this reports on.
        grant: { id: 'chat-workspace', revision: String(map.revision), project, members: [member] },
        snapshot: { input, files }
      }
    )
    if (answer.status !== 'answered') {
      return { status: 'unreadable' }
    }
    const mechanisms = answer.mechanisms.slice(0, MECHANISMS).map((mechanism) => ({
      id: mechanism.id,
      domain: mechanism.domain,
      rule: mechanism.reviewRule.text.slice(0, RULE_LENGTH),
      stale: mechanism.freshness.state === 'stale'
    }))
    return mechanisms.length > 0 ? { status: 'known', mechanisms } : { status: 'none' }
  } catch {
    signal.throwIfAborted()
    return { status: 'unreadable' }
  }
}

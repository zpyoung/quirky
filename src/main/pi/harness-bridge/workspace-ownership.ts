// What the workspace's own ownership map says about files that change. Nothing else counts as an
// owner: no name is guessed from history or folders.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lookupOwnership, ownershipEvidencePaths } from '../../../packages/plugin-sdk/ownership'
import type { ImpactOwners } from '../../../shared/harness-bridge/change-impact-contract'
import { readContainedSource, sourceDirectoryCheck } from '../../plugins/contained-source-file'

const MAP_PATH = 'config/ownership-map.json'
const MECHANISMS = 8
const RULE_LENGTH = 300

const mapScope = z.object({
  revision: z.number(),
  scope: z.object({
    project: z.string(),
    member: z.object({ key: z.string(), host: z.string() })
  })
})

export async function ownersOf(
  root: string,
  paths: readonly string[],
  signal: AbortSignal
): Promise<ImpactOwners> {
  const inside = sourceDirectoryCheck(root)
  const file = await readContainedSource(root, MAP_PATH, inside, signal)
  if (file.kind !== 'file') {
    return { status: file.kind === 'absent' ? 'none' : 'unreadable' }
  }
  try {
    const map = JSON.parse(file.bytes.toString('utf8'))
    const { scope, revision } = mapScope.parse(map)
    const files: Record<string, string | null> = {}
    for (const path of ownershipEvidencePaths(map)) {
      const read = await readContainedSource(root, path, inside, signal)
      files[path] =
        read.kind === 'file' ? createHash('sha256').update(read.bytes).digest('hex') : null
    }
    const { project, member } = scope
    const manifest = createHash('sha256').update(JSON.stringify(files)).digest('hex')
    const input = { kind: 'folder-manifest' as const, manifest }
    const change = { id: 'change', behavior: null, contracts: [], newMechanism: null }
    const answer = lookupOwnership(
      { version: 1, project, member, input, changes: [{ ...change, paths: [...paths] }] },
      {
        map,
        // The chat's agent can already read every file this reports on.
        grant: { id: 'chat-workspace', revision: String(revision), project, members: [member] },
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

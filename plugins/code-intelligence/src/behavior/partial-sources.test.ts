import { expect, it } from 'vitest'
import { answered, comparedCommits, expectCitations } from '../fixtures/compared-sources'
import { GOLDEN_EDITS } from '../fixtures/golden-edits'
import { indexedWorkspace } from '../fixtures/indexed-workspace'
import type { BehaviorResult } from './behavior-contract'

const LEFT_OUT = 'src/left-out.ts'

function ids({ changes }: BehaviorResult) {
  return changes.map(({ id }) => id)
}

/** A folder has no commits, so its baseline is an index of the earlier texts as buffers. */
async function comparedFolder(before: Record<string, string>, after: Record<string, string>) {
  const files = { ...after, [LEFT_OUT]: 'export const kept = 1' }
  const { host, refresh, call } = indexedWorkspace(files, undefined, { kind: 'folder' })
  const earlier = await refresh({
    overlays: Object.entries(before).map(([relativePath, content]) => ({
      relativePath,
      version: 'turn-1',
      content
    }))
  })
  host.state.omitted.add(LEFT_OUT)
  const later = await refresh()
  const answer = await call('compare_behavior', {
    before: { generationId: earlier },
    after: { generationId: later }
  })
  const { value } = answered.parse(answer)
  expect([value.before?.id, value.after?.id]).toEqual([earlier, later])
  return value
}

it.each(Object.entries(GOLDEN_EDITS))(
  'reads %s in a partial folder as it does between two commits',
  async (_name, { before, after, kinds }) => {
    const { result } = await comparedCommits(before, after)
    expect(result.changes.slice(0, Math.max(kinds.length, 1)).map(({ kind }) => kind)).toEqual(
      kinds
    )

    const folder = await comparedFolder(before, after)
    expect(ids(folder)).toEqual(ids(result))
    expectCitations({ before, after }, folder.changes)
    expect(folder).toMatchObject({ status: 'partial', equivalence: 'not_established' })
    expect(folder.gaps).toEqual([
      { side: 'after', reason: 'index_incomplete', count: 1, detail: 'unreadable: 1' },
      { side: 'after', reason: 'file_not_captured', path: LEFT_OUT }
    ])
  }
)

it.each(Object.entries(GOLDEN_EDITS))(
  'keeps what the index says of %s when the baseline commit is gone, and quotes no other one',
  async (_name, { before, after }) => {
    const { workspace, compare, result } = await comparedCommits(before, after)
    workspace.host.state.base = null
    const later = await compare()
    expect(ids(later)).toEqual(ids(result))
    expect(later.before).toEqual(result.before)
    const cited = later.changes.flatMap((change) => change.before?.citations ?? [])
    expect(later.gaps).toEqual(
      [...new Set(cited.map(({ path }) => path))].map((path) => ({
        side: 'before',
        reason: 'source_unavailable',
        path,
        detail: 'base_unavailable'
      }))
    )
    expect(cited.filter(({ quote }) => quote !== undefined)).toEqual([])
  }
)

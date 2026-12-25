import { z } from 'zod'
import { UNDO_OBJECTIVE, type VerdictCase } from './approved-undo-turn'
import { BASE_COMMIT } from './compared-sources'
import { mappedWorkspace, row, says } from './mapped-workspace'
import type { SourceHostOptions } from './source-host'
import { UNDO_WORKSPACE } from './undo-turn-workspace'

const proof = z.looseObject({
  findingId: z.string().nullable(),
  verified: z.boolean(),
  contradicted: z.string().nullable(),
  coverage: z.string().nullable(),
  why: z.array(z.string()),
  evidenceId: z.string().nullable()
})
export const gapsAnswer = z.looseObject({
  status: z.literal('ok'),
  verification: z.looseObject({ state: z.string(), hasResults: z.boolean().nullable() }),
  requirements: z.record(z.string(), proof),
  obligations: z.array(
    row.extend({
      findingId: z.string().nullable(),
      changeIds: z.array(z.string()),
      unresolvedChangeIds: z.array(z.string())
    })
  ),
  changes: z.record(
    z.string(),
    z.looseObject({ kind: z.string(), path: z.string(), symbol: z.string().nullable() })
  ),
  compared: z
    .looseObject({
      complete: z.boolean(),
      unlinked: z.object({ count: z.number(), ids: z.array(z.string()) }).nullable()
    })
    .nullable(),
  cursor: z.string().nullable()
})
type Gaps = z.output<typeof gapsAnswer>

/** What an answer says of each scenario: its links, the changes there and its verdict. */
export function inShort({ obligations, requirements, changes }: Gaps) {
  const named = (ids: string[], mark = '') =>
    ids.map((id) => `${mark}${changes[id]?.kind} ${changes[id]?.symbol}`)
  return Object.fromEntries(
    obligations.map((one) => {
      const { requirementId, scenarioId, changeIds, unresolvedChangeIds } = one
      const { verified = false, why = [] } = requirements[requirementId] ?? {}
      return [
        scenarioId ?? requirementId,
        [
          says(one),
          [...named(changeIds), ...named(unresolvedChangeIds, '? ')].join(', '),
          verified ? 'verified' : why.join(', ')
        ]
      ]
    })
  )
}

/** An approved objective that independent reviews looked at, with the version before for a comparison. */
export async function reviewedWorkspace({
  files = UNDO_WORKSPACE,
  reviews = 'met',
  ...options
}: SourceHostOptions & { files?: Record<string, string>; reviews?: VerdictCase } = {}) {
  const workspace = mappedWorkspace({ base: files, ...options, files })
  const { approval, host, index, tool } = workspace
  approval.state.revision = 3
  approval.state.reviews = reviews
  // A folder has no commit to compare with.
  const before =
    options.kind === 'folder' ? '' : await workspace.refresh({ tree: 'base', base: BASE_COMMIT })
  await index()
  const ask = (input: object = {}) =>
    tool('find_verification_gaps', {
      workspaceId: host.workspaceId,
      of: { objectiveId: UNDO_OBJECTIVE },
      ...input
    })
  const gaps = async (input: object = {}): Promise<Gaps> => gapsAnswer.parse(await ask(input))
  return {
    ...workspace,
    before,
    ask,
    gaps,
    /** The same, compared with the version before. */
    changedGaps: (input: object = {}) => gaps({ before: { generationId: before }, ...input }),
    /** Writes files, or removes them when they are null, and indexes the workspace again. */
    async edit(changed: Record<string, string | null>, now: VerdictCase = 'edited') {
      for (const [path, text] of Object.entries(changed)) {
        if (text === null) {
          host.state.disk.delete(path)
        } else {
          host.state.disk.set(path, text)
        }
      }
      approval.state.reviews = now
      return index()
    }
  }
}

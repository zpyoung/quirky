import { z } from 'zod'
import { digestSchema } from '../content-digest'
import { driftInput } from '../drift/drift-contract'
import { findBehaviorDrift } from '../drift/drift-query'
import { lookUp } from '../flow/pinned-index'
import { decisionInput, proposalInput, traceInput } from '../mapping/mapping-contract'
import { decideMapping, deciderOf, proposeMapping } from '../mapping/mapping-proposals'
import { traceRequirements } from '../mapping/mapping-queries'
import { withoutPairedPaths } from '../paired-workspace-ids'
import type { IndexStore } from '../store/index-store'
import { gapsInput, type GapsInput } from '../verification/verification-contract'
import { findVerificationGaps } from '../verification/verification-gaps'
import { explorerCommand, projectKey, requestId, unavailable } from './explorer-scope'
import { storedContext } from './review-context'

const asked = { projectKey, requestId: requestId.optional() }

const requirementsInput = z.strictObject({
  ...traceInput.shape,
  ...asked,
  show: z.enum(['all', 'attention']).default('all')
})

/** What the owner approved with the links of one workspace, or the links that lead to one place. */
export const readRequirements = explorerCommand(
  requirementsInput,
  async ({ context, index, budget, input }) => {
    const { projectKey: _projectKey, requestId: _requestId, ...question } = input
    const answer = await traceRequirements(context, { ...index, budget }, question)
    return withoutPairedPaths(context, answer)
  }
)

const {
  show: _shownToAgents,
  before,
  generationId,
  paths,
  workspaceId,
  ...gapsOf
} = gapsInput.shape
const gapsAsked = { ...gapsOf, ...asked, show: z.enum(['attention', 'all']).default('all') }
const proofInput = z.union([
  z.strictObject({ ...gapsAsked, workspaceId, generationId, before, paths }),
  /** The context names the workspace, both versions and the files that were compared. */
  z.strictObject({ ...gapsAsked, contextId: digestSchema })
])

type Versions = Pick<GapsInput, 'workspaceId' | 'generationId' | 'before' | 'paths'>

function versionsOf(
  store: IndexStore,
  input: Versions | { projectKey: string; contextId: string }
): Versions | null {
  if (!('contextId' in input)) {
    return input
  }
  const stored = storedContext(store, input.projectKey, input.contextId)
  const found = stored && lookUp(store, input.projectKey, stored.index)
  // One version can't stand in for the other, so losing either ends the comparison.
  if (!found || (stored.before && !lookUp(store, input.projectKey, stored.before))) {
    return null
  }
  return {
    workspaceId: found.record.source.workspaceId,
    generationId: found.record.id,
    before: stored.before,
    paths: stored.paths
  }
}

/** What the owner approved with its links, the changes behind a context and the verifier's verdicts. */
export const readGaps = explorerCommand(proofInput, async ({ context, index, budget, input }) => {
  const versions = versionsOf(index.store, input)
  if (!versions) {
    return unavailable('context_unavailable')
  }
  const { of, requireCurrent, show, cursor } = input
  const { workspaceId, generationId, before, paths } = versions
  const answer = await findVerificationGaps(
    context,
    { ...index, budget },
    { workspaceId, generationId, before, paths, of, requireCurrent, show, cursor }
  )
  return withoutPairedPaths(context, answer)
})

const driftAsked = { ...asked, ...driftInput.pick({ of: true, requireCurrent: true }).shape }
const observedInput = z.union([
  z.strictObject({ ...driftAsked, workspaceId, generationId, before }),
  z.strictObject({ ...driftAsked, contextId: digestSchema })
])

/** Where recorded runs disagree. The verdicts and changes beside it come from `explorer.gaps`. */
export const readDrift = explorerCommand(
  observedInput,
  async ({ context, index, budget, input }) => {
    const versions = versionsOf(index.store, input)
    if (!versions) {
      return unavailable('context_unavailable')
    }
    const { of: wanted, requireCurrent: isCurrent } = input
    const answer = await findBehaviorDrift(
      context,
      { ...index, budget },
      {
        workspaceId: versions.workspaceId,
        generationId: versions.generationId,
        before: versions.before,
        of: wanted,
        requireCurrent: isCurrent,
        runsOnly: true
      }
    )
    return withoutPairedPaths(context, answer)
  }
)

const mappingInput = z.strictObject({
  ...asked,
  change: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('propose'), link: proposalInput }),
    ...decisionInput.options
  ])
})

/** Suggests a link, or records what a person decided about one. */
export const changeMapping = explorerCommand(
  mappingInput,
  async ({ context, index, budget, input: { change } }) => {
    const open = { ...index, budget }
    // A paired command line can run this too, and only the host knows that a panel asked.
    const answer =
      change.action === 'propose'
        ? proposeMapping(context, open, change.link, deciderOf(context.invocation) ?? 'agent')
        : decideMapping(context, open, change)
    return withoutPairedPaths(context, await answer)
  }
)

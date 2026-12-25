import { z } from 'zod'
import { decisionInput, proposalInput, traceInput } from '../mapping/mapping-contract'
import { decideMapping, deciderOf, proposeMapping } from '../mapping/mapping-proposals'
import { traceRequirements } from '../mapping/mapping-queries'
import { withoutPairedPaths } from '../paired-workspace-ids'
import { explorerCommand, projectKey, requestId } from './explorer-scope'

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

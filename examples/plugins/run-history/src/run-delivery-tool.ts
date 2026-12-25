import type { Context } from '@quirky/plugin-sdk'

type LiveOpen = { liveResources: Pick<Context['liveResources'], 'open'> }

const NAME = 'run_delivery'
const CATALOG = {
  skill: {
    name: 'run-history',
    instructions:
      'Use run_delivery to see how far a pipeline run came, whether its required checks passed on the current work, and what it cost. Only delivery "verified" means that every required check passed. Treat "unknown" and every source that is not "current" as unanswered, never as a pass.'
  },
  tools: [
    {
      name: NAME,
      description: 'Read the delivery summary of one pipeline run',
      inputSchema: {
        type: 'object',
        properties: { runId: { type: 'string' } },
        required: ['runId'],
        additionalProperties: false
      }
    }
  ]
}

function textField(value: unknown, name: string): string | null {
  const field =
    typeof value === 'object' && value !== null
      ? Object.entries(value).find(([key]) => key === name)?.[1]
      : null
  return typeof field === 'string' && field !== '' ? field : null
}

/**
 * Gives an agent the summary that the panel follows. The host checks this plugin's rights again on
 * each call, so an agent never sees a source that the panel can't.
 */
export async function runDeliveryTool(ctx: LiveOpen, projectKey: string, request: unknown) {
  if (textField(request, 'method') === 'list') {
    return CATALOG
  }
  const input =
    typeof request === 'object' && request !== null && 'input' in request ? request.input : null
  const runId = textField(input, 'runId')
  if (textField(request, 'name') !== NAME || !runId) {
    return { ok: false, code: 'invalid_input', message: `Call ${NAME} with a runId` }
  }
  const result = await ctx.liveResources.open({
    projectKey,
    resource: { provider: 'quirky.pipelines', type: 'run-delivery', key: runId }
  })
  if (result.status !== 'open') {
    return { ok: false, code: result.reason, message: 'No delivery summary is available' }
  }
  if (result.frame.kind !== 'snapshot') {
    throw new Error('unexpected_frame')
  }
  const { records, coverage, health, freshness } = result.frame
  const summary = records.find(({ id }) => id === 'summary')?.value ?? null
  const stages = records.flatMap(({ id, value }) => (id === 'summary' ? [] : [value]))
  return { ok: true, value: { summary, stages, coverage, health, freshness } }
}

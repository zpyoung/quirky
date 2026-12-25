import type { Context, ResourceCursor } from '@quirky/plugin-sdk'

type LiveReads = {
  liveResources: Pick<Context['liveResources'], 'subscribe' | 'next' | 'release'>
}

const PIPELINES = 'quirky.pipelines'
/** What the panel may follow. Each has the run's ID as its key. */
const FOLLOWED_TYPES = ['run', 'run-delivery']
/** A paired desktop gives up on a command after 15 seconds. */
const WAIT_MS = 12_000

function fields(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? { ...value } : {}
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value === '') {
    throw new Error('Choose a run to follow')
  }
  return value
}

function readCursor(value: unknown): ResourceCursor {
  const { schema, epoch, revision } = fields(value)
  if (typeof schema !== 'number' || typeof epoch !== 'string' || typeof revision !== 'number') {
    throw new Error('Invalid cursor')
  }
  return { schema, epoch, revision }
}

/**
 * One turn of a live resource. The panel holds the view and calls again after each answer, so the worker
 * keeps nothing for it. Two panels get a subscription each, and the host shares their reads.
 */
export async function followRun(ctx: LiveReads, projectKey: string, input: unknown) {
  const { type, key, subscription: held, since } = fields(input)
  let subscription: string
  if (held === undefined) {
    if (!FOLLOWED_TYPES.includes(text(type))) {
      throw new Error('Unknown resource')
    }
    const opened = await ctx.liveResources.subscribe({
      projectKey,
      resource: { provider: PIPELINES, type: text(type), key: text(key) },
      ...(since === undefined ? {} : { since: readCursor(since) })
    })
    if (opened.status !== 'subscribed') {
      return opened
    }
    subscription = opened.subscription
  } else {
    subscription = text(held)
  }
  try {
    const answer = await ctx.liveResources.next({ projectKey, subscription, waitMs: WAIT_MS })
    return { ...answer, subscription, at: Date.now() }
  } catch (error) {
    // The panel never learns this ID, or starts over without it.
    await ctx.liveResources.release({ projectKey, subscription }).catch(() => {})
    throw error
  }
}

export async function unfollowRun(ctx: LiveReads, projectKey: string, input: unknown) {
  await ctx.liveResources.release({ projectKey, subscription: text(fields(input).subscription) })
  return { status: 'released' }
}

/** The live run counts checks, sessions and decisions. This reads them for the stages that changed. */
export async function readStages(
  ctx: { requests: Pick<Context['requests'], 'send'> },
  projectKey: string,
  input: unknown
) {
  const { runId, stageIds } = fields(input)
  const wanted = new Set(Array.isArray(stageIds) ? stageIds : [])
  const stages: unknown[] = []
  let cursor: unknown
  do {
    const answer = await ctx.requests.send({
      pluginKey: PIPELINES,
      name: 'runs.get',
      version: 1,
      projectKey,
      input: { runId: text(runId), ...(typeof cursor === 'string' ? { cursor } : {}) }
    })
    if (!answer.available) {
      throw new Error(`Pipelines provider unavailable: ${answer.reason}`)
    }
    const page = fields(answer.result)
    stages.push(
      ...(Array.isArray(page.stages) ? page.stages : []).filter((stage) =>
        wanted.has(fields(stage).stageId)
      )
    )
    cursor = page.cursor
  } while (typeof cursor === 'string' && stages.length < wanted.size)
  return { stages }
}

import { definePlugin, type Context, type Lease } from '@quirky/plugin-sdk'

const collection = 'reminders'
const delay = 60000
function key(id: string) {
  return { collection, id }
}
function parseLease(value: unknown): Lease {
  if (
    !value ||
    typeof value !== 'object' ||
    !('token' in value) ||
    typeof value.token !== 'string' ||
    !('jobId' in value) ||
    typeof value.jobId !== 'string'
  ) {
    throw new Error('Missing job lease')
  }
  return { token: value.token, jobId: value.jobId }
}
async function step(ctx: Context, input: unknown) {
  if (
    !input ||
    typeof input !== 'object' ||
    !('lease' in input) ||
    !('job' in input) ||
    !input.job ||
    typeof input.job !== 'object' ||
    !('checkpoint' in input.job)
  ) {
    throw new Error('Invalid step')
  }
  const lease = parseLease(input.lease)
  const checkpoint = input.job.checkpoint
  if (
    !checkpoint ||
    typeof checkpoint !== 'object' ||
    !('eventId' in checkpoint) ||
    typeof checkpoint.eventId !== 'string' ||
    !('source' in checkpoint) ||
    typeof checkpoint.source !== 'string'
  ) {
    throw new Error('Invalid reminder')
  }
  if (
    !('projectKey' in checkpoint) ||
    typeof checkpoint.projectKey !== 'string' ||
    ctx.invocation?.kind !== 'job' ||
    !ctx.invocation.projectKeys.includes(checkpoint.projectKey)
  ) {
    throw new Error('scope_denied')
  }
  const { eventId, source, projectKey } = checkpoint
  const previous = await ctx.records.get(key(eventId))
  if (!previous) {
    throw new Error('Missing reminder')
  }
  const update = async (status: string, review?: string) => {
    await ctx.records.commit({
      lease,
      writes: [
        {
          ...key(eventId),
          expectedRevision: previous.revision,
          schema: 1,
          value: { status, source, projectKey, review: review ?? null }
        }
      ]
    })
  }
  async function provider(
    name: 'outcome' | 'propose',
    draft?: { title: string; description: string }
  ) {
    await ctx.jobs.verify({ lease })
    const response = await ctx.requests.send({
      pluginKey: 'quirky.issues',
      projectKey,
      name,
      version: 1,
      input: { operationId: eventId, ...(draft ? { draft } : {}) }
    })
    if (!response.available) {
      return response.reason
    }
    const result = response.result
    if (!result.ok) {
      if (result.code === 'not_found' && name === 'outcome') {
        return null
      }
      throw new Error('Provider declined the request')
    }
    const value = result.value
    if (
      !value ||
      typeof value !== 'object' ||
      !('status' in value) ||
      typeof value.status !== 'string' ||
      !['applied', 'refused', 'expired', 'pending'].includes(value.status) ||
      !('operationId' in value) ||
      value.operationId !== eventId
    ) {
      throw new Error('Invalid provider receipt')
    }
    return value.status
  }
  async function finish(status: string, review?: string) {
    const unavailable = status === 'not_enabled' || status === 'incompatible'
    await update(status, review)
    return ctx.jobs.checkpoint({
      lease,
      checkpoint,
      status: unavailable || status === 'pending' ? 'queued' : 'done',
      dueAt: Date.now() + (unavailable ? 120000 : 30000)
    })
  }
  const existing = await provider('outcome')
  if (existing) {
    return finish(existing)
  }
  let review =
    'review' in checkpoint && typeof checkpoint.review === 'string' ? checkpoint.review : null
  if (!review) {
    const launched = await ctx.agents.start({
      projectKey,
      lease,
      operationId: eventId,
      source,
      prompt:
        'Review this completed session. Summarize unfinished work and recommend one concrete follow-up. Do not change files, send messages or create issues.'
    })
    review = launched.session
    await update('reviewing', review)
    return ctx.jobs.checkpoint({
      lease,
      checkpoint: { ...checkpoint, review },
      status: 'queued',
      dueAt: Date.now() + 15000
    })
  }
  const result = await ctx.agents.inspect({ projectKey, session: review })
  if (result.state === 'running') {
    return ctx.jobs.checkpoint({ lease, checkpoint, status: 'queued', dueAt: Date.now() + 15000 })
  }
  if (!result.summary) {
    await update('paused', review)
    return ctx.jobs.checkpoint({ lease, checkpoint, status: 'paused' })
  }
  const status = await provider('propose', {
    title: `Review follow-up for ${source.slice(0, 10)}`,
    description: result.summary.slice(0, 8192)
  })
  if (!status) {
    throw new Error('Missing receipt')
  }
  return finish(status, review)
}
export default definePlugin({
  prepare(registry) {
    registry.on('agent.session.completed', async (ctx, event) => {
      const { eventId, session: source, completedAt, projectId: projectKey } = event
      const dueAt = completedAt + delay
      if (!(await ctx.records.get(key(eventId)))) {
        await ctx.records.commit({
          writes: [
            {
              ...key(eventId),
              expectedRevision: 0,
              schema: 1,
              value: { status: 'scheduled', source, projectKey, dueAt }
            }
          ]
        })
      }
      await ctx.jobs.enqueue({
        handler: 'review',
        version: 1,
        operationId: eventId,
        dueAt,
        checkpoint: { eventId, source, projectKey }
      })
      await ctx.panels.publish('queue.changed', { eventId })
    })
    registry.command('queue.open', () => ({ panelId: 'queue' }))
    registry.command('review.step', step)
    const list = async (ctx: Context) => {
      const page = await ctx.records.list({ collection, limit: 100 })
      return page.items
        .filter(
          ({ value }) =>
            value &&
            typeof value === 'object' &&
            'projectKey' in value &&
            typeof value.projectKey === 'string' &&
            ctx.invocation?.projectKeys.includes(value.projectKey)
        )
        .map((row) => {
          const value = row.value
          const status =
            value &&
            typeof value === 'object' &&
            'status' in value &&
            typeof value.status === 'string'
              ? value.status
              : 'unknown'
          return { id: row.id, status }
        })
    }
    registry.command('queue.list', list)
    registry.command('queue.panel', list)
  }
})

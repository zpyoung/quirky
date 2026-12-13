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
  const { eventId, source } = checkpoint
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
          value: { status, source, review: review ?? null }
        }
      ]
    })
  }
  const proposal = await ctx.issues.proposal({ operationId: eventId })
  if (proposal) {
    await update(proposal.status)
    return ctx.jobs.checkpoint({
      lease,
      checkpoint,
      status: proposal.status === 'pending' ? 'queued' : 'done',
      dueAt: Date.now() + 30000
    })
  }
  let review =
    'review' in checkpoint && typeof checkpoint.review === 'string' ? checkpoint.review : null
  if (!review) {
    const launched = await ctx.agents.start({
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
  const result = await ctx.agents.inspect({ session: review })
  if (result.state === 'running') {
    return ctx.jobs.checkpoint({ lease, checkpoint, status: 'queued', dueAt: Date.now() + 15000 })
  }
  if (!result.summary) {
    await update('paused', review)
    return ctx.jobs.checkpoint({ lease, checkpoint, status: 'paused' })
  }
  const draft = await ctx.issues.proposeChange({
    lease,
    operationId: eventId,
    draft: { title: `Review follow-up for ${source.slice(0, 10)}`, description: result.summary }
  })
  await update(draft.status, review)
  return ctx.jobs.checkpoint({ lease, checkpoint, status: 'queued', dueAt: Date.now() + 30000 })
}
export default definePlugin({
  prepare(registry) {
    registry.on('agent.session.completed', async (ctx, event) => {
      const { eventId, session: source, completedAt } = event
      const dueAt = completedAt + delay
      if (!(await ctx.records.get(key(eventId)))) {
        await ctx.records.commit({
          writes: [
            {
              ...key(eventId),
              expectedRevision: 0,
              schema: 1,
              value: { status: 'scheduled', source, dueAt }
            }
          ]
        })
      }
      await ctx.jobs.enqueue({
        handler: 'review',
        version: 1,
        operationId: eventId,
        dueAt,
        checkpoint: { eventId, source }
      })
      await ctx.panels.publish('queue.changed', { eventId })
    })
    registry.command('queue.open', () => ({ panelId: 'queue' }))
    registry.command('review.step', step)
    registry.command('queue.list', async (ctx) => {
      const page = await ctx.records.list({ collection, limit: 100 })
      return page.items.map((row) => {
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
    })
  }
})

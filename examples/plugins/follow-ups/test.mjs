import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'

test('replays a completion without duplicating the reminder and resumes a review in a fresh worker', async () => {
  const load = () =>
    preparePlugin(plugin, ['queue.list', 'queue.open', 'review.step'], ['agent.session.completed'])
  const rows = new Map()
  let job,
    proposal,
    starts = 0
  const ctx = {
    records: {
      get: ({ id }) => rows.get(id),
      commit: ({ writes }) => {
        for (const w of writes) {
          assert.equal(w.expectedRevision, rows.get(w.id)?.revision ?? 0)
          rows.set(w.id, { ...w, revision: w.expectedRevision + 1 })
        }
      },
      list: () => ({ items: [...rows.values()] })
    },
    jobs: {
      enqueue: (data) => {
        if (job) {
          assert.deepEqual(job, data)
        }
        job = data
      },
      checkpoint: (data) => {
        job = { ...job, ...data }
      }
    },
    panels: { publish: () => {} },
    agents: {
      start: () => {
        starts++
        return { session: 'review' }
      },
      inspect: () => ({ state: 'completed', summary: 'Review changes' })
    },
    issues: {
      proposal: () => proposal,
      proposeChange: (data) => {
        assert.ok(!proposal)
        proposal = { ...data, status: 'pending' }
        return proposal
      }
    }
  }
  const event = { eventId: 'abc', session: 'source', completedAt: 10 }
  const first = await load()
  await first.emit('agent.session.completed', ctx, event)
  await first.emit('agent.session.completed', ctx, event)
  assert.equal(job.dueAt, 60010)
  const lease = { jobId: 'job', token: 'A' }
  await first('review.step', ctx, { job, lease })
  const second = await load()
  await second('review.step', ctx, { job, lease: { ...lease, token: 'B' } })
  assert.equal(starts, 1)
  assert.equal(proposal.status, 'pending')
  proposal.status = 'applied'
  await second('review.step', ctx, { job, lease: { ...lease, token: 'C' } })
  assert.equal(job.status, 'done')
  assert.deepEqual(await second('queue.list', ctx), [{ id: 'abc', status: 'applied' }])
})

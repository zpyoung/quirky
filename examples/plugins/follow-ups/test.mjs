import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'

test('replays a completion without duplicating the reminder and resumes a review in a fresh worker', async () => {
  const load = () =>
    preparePlugin(
      plugin,
      ['queue.list', 'queue.open', 'review.step', 'queue.panel'],
      ['agent.session.completed']
    )
  const rows = new Map()
  let job,
    proposal,
    starts = 0
  const projectKey = 'project:repo:demo-project'
  let available = false
  const ctx = {
    invocation: { kind: 'job', subject: 'task', projectKeys: [projectKey] },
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
      verify: ({ lease }) => assert.equal(lease.jobId, 'job'),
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
      start: (args) => {
        assert.equal(args.projectKey, projectKey)
        starts++
        return { session: 'review' }
      },
      inspect: () => ({ state: 'completed', summary: 'Review changes' })
    },
    requests: {
      send: ({ pluginKey, projectKey: key, name, version, input }) => {
        assert.equal(key, projectKey)
        assert.equal(pluginKey, 'quirky.issues')
        assert.equal(version, 1)
        assert.equal(input.operationId, 'abc')
        if (!available) {
          return { available: false, reason: 'not_enabled' }
        }
        if (name === 'propose') {
          assert.ok(!proposal)
          assert.equal(input.draft.description, 'Review changes')
          proposal = { operationId: 'abc', status: 'pending' }
        } else {
          assert.equal(name, 'outcome')
        }
        return {
          available: true,
          result: proposal ? { ok: true, value: proposal } : { ok: false, code: 'not_found' }
        }
      }
    }
  }
  const event = { eventId: 'abc', projectId: projectKey, session: 'source', completedAt: 10 }
  const first = await load()
  await first.emit('agent.session.completed', ctx, event)
  await first.emit('agent.session.completed', ctx, event)
  assert.equal(job.dueAt, 60010)
  const lease = { jobId: 'job', token: 'A' }
  await first('review.step', ctx, { job, lease })
  assert.equal(starts, 0)
  assert.equal(job.status, 'queued')
  assert.deepEqual(await first('queue.panel', ctx), [{ id: 'abc', status: 'not_enabled' }])
  ctx.invocation.projectKeys = []
  assert.deepEqual(await first('queue.panel', ctx), [])
  await assert.rejects(first('review.step', ctx, { job, lease }), /scope_denied/)
  ctx.invocation.projectKeys = [projectKey]
  available = true
  await first('review.step', ctx, { job, lease })
  const second = await load()
  await second('review.step', ctx, { job, lease: { ...lease, token: 'B' } })
  assert.equal(starts, 1)
  assert.equal(proposal.status, 'pending')
  await second('review.step', ctx, { job, lease })
  assert.equal(starts, 1)
  proposal.status = 'applied'
  await second('review.step', ctx, { job, lease: { ...lease, token: 'C' } })
  assert.equal(job.status, 'done')
  assert.deepEqual(await second('queue.list', ctx), [{ id: 'abc', status: 'applied' }])
})

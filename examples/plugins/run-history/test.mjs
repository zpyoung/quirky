import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { RunFollower } from './src/ui/run-follower.ts'
import plugin from './src/worker.ts'

const COMMANDS = [
  'history.projects',
  'history.list',
  'history.get',
  'history.changes',
  'panel.list',
  'panel.get',
  'panel.changes',
  'panel.follow',
  'panel.stages',
  'panel.unfollow',
  'history.filter',
  'history.save'
]
const PROJECT = 'project:p1'
const invocation = { kind: 'desktop', subject: 'owner', projectKeys: [PROJECT] }

test('queries quirky.pipelines v1 exports with scoped project grants', async () => {
  const invoke = await preparePlugin(plugin, COMMANDS)
  const sent = []
  const ctx = {
    invocation,
    requests: {
      send: async (req) => {
        sent.push(req)
        return { available: true, result: { ok: true, name: req.name } }
      }
    }
  }
  assert.deepEqual(await invoke('history.list', ctx, { projectKey: 'project:p1', cursor: 'c1' }), {
    ok: true,
    name: 'runs.list'
  })
  assert.deepEqual(
    await invoke('history.get', ctx, { projectKey: 'project:p1', runId: 'r1', cursor: 'next' }),
    { ok: true, name: 'runs.get' }
  )
  assert.deepEqual(await invoke('history.changes', ctx, { projectKey: 'project:p1' }), {
    ok: true,
    name: 'runs.changes'
  })
  await assert.rejects(invoke('history.get', ctx, { projectKey: 'project:p1' }), /Choose a run/)
  await assert.rejects(invoke('history.list', ctx, { projectKey: 'project:other' }), /scope_denied/)
  assert.equal(sent.length, 3)
  assert.equal(sent[0].pluginKey, 'quirky.pipelines')
})

const summary = (stageId, ordinal, sessions) => ({
  stageId,
  ordinal,
  status: 'open',
  totals: { gates: 0, checks: 0, sessions, decisions: 0 }
})
const frame = (kind, revision, records) => ({
  contract: 1,
  address: {
    version: 1,
    hostId: 'local',
    provider: 'quirky.pipelines',
    projectKey: PROJECT,
    type: 'run',
    keyspace: 1,
    key: 'r1',
    schema: 1
  },
  kind,
  cursor: { schema: 1, epoch: 'e1', revision },
  freshness: { observedAt: 1, staleAt: null },
  coverage: { state: 'complete', missing: [] },
  health: { state: 'healthy', reason: null },
  expiresAt: Date.now() + 300_000,
  ...(kind === 'snapshot'
    ? { reset: null, records }
    : { base: revision - 1, changed: records, removed: [] })
})

/** Follows run r1 through the real worker commands, against the given host. */
async function follow(liveResources) {
  const invoke = await preparePlugin(plugin, COMMANDS)
  const reads = []
  const ctx = {
    invocation,
    liveResources,
    requests: {
      send: async ({ name, input }) => {
        reads.push(name)
        const stages = ['build', 'review'].map((stageId) => ({ stageId, read: reads.length }))
        return { available: true, result: { run: input, stages, cursor: null } }
      }
    }
  }
  const states = []
  const waiting = []
  const follower = new RunFollower(
    { projectKey: PROJECT, runId: 'r1' },
    (command, input) => invoke(command, ctx, input),
    (state) => {
      states.push(state)
      waiting.splice(0).forEach((check) => check())
    }
  )
  follower.start()
  return {
    follower,
    states,
    reads,
    /** Settles once a state matches. */
    async until(matches) {
      while (!matches(states.at(-1))) {
        await new Promise((resolve) => waiting.push(resolve))
      }
      return states.at(-1)
    }
  }
}

test('follows a run, reads only the stages that changed and releases it', async () => {
  const review = () => ({ id: 'stage.1', value: summary('review', 1, 1) })
  const answers = [
    {
      status: 'frame',
      frame: frame('snapshot', 1, [
        { id: 'run', value: { runId: 'r1', status: 'running' } },
        { id: 'stage.0', value: summary('build', 0, 1) },
        review()
      ])
    },
    { status: 'frame', frame: frame('change', 2, [review()]) }
  ]
  const released = []
  const hung = Promise.withResolvers()
  const { follower, states, reads, until } = await follow({
    subscribe: async () => ({ status: 'subscribed', subscription: 's1' }),
    next: async () => answers.shift() ?? hung.promise,
    release: async ({ subscription }) => {
      released.push(subscription)
      hung.resolve({ status: 'ended' })
      return null
    }
  })
  const { phase, run, stages } = await until(({ stages: all }) => all[1]?.detail?.read === 2)
  assert.equal(phase, 'live')
  assert.equal(run.status, 'running')
  assert.deepEqual(
    stages.map(({ detail }) => detail.read),
    [1, 2]
  )

  follower.close()
  const shown = states.length
  await hung.promise
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(released, ['s1'])
  assert.deepEqual(reads, ['runs.get', 'runs.get'])
  assert.equal(states.length, shown)
})

test('asks for the older read when Pipelines has no live runs', async () => {
  const { reads, until } = await follow({
    subscribe: async () => ({ status: 'unavailable', reason: 'not_provided' })
  })
  const { run, reason } = await until(({ phase }) => phase === 'fallback')
  assert.equal(run, null)
  assert.equal(reason, 'not_provided')
  assert.deepEqual(reads, [])
})

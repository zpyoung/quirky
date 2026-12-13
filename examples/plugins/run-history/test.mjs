import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'

test('projects read requests and publishes a small invalidation', async () => {
  const invoke = await preparePlugin(
    plugin,
    ['history.list', 'history.get', 'history.filter', 'history.save'],
    ['pipeline.run.changed']
  )
  const ctx = { pipelines: { runs: { list: (args) => args, get: (args) => args } } }
  assert.deepEqual(await invoke('history.list', ctx, { projectId: 'untrusted' }), {
    limit: 25,
    cursor: undefined
  })
  assert.deepEqual(
    await invoke('history.get', ctx, { runId: 'r1', cursor: 'next', projectId: 'untrusted' }),
    { runId: 'r1', cursor: 'next' }
  )
  await assert.rejects(invoke('history.get', ctx), /Choose a run/)
  const updates = []
  await invoke.emit(
    'pipeline.run.changed',
    { panels: { publish: (...args) => updates.push(args) } },
    { runId: 'r1', revision: '2' }
  )
  assert.deepEqual(updates, [['history.invalidated', { runId: 'r1' }]])
})

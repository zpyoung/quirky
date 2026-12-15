import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'

test('queries quirky.pipelines v1 exports with scoped project grants', async () => {
  const invoke = await preparePlugin(plugin, [
    'history.projects',
    'history.list',
    'history.get',
    'history.changes',
    'panel.list',
    'panel.get',
    'panel.changes',
    'history.filter',
    'history.save'
  ])
  const sent = []
  const ctx = {
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: ['project:p1'] },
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

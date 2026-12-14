import { test } from 'node:test'
import assert from 'node:assert/strict'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'

test('a workflow only receives declared events through its private transition', async () => {
  const run = await preparePlugin(plugin, [], [], ['pulse.update'])
  const input = {
    version: 1,
    preferences: { team: 'Operations' },
    state: null,
    event: { kind: 'start', text: '' }
  }
  const first = await run.transition('pulse.update', input)
  assert.equal(first.view.rail[0].title, 'Operations')
  const note = await run.transition('pulse.update', {
    ...input,
    event: { kind: 'tool', id: 'note', input: 'Up to date' }
  })
  assert.equal(note.view.blocks[0].body, 'Up to date')
  const done = await run.transition('pulse.update', {
    ...input,
    state: note.state,
    event: { kind: 'action', id: 'send', values: { status: 'Good' } }
  })
  assert.equal(done.policy, 'finished')
  assert.equal(done.effects.length, 1)
  await assert.rejects(run('pulse.update', {}, input), /Unknown command/)
  await assert.rejects(preparePlugin(plugin, ['pulse.update']), /Invalid workflow registration/)
})

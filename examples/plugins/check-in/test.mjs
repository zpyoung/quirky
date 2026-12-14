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
  assert.equal(done.view.stepId, null)
  assert.equal(done.effects.length, 1)
  const action = (id) =>
    run.transition('pulse.update', {
      ...input,
      state: done.state,
      event: { kind: 'action', id, values: {} }
    })
  assert.equal((await action('pause')).policy, 'paused')
  assert.equal(
    (await run.transition('pulse.update', { ...input, event: { kind: 'resume' } })).effects[0].kind,
    'restart'
  )
  const review = await action('review')
  assert.equal(review.view.blocks[0].artifact.pointField, 'point')
  assert.equal(review.effects[0].content, 'Up to date')
  assert.equal((await action('accept')).view.blocks[1].actions[0].confirm, 'launch')
  assert.equal((await action('prepare')).effects[0].artifact, 'report')
  await assert.rejects(run('pulse.update', {}, input), /Unknown command/)
  await assert.rejects(preparePlugin(plugin, ['pulse.update']), /Invalid workflow registration/)
})

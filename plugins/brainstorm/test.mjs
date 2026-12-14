import test from 'node:test'
import assert from 'node:assert/strict'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'

async function create(provider = 'claude', workspace = 'git', skills = []) {
  const runtime = await preparePlugin(plugin, [], [], ['brainstorm.transition'])
  let revision = 0
  let snapshot
  async function send(event) {
    const next = await runtime.transition('brainstorm.transition', {
      version: 1,
      schemaVersion: 1,
      operationId: String(revision),
      revision,
      state: snapshot?.state ?? null,
      event,
      preferences: { instructions: 'Use small batches' },
      locale: 'en',
      provider,
      workspace,
      skills
    })
    snapshot = JSON.parse(JSON.stringify(next))
    revision++
    return snapshot
  }
  const start = await send({ kind: 'start', text: 'Export selected columns' })
  assert.equal(start.policy, 'restricted')
  assert.match(start.instructions.text, /quirky plugin chat step/)
  assert.match(start.effects[0].text, /Use small batches/)
  const tool = (id, input) => send({ kind: 'tool', id, input })
  const step = (kind, fields = {}) =>
    tool('step', { kind, v: 1, stage: 'questions', title: 'Review', ...fields })
  const action = (id, values = {}) => send({ kind: 'action', id, values })
  return { send, tool, step, action }
}
const question = {
  id: 'scope',
  type: 'single',
  prompt: 'Which columns?',
  recommended: 'all',
  options: [
    { id: 'all', label: 'All' },
    { id: 'visible', label: 'Visible' }
  ]
}
const choices = [
  { id: 'from-spec', recommended: true, label: 'Implement', description: 'Direct' },
  { id: 'sdd', recommended: false, label: 'SDD', description: 'Delegated' }
]

for (const provider of ['claude', 'codex', 'opencode']) {
  test(`${provider} · pending cards, comments, recovery, assumed decisions and explicit invalidation`, async () => {
    const { tool, step, action, send } = await create(provider)
    await tool('status', { research: 'skipped' })
    const card = await step('questions', { questions: [question] })
    assert.equal(card.view.progress.length, 8)
    assert.ok(card.view.rail.some((b) => b.id === 'research'))
    await assert.rejects(step('questions', { questions: [question] }), /step-open/)
    const pinned = await action('comment.question-scope', { 'note.question-scope': 'Why?' })
    const thread = pinned.state.threads[0]
    await tool('reply', { threadId: thread.id, text: 'It is faster', resolve: 'addressed' })
    const resume = await send({ kind: 'resume' })
    assert.equal(resume.view.stepId, card.view.stepId)
    assert.equal(resume.state.threads[0].messages.length, 2)
    const answered = await action('submit', { 'q.scope': 'all' })
    assert.equal(answered.effects.length, 1)
    assert.match(answered.effects[0].text, /all/)
    await assert.rejects(action('submit'), /No open/)
    const d = {
      id: 'scope',
      value: 'All',
      status: 'assumed',
      label: 'Columns',
      stage: 'questions',
      area: 'Export'
    }
    await tool('decide', [d, { ...d, id: 'quota', label: 'Quota' }])
    await assert.rejects(tool('decide', []), /edit-card/)
    await action('edit.scope', { 'to.scope': 'Visible' })
    await step('edit-card', {
      decision_id: 'scope',
      from: 'All',
      to: 'Visible',
      invalidates: [{ label: 'Quota' }],
      origin: 'rail'
    })
    const edit = await action('confirm')
    assert.equal(edit.state.decisions[0].value, 'Visible')
    assert.equal(edit.state.decisions[1].status, 'open')
  })
}

for (const target of ['current', 'worktree']) {
  test(`review, revisions, sign-off and ${target} implementation`, async () => {
    const { step, action, tool } = await create('codex', target === 'current' ? 'folder' : 'git', [
      'quirk:executing-plans'
    ])
    await step('approaches', {
      approaches: choices.map((c) => ({
        id: c.id,
        title: c.label,
        summary_md: c.description,
        recommended: c.recommended
      }))
    })
    await action('submit', { pick: 'from-spec' })
    for (const version of [1, 2]) {
      await tool('mock', '<button>Export</button>')
      const mock = await step('mock-review', { version })
      assert.ok(mock.view.blocks.some((b) => b.artifact?.id === `mock-${version}`))
      await action(version === 1 ? 'change' : 'approve', { feedback: 'Export' })
    }
    const sections = [{ id: 'export', title: 'Export', body_md: 'One csv file' }]
    await step('design-section', { sections, index: 1, total: 1 })
    await action('approve')
    await assert.rejects(step('hand-off', { choices }), /Sign-off/)
    for (const verdict of ['change', 'sign']) {
      await tool('spec', '# Export')
      await step('spec-review', { sections, format: 'markdown' })
      await action(verdict)
    }
    const hand = await step('hand-off', { choices })
    const fields = hand.view.blocks.find((b) => b.id === 'launch').fields
    assert.deepEqual(
      fields[1].choices.map((c) => c.id),
      ['from-spec', 'executing-plans']
    )
    assert.equal(fields[0].choices.length, target === 'current' ? 1 : 2)
    const approved = await action('launch', { where: target, process: 'from-spec' })
    assert.equal(approved.policy, 'finished')
    assert.equal(approved.effects[0].target, target)
    assert.equal(approved.effects[0].artifact, 'spec')
  })
}
test('offline non-UI design, failed posts, bounded reminder, pause and finish', async () => {
  const { send, action, step, tool } = await create()
  await assert.rejects(step('questions', { questions: [] }), /questions/)
  await assert.rejects(step('questions', { title: 'x'.repeat(524289) }), /512/)
  const settle = { kind: 'settled', outcome: 'success', changed: true }
  assert.equal((await send(settle)).effects.length, 1)
  assert.equal((await send(settle)).effects.length, 0)
  assert.equal((await action('pause')).policy, 'paused')
  await send({ kind: 'resume' })
  await tool('spec', '# Design')
  await step('spec-review', {
    format: 'markdown',
    sections: [{ id: 'example', title: 'Example', body_md: 'Design' }]
  })
  await action('sign')
  await step('done', { message_md: 'Finished' })
  assert.equal((await action('finish')).policy, 'finished')
})

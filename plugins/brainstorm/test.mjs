import test from 'node:test'
import assert from 'node:assert/strict'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin, { transition } from './src/worker.ts'
import fixture from './fixture.json' with { type: 'json' }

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
    assert.equal(answered.state.decisions[0].status, 'confirmed')
    assert.match(answered.effects[0].text, /all/)
    await assert.rejects(action('submit'), /No open/)
    const d = {
      id: 'mode',
      value: 'All',
      status: 'assumed',
      label: 'Columns',
      stage: 'questions',
      area: 'Export'
    }
    await tool('decide', [...answered.state.decisions, d, { ...d, id: 'quota', label: 'Quota' }])
    await assert.rejects(tool('decide', []), /edit-card/)
    await action('edit.mode', { 'to.mode': 'Visible' })
    await step('edit-card', {
      decision_id: 'mode',
      from: 'All',
      to: 'Visible',
      invalidates: [{ label: 'Quota' }],
      origin: 'rail'
    })
    const edit = await action('confirm')
    assert.equal(edit.state.decisions[1].value, 'Visible')
    assert.equal(edit.state.decisions[2].status, 'open')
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

test('chat edit cancellation restores an unanswered batch and its open decisions', async () => {
  const { step, action } = await create()
  await step('questions', {
    questions: [question, { type: 'text', prompt: 'Name?', id: 'filename' }]
  })
  const result = await action('submit', { 'q.scope': 'all' })
  assert.deepEqual(
    result.state.decisions.map((d) => d.status),
    ['confirmed', 'open']
  )
  const pending = await step('questions', { questions: [{ ...question, id: 'next' }] })
  await step('edit-card', {
    decision_id: 'scope',
    from: 'All',
    to: 'Visible',
    origin: 'chat',
    invalidates: []
  })
  const cancel = await action('cancel')
  assert.deepEqual(cancel.state.open, pending.state.open)
  assert.deepEqual(cancel.state.decisions, result.state.decisions)
})

test('an answer over the limit is refused before saving and the card stays answerable', async () => {
  const { step, action, send } = await create()
  const asked = await step('questions', {
    questions: [
      { ...question, id: 'format' },
      { id: 'config', type: 'text', prompt: 'x'.repeat(5000) }
    ]
  })
  for (const values of [
    { 'q.config': 'x'.repeat(4097) },
    { 'q.format': 'all', 'other.format': 'x'.repeat(4096) }
  ]) {
    await assert.rejects(action('submit', values), /Enter an answer up to 4096 characters/)
  }
  const settle = { kind: 'settled', outcome: 'success', changed: false }
  assert.deepEqual((await send(settle)).state.open, asked.state.open)
  await action('submit', { 'q.config': 'x'.repeat(4096) })
  await send(settle)
  const resumed = await send({ kind: 'resume' })
  assert.equal(resumed.state.decisions[1].value.length, 4096)
})

test('a chat that already saved an oversized answer continues', () => {
  const saved = {
    id: 'config',
    stage: 'questions',
    area: 'Setup',
    label: 'Config',
    value: 'x'.repeat(5000),
    status: 'confirmed'
  }
  let state = { v: 1, idea: 'Export', decisions: [saved] }
  const send = (event) => {
    const next = transition({
      version: 1,
      schemaVersion: 1,
      operationId: 'recover',
      revision: 2,
      state,
      event,
      preferences: {},
      locale: 'en',
      provider: 'claude',
      workspace: 'git',
      skills: []
    })
    state = next.state
    return next
  }
  const decide = (input) => send({ kind: 'tool', id: 'decide', input })
  send({ kind: 'settled', outcome: 'success', changed: false })
  assert.equal(send({ kind: 'action', id: 'pause', values: {} }).policy, 'paused')
  assert.equal(send({ kind: 'resume' }).policy, 'restricted')
  assert.deepEqual(decide([saved]).state.decisions, [saved])
  assert.throws(() => decide([saved, { ...saved, id: 'other' }]), /4096/)
})

test('review points identify a version, screen, state and component after resume', async () => {
  const { step, action, tool, send } = await create()
  const screen = {
    id: 'list',
    title: 'Saved',
    purpose: 'Show files',
    states: ['default', 'empty'],
    elements: [{ pin: 'save', label: 'Save', component: null }]
  }
  await assert.rejects(
    tool('inventory', { ui_layer: true, screens: [screen, screen] }),
    /Duplicate/
  )
  await tool('inventory', { ui_layer: true, screens: [screen] })
  await tool('mock', '<button data-pin="save">Save</button>')
  const review = await step('mock-review', { version: 1 })
  assert.match(review.view.blocks.find((b) => b.id === 'overview').body, /Component gaps/)
  await action('comment.mock', {
    screen: 'list',
    variant: 'empty',
    element: 'save',
    position: '4,29',
    'note.mock': 'Move up'
  })
  const resumed = await send({ kind: 'resume' })
  assert.equal(resumed.state.threads[0].block, 'mock:v1/list/empty/save/x4-y29')
})

test('a pending step survives ordinary messages, a provider failure and a resume without a UI library', async () => {
  const { step, action, tool, send } = await create()
  const screen = {
    id: 'editor',
    title: 'Edit',
    purpose: 'Edit a note',
    states: ['default'],
    elements: [{ pin: 'note.save_1', label: 'Save', component: null }]
  }
  await tool('inventory', { ui_layer: false, screens: [screen], changed: ['note.save_1'] })
  await tool('mock', '<button>Save</button>')
  const open = await step('mock-review', { version: 1 })
  assert.doesNotMatch(open.view.blocks.find((b) => b.id === 'overview').body, /Component gaps/)
  for (const outcome of ['success', 'success', 'failed']) {
    const settled = await send({ kind: 'settled', outcome, changed: false })
    assert.equal(settled.policy, outcome === 'failed' ? 'paused' : 'restricted')
    assert.deepEqual(settled.state.open, open.state.open)
    assert.deepEqual(settled.effects, [])
  }
  const resumed = await send({ kind: 'resume' })
  assert.deepEqual(resumed.state.open, open.state.open)
  assert.match(resumed.effects.at(-1).text, /Use small batches/)
  const done = await action('skip')
  assert.equal(done.view.stepId, null)
  assert.ok(done.view.blocks.find((b) => b.id === open.view.stepId).collapsed)
})

const html = '<div class="card"><b>All</b></div>'
for (const [name, kind, fields] of [
  [
    'preview',
    'questions',
    {
      questions: [
        {
          ...question,
          options: ['all', 'visible', 'some', 'none'].map((id) => ({
            id,
            label: `Export ${id}`,
            preview_html: html.repeat(300)
          }))
        }
      ]
    }
  ],
  [
    'spec review',
    'spec-review',
    {
      format: 'markdown',
      sections: Array.from({ length: 11 }, (_, i) => ({
        id: `part-${i}`,
        title: `Part ${i}`,
        body_md: 'Export <columns> as "csv".\n'.repeat(250)
      }))
    }
  ]
]) {
  test(`a paused brainstorm resumes within the turn limit with a large ${name} step open`, async () => {
    const { step, action, tool, send } = await create()
    await step('questions', { questions: [{ ...question, id: 'format' }] })
    await action('submit', { 'q.format': 'all' })
    await tool('spec', '# Export')
    const posted = await step(kind, fields)
    await action('pause')
    const resumed = await send({ kind: 'resume' })
    const { text } = resumed.effects.at(-1)
    assert.ok(text.length <= 65536, `${text.length} characters`)
    const { shortened, snapshot } = JSON.parse(text.split('\n')[1]).payload
    assert.match(shortened, /too long/)
    assert.equal(snapshot.openStepId, posted.view.stepId)
    assert.deepEqual(snapshot.decisions, posted.state.decisions)
    const outline = (s) =>
      (s.questions?.[0].options ?? s.sections).map((item) => [item.id, item.label ?? item.title])
    assert.deepEqual(outline(snapshot.step), outline(fields))
    assert.deepEqual(resumed.state.open, posted.state.open)
  })
}

test('a resume keeps a snapshot that fits whole and keeps decision values when only their notes are long', async () => {
  const { step, action, tool, send } = await create()
  const posted = await step('questions', { questions: [{ ...question, content_html: html }] })
  const resume = async () => {
    await action('pause')
    const { text } = (await send({ kind: 'resume' })).effects.at(-1)
    return { length: text.length, ...JSON.parse(text.split('\n')[1]).payload }
  }
  const whole = await resume()
  assert.equal(whole.shortened, undefined)
  assert.deepEqual(whole.snapshot.step, posted.state.open.step)
  const decisions = Array.from({ length: 96 }, (_, i) => ({
    id: `choice-${i}`,
    stage: 'questions',
    area: 'Export',
    label: `Choice ${i}`,
    value: `Value ${i}`,
    status: 'confirmed',
    note: 'x'.repeat(4096)
  }))
  await tool('decide', decisions)
  const cut = await resume()
  assert.ok(cut.length <= 65536)
  assert.equal(cut.snapshot.step.questions[0].prompt, question.prompt)
  assert.deepEqual(
    cut.snapshot.decisions.map((d) => [d.id, d.value]),
    decisions.map((d) => [d.id, d.value])
  )
})

test('new batches ask choices first and keep the order within both groups', async () => {
  const { tool } = await create()
  const input = fixture.probe.input
  const result = await tool('step', {
    ...input,
    questions: [...input.questions, { id: 'notes', prompt: 'Other notes?', type: 'text' }, question]
  })
  assert.deepEqual(
    result.state.open.step.questions.map((q) => q.id),
    ['destination', 'scope', 'title', 'notes']
  )
  const first = result.view.blocks.find((b) => b.id === fixture.nextFirst)
  assert.equal(first.layout, fixture.nextLayout)
  assert.equal(
    result.view.blocks.find((b) => b.id === 'response').actions[0].label,
    fixture.nextLabel
  )
  assert.ok(result.instructions.text.includes(fixture.nextInstruction))
})

test('an older Quirky says it has no code paths and the brainstorm goes on unchanged', async () => {
  const { tool, step } = await create()
  const card = await step('questions', { questions: [question] })
  const answer = await tool('code-path', { ask: 'trace_flow', start: { path: 'src/a.ts' } })
  assert.equal(answer.result.status, 'unavailable')
  assert.equal(answer.result.reason, 'host_unsupported')
  assert.deepEqual(answer.state, card.state)
  assert.deepEqual(answer.view, card.view)
  assert.deepEqual(answer.effects, [])
})

test('an existing pending batch retains its order and action through an update until answered', () => {
  const step = fixture.probe.input
  const input = {
    version: 1,
    schemaVersion: 1,
    operationId: 'restore',
    revision: 2,
    state: { v: 1, idea: 'Export', open: { key: 'step-2', step } },
    event: { kind: 'settled', outcome: 'success', changed: false },
    preferences: {},
    locale: 'en',
    provider: 'claude',
    workspace: 'git',
    skills: []
  }
  const pending = transition(input)
  assert.deepEqual(
    pending.view.blocks.filter((b) => b.id.startsWith('question-')).map((b) => b.id),
    ['question-title', 'question-destination']
  )
  assert.equal(pending.view.blocks.find((b) => b.id === 'question-destination').layout, 'stack')
  assert.equal(
    pending.view.blocks.find((b) => b.id === 'response').actions[0].label,
    fixture.submitLabel
  )
  const answered = transition({
    ...input,
    operationId: 'answer',
    revision: 3,
    state: pending.state,
    event: { kind: 'action', id: 'submit', values: { 'q.title': 'Report', 'q.destination': 'all' } }
  })
  assert.equal(answered.effects.length, 1)
  assert.equal(answered.view.stepId, null)
  assert.deepEqual(
    answered.state.decisions.map((d) => d.value),
    ['Report', 'Downloads']
  )
})

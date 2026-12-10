import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { StructuredAgentSessionBrainstorms } from './brainstorm-host-model'
import {
  APPROACHES,
  EDIT_CARD,
  HAND_OFF,
  IDEA,
  QUESTIONS,
  QUESTIONS_ANSWER,
  SESSION,
  SLUG,
  cleanupHarnesses,
  harness
} from './brainstorm-host-model.test-support'

afterEach(cleanupHarnesses)

const DONE = { v: 1, kind: 'done', stage: 'hand-off', title: 'Done', message_md: 'All set' }

describe('start', () => {
  it('creates the session folder, a read-only state at context, and sends one start turn', async () => {
    const h = await harness({ quirk: true })

    const started = await h.model.start(SESSION, { idea: IDEA, instructions: 'Ask about mobile.' })
    await h.model.idle()

    expect(started).toEqual({
      ok: true,
      brainstormId: '00000001-0000-4000-8000-000000000000',
      slug: SLUG
    })
    expect(JSON.parse(await readFile(join(h.folder, 'session.json'), 'utf8'))).toMatchObject({
      chatSessionId: SESSION,
      idea: IDEA
    })
    expect(h.stateItem()).toMatchObject({
      stage: 'context',
      readOnly: true,
      done: false,
      workspaceKind: 'git',
      agentHasQuirk: true,
      title: IDEA,
      slug: SLUG
    })
    expect(JSON.parse(await readFile(join(h.folder, 'state.json'), 'utf8'))).toMatchObject({
      readOnly: true
    })
    expect(h.sent).toHaveLength(1)
    expect(h.events()).toMatchObject([
      {
        kind: 'brainstorm-start',
        payload: {
          idea: IDEA,
          instructions: 'Ask about mobile.',
          directive: 'Follow the quirky-brainstorm skill'
        }
      }
    ])
  })

  it('refuses a second brainstorm in the chat while one has not finished', async () => {
    const h = await harness()
    await h.begin()

    expect(await h.model.start(SESSION, { idea: 'another', instructions: '' })).toEqual({
      ok: false,
      reason: 'already-active'
    })
    expect(h.sent).toHaveLength(1)
  })

  it('answers a retried start with the brainstorm it began, and refuses a new one', async () => {
    const h = await harness()
    const first = await h.model.start(SESSION, {
      idea: IDEA,
      instructions: '',
      operationId: 'op-1'
    })
    await h.model.idle()

    const staleFence = (): void => {
      throw new Error('stale fence')
    }
    // the retry carries the fence from before the start moved it
    expect(
      await h.model.start(SESSION, {
        idea: IDEA,
        instructions: '',
        operationId: 'op-1',
        admit: staleFence
      })
    ).toEqual(first)
    expect(
      await h.model.start(SESSION, { idea: IDEA, instructions: '', operationId: 'op-2' })
    ).toEqual({ ok: false, reason: 'already-active' })
    expect(h.events('brainstorm-start')).toHaveLength(1)
  })

  it('lets only one of two concurrent starts in a chat through', async () => {
    const h = await harness()

    const results = await Promise.all([
      h.model.start(SESSION, { idea: 'first idea', instructions: '' }),
      h.model.start(SESSION, { idea: 'second idea', instructions: '' })
    ])
    await h.model.idle()

    expect(results.filter((each) => each.ok)).toHaveLength(1)
    expect(results.filter((each) => !each.ok)).toEqual([{ ok: false, reason: 'already-active' }])
    expect(h.events('brainstorm-start')).toHaveLength(1)
    expect(await readdir(join(h.workspace, '.quirky', 'brainstorms'))).toHaveLength(1)
  })

  it('refuses a chat that has no workspace', async () => {
    const h = await harness()

    expect(await h.model.start('unknown_chat', { idea: IDEA, instructions: '' })).toEqual({
      ok: false,
      reason: 'no-workspace'
    })
  })

  it('reports an unwritable folder instead of starting', async () => {
    const h = await harness()
    const notAFolder = join(h.root, 'a-file')
    await writeFile(notAFolder, 'x')
    const model = new StructuredAgentSessionBrainstorms({
      ...h.deps,
      workspace: async () => ({
        path: notAFolder,
        kind: 'folder',
        agent: 'codex',
        workspaceId: 'repo::workspace'
      })
    })

    expect(await model.start(SESSION, { idea: IDEA, instructions: '' })).toEqual({
      ok: false,
      reason: 'unwritable'
    })
    expect(h.sent).toHaveLength(0)
  })

  it('switches a Claude chat to Ask and records the mode it had, for hand-off to restore', async () => {
    const h = await harness({ mode: 'accept-edits' })
    await h.begin()

    expect(h.permissionModes.set).toHaveBeenCalledWith(SESSION, 'ask')
    expect(JSON.parse(await readFile(join(h.folder, 'session.json'), 'utf8'))).toMatchObject({
      priorPermissionMode: 'accept-edits'
    })
  })

  it('leaves a chat already in Ask, and an agent whose gate does not need Ask, alone', async () => {
    const asking = await harness({ mode: 'ask' })
    await asking.begin()
    const codex = await harness({ agent: 'codex', mode: 'full-access' })
    await codex.begin()

    expect(asking.permissionModes.set).not.toHaveBeenCalled()
    expect(codex.permissionModes.set).not.toHaveBeenCalled()
  })

  it('marks the brainstorm stalled when the host refuses the first turn', async () => {
    const h = await harness({ refuseSends: true })
    await h.begin()

    expect(h.stateItem().stalled).toBe(true)
    expect(h.logger.warn).toHaveBeenCalled()
  })
})

describe('postStep', () => {
  it('refuses a chat with no brainstorm', async () => {
    const h = await harness()

    expect(await h.model.postStep(SESSION, QUESTIONS)).toEqual({
      ok: false,
      reason: 'no-brainstorm'
    })
  })

  it('refuses an invalid step with its field, shows the owner nothing and queues no turn', async () => {
    const h = await harness()
    await h.begin()

    const refused = await h.model.postStep(SESSION, { ...QUESTIONS, questions: [] })

    expect(refused).toMatchObject({ ok: false, reason: 'invalid-step', field: 'questions' })
    expect(
      [...h.journalFor(SESSION).items.values()].some((held) => held.body.kind === 'brainstorm-step')
    ).toBe(false)
    expect(h.sent).toHaveLength(1)
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('invalid'),
      expect.objectContaining({ field: 'questions' })
    )
  })

  it('opens a step on the next four-digit id without sending the agent a turn', async () => {
    const h = await harness()
    await h.begin()

    const first = await h.post(QUESTIONS)
    await h.model.ownerAction(SESSION, { kind: 'submit', stepId: first, answer: QUESTIONS_ANSWER })
    const second = await h.post(APPROACHES)

    expect([first, second]).toEqual(['0001', '0002'])
    expect(h.stepItem('0001')).toMatchObject({ state: 'answered' })
    expect(h.stepItem('0002')).toMatchObject({ state: 'open' })
    expect(h.stateItem().stage).toBe('approaches')
    expect(
      JSON.parse(await readFile(join(h.folder, 'steps', '0002-approaches.json'), 'utf8'))
    ).toMatchObject({
      stepId: '0002',
      state: 'open'
    })
    await h.model.idle()
    expect(h.events('submit')).toHaveLength(1)
  })

  it('refuses a second step while one is open, but opens an edit card beside it, once', async () => {
    const h = await harness()
    await h.begin()
    await h.post(QUESTIONS)

    expect(await h.model.postStep(SESSION, APPROACHES)).toEqual({
      ok: false,
      reason: 'step-open'
    })
    expect(await h.model.postStep(SESSION, EDIT_CARD)).toEqual({ ok: true, stepId: '0002' })
    expect(await h.model.postStep(SESSION, EDIT_CARD)).toEqual({
      ok: false,
      reason: 'step-open'
    })
    expect(h.stepItem('0001').state).toBe('open')
  })

  it('shows the UX review on the rail only once there is a mock to review', async () => {
    const h = await harness()
    await h.begin()
    expect(h.stateItem().stages).not.toContain('ux-review')

    await h.post({ v: 1, kind: 'mock-review', stage: 'ux-review', title: 'Review', version: 1 })

    expect(h.stateItem().stages).toContain('ux-review')
  })

  it('refreshes whether quirk is installed when the hand-off step opens', async () => {
    const h = await harness({ quirk: false })
    await h.begin()
    h.hasQuirkSkills.mockResolvedValue(true)

    await h.post(HAND_OFF)

    expect(h.stateItem()).toMatchObject({ agentHasQuirk: true, stage: 'hand-off' })
  })

  it('refuses the done step until the brainstorm has been handed off', async () => {
    const h = await harness()
    await h.begin()

    const refused = await h.model.postStep(SESSION, DONE)

    expect(refused).toEqual({
      ok: false,
      reason: 'invalid-step',
      error: 'post the hand-off step first',
      field: 'kind'
    })
    expect(h.stateItem()).toMatchObject({ done: false, readOnly: true })
    expect(await h.model.postStep(SESSION, QUESTIONS)).toMatchObject({ ok: true })
  })

  it('ends the brainstorm when the agent posts the done step after a hand-off', async () => {
    const h = await harness()
    await h.begin()
    const statePath = join(h.folder, 'state.json')
    const stored: unknown = JSON.parse(await readFile(statePath, 'utf8'))
    await writeFile(
      statePath,
      JSON.stringify({ ...Object(stored), handedOff: { where: 'here', sessionId: SESSION } })
    )
    const reloaded = new StructuredAgentSessionBrainstorms(h.deps)

    const posted = await reloaded.postStep(SESSION, DONE)

    expect(posted).toMatchObject({ ok: true })
    expect(h.stateItem()).toMatchObject({ done: true, handedOff: { where: 'here' } })
    expect(await reloaded.postStep(SESSION, QUESTIONS)).toEqual({
      ok: false,
      reason: 'no-brainstorm'
    })
  })
})

describe('ownerAction submit', () => {
  it('records the answer, settles the decisions and queues exactly one submit turn', async () => {
    const h = await harness()
    await h.begin()
    const stepId = await h.post(QUESTIONS)

    const result = await h.model.ownerAction(SESSION, {
      kind: 'submit',
      stepId,
      answer: QUESTIONS_ANSWER
    })
    await h.model.idle()

    expect(result).toEqual({ ok: true })
    expect(h.stepItem(stepId)).toMatchObject({
      state: 'answered',
      answer: QUESTIONS_ANSWER,
      answeredAt: '2026-11-30T12:00:00.000Z'
    })
    expect(h.stateItem().decisions).toEqual([
      {
        id: 'columns',
        stage: 'questions',
        area: 'Columns',
        label: 'Which columns?',
        value: 'Visible columns',
        status: 'confirmed'
      },
      {
        id: 'filename',
        stage: 'questions',
        area: 'filename',
        label: 'Filename?',
        value: '',
        status: 'open'
      },
      {
        id: 'empty',
        stage: 'questions',
        area: 'empty',
        label: 'Empty runs?',
        value: 'Disabled',
        status: 'confirmed'
      }
    ])
    expect(h.events('submit')).toMatchObject([
      { kind: 'submit', stepId, payload: { answer: QUESTIONS_ANSWER } }
    ])
    expect(h.sent).toHaveLength(2)
  })

  it('refuses a submit for a step that is no longer open, a mismatched answer, and an edit card', async () => {
    const h = await harness()
    await h.begin()
    const stepId = await h.post(QUESTIONS)
    const edit = await h.post(EDIT_CARD)

    expect(
      await h.model.ownerAction(SESSION, {
        kind: 'submit',
        stepId,
        answer: { kind: 'approaches', pick: 'client' }
      })
    ).toEqual({ ok: false, reason: 'stale-step' })
    expect(
      await h.model.ownerAction(SESSION, {
        kind: 'submit',
        stepId: '0099',
        answer: QUESTIONS_ANSWER
      })
    ).toEqual({ ok: false, reason: 'stale-step' })
    expect(
      await h.model.ownerAction(SESSION, {
        kind: 'submit',
        stepId: edit,
        answer: { kind: 'edit-card' }
      })
    ).toEqual({ ok: false, reason: 'not-open' })
    await h.model.ownerAction(SESSION, { kind: 'submit', stepId, answer: QUESTIONS_ANSWER })
    expect(
      await h.model.ownerAction(SESSION, { kind: 'submit', stepId, answer: QUESTIONS_ANSWER })
    ).toEqual({ ok: false, reason: 'stale-step' })
    await h.model.idle()
    expect(h.events('submit')).toHaveLength(1)
  })

  it('records the picked approach as a decision', async () => {
    const h = await harness()
    await h.begin()
    const stepId = await h.post(APPROACHES)

    await h.model.ownerAction(SESSION, {
      kind: 'submit',
      stepId,
      answer: { kind: 'approaches', pick: 'client', comment: 'fine' }
    })

    expect(h.stateItem().decisions).toMatchObject([
      { id: 'approach', value: 'Client-side', status: 'confirmed' }
    ])
  })

  it('refuses every action for a chat with no brainstorm', async () => {
    const h = await harness()

    expect(await h.model.ownerAction(SESSION, { kind: 'remind' })).toEqual({
      ok: false,
      reason: 'no-brainstorm'
    })
  })
})

describe('ownerAction draft, comment and change', () => {
  it('keeps a draft for an open step and never sends a turn for it', async () => {
    const h = await harness()
    await h.begin()
    const stepId = await h.post(QUESTIONS)

    const saved = await h.model.ownerAction(SESSION, {
      kind: 'draft',
      stepId,
      draft: { columns: ['all'] }
    })
    await h.model.idle()

    expect(saved).toEqual({ ok: true })
    expect(await h.model.readDraft(SESSION, stepId)).toEqual({ draft: { columns: ['all'] } })
    expect(h.sent).toHaveLength(1)
    await h.model.ownerAction(SESSION, { kind: 'submit', stepId, answer: QUESTIONS_ANSWER })
    expect(
      await h.model.ownerAction(SESSION, { kind: 'draft', stepId, draft: { late: true } })
    ).toEqual({ ok: false, reason: 'stale-step' })
  })

  it('pins a comment to a block as a thread and queues one comment turn each', async () => {
    const h = await harness()
    await h.begin()
    const stepId = await h.post(QUESTIONS)
    const blockId = `step:${stepId}:columns`

    const first = await h.model.ownerAction(SESSION, { kind: 'comment', blockId, text: 'Why?' })
    if (!first.ok || !first.threadId) {
      throw new Error('comment refused')
    }
    await h.model.ownerAction(SESSION, {
      kind: 'comment',
      blockId,
      threadId: first.threadId,
      text: 'And headers?'
    })
    await h.model.idle()

    expect(h.stateItem().threads).toEqual([
      {
        id: first.threadId,
        blockId,
        stepId,
        messages: [
          { from: 'owner', text: 'Why?', at: '2026-11-30T12:00:00.000Z' },
          { from: 'owner', text: 'And headers?', at: '2026-11-30T12:00:00.000Z' }
        ]
      }
    ])
    expect(h.events('comment')).toMatchObject([
      { payload: { blockId, threadId: first.threadId, text: 'Why?' } },
      { payload: { blockId, threadId: first.threadId, text: 'And headers?' } }
    ])
  })

  it('lets the agent reply in a thread and mark it addressed, and refuses an unknown thread', async () => {
    const h = await harness()
    await h.begin()
    const stepId = await h.post(QUESTIONS)
    const commented = await h.model.ownerAction(SESSION, {
      kind: 'comment',
      blockId: `step:${stepId}:columns`,
      text: 'Why?'
    })
    const threadId = commented.ok ? (commented.threadId ?? '') : ''

    expect(
      await h.model.reply(SESSION, { threadId, text: 'Because.', resolve: 'addressed' })
    ).toEqual({ ok: true })
    expect(await h.model.reply(SESSION, { threadId: 'nope', text: 'x' })).toEqual({
      ok: false,
      reason: 'not-open'
    })

    expect(h.stateItem().threads[0]).toMatchObject({
      resolution: 'addressed',
      messages: [{ from: 'owner' }, { from: 'agent', text: 'Because.' }]
    })
  })

  it('turns a change into one edit-request turn and refuses a decision that does not exist', async () => {
    const h = await harness()
    await h.begin()
    const stepId = await h.post(QUESTIONS)
    await h.model.ownerAction(SESSION, { kind: 'submit', stepId, answer: QUESTIONS_ANSWER })

    expect(
      await h.model.ownerAction(SESSION, {
        kind: 'change',
        decisionId: 'columns',
        to: 'Every field',
        note: 'export all'
      })
    ).toEqual({ ok: true })
    expect(await h.model.ownerAction(SESSION, { kind: 'change', decisionId: 'ghost' })).toEqual({
      ok: false,
      reason: 'not-open'
    })
    await h.model.idle()

    expect(h.events('edit-request')).toMatchObject([
      { payload: { decisionId: 'columns', to: 'Every field', note: 'export all' } }
    ])
  })
})

describe('ownerAction confirm-edit', () => {
  async function withDecisionsAndEditCard() {
    const h = await harness()
    await h.begin()
    const questions = await h.post(QUESTIONS)
    await h.model.ownerAction(SESSION, {
      kind: 'submit',
      stepId: questions,
      answer: QUESTIONS_ANSWER
    })
    const approaches = await h.post(APPROACHES)
    await h.model.ownerAction(SESSION, {
      kind: 'submit',
      stepId: approaches,
      answer: { kind: 'approaches', pick: 'client' }
    })
    const edit = await h.post(EDIT_CARD)
    return { h, edit, approaches }
  }

  it('applies a confirmed change and redoes only the steps the card lists', async () => {
    const { h, edit, approaches } = await withDecisionsAndEditCard()

    expect(
      await h.model.ownerAction(SESSION, {
        kind: 'confirm-edit',
        stepId: edit,
        decision: 'confirm'
      })
    ).toEqual({ ok: true })
    await h.model.idle()

    expect(h.stateItem().decisions.find((each) => each.id === 'columns')).toMatchObject({
      value: 'Every field',
      status: 'confirmed'
    })
    expect(h.stepItem(approaches).state).toBe('superseded')
    expect(h.stepItem('0001').state).toBe('answered')
    expect(h.stateItem().decisions.find((each) => each.id === 'approach')).toMatchObject({
      status: 'open'
    })
    expect(h.stateItem().decisions.find((each) => each.id === 'empty')).toMatchObject({
      status: 'confirmed'
    })
    expect(h.stepItem(edit)).toMatchObject({ state: 'answered', answer: { kind: 'edit-card' } })
    expect(h.events('edit-decision')).toMatchObject([
      { stepId: edit, payload: { decision: 'confirm' } }
    ])
  })

  it('changes nothing on cancel, and leaves the interrupted step open', async () => {
    const { h, edit, approaches } = await withDecisionsAndEditCard()

    await h.model.ownerAction(SESSION, { kind: 'confirm-edit', stepId: edit, decision: 'cancel' })
    await h.model.idle()
    expect(h.stateItem().decisions.find((each) => each.id === 'approach')).toMatchObject({
      status: 'confirmed'
    })

    expect(h.stateItem().decisions.find((each) => each.id === 'columns')).toMatchObject({
      value: 'Visible columns'
    })
    expect(h.stepItem(approaches).state).toBe('answered')
    expect(h.events('edit-decision')).toMatchObject([{ payload: { decision: 'cancel' } }])
  })

  it('refuses a confirmation for a step that is not an open edit card', async () => {
    const { h, approaches } = await withDecisionsAndEditCard()

    expect(
      await h.model.ownerAction(SESSION, {
        kind: 'confirm-edit',
        stepId: approaches,
        decision: 'confirm'
      })
    ).toEqual({ ok: false, reason: 'stale-step' })
  })
})

describe('decide on a confirmed decision', () => {
  async function withConfirmedColumns() {
    const h = await harness()
    await h.begin()
    const questions = await h.post(QUESTIONS)
    await h.model.ownerAction(SESSION, {
      kind: 'submit',
      stepId: questions,
      answer: QUESTIONS_ANSWER
    })
    const columns = h.stateItem().decisions.find((each) => each.id === 'columns')
    if (!columns) {
      throw new Error('columns was not settled')
    }
    return { h, columns }
  }

  it('refuses a changed value or status without an owner-confirmed edit card', async () => {
    const { h, columns } = await withConfirmedColumns()

    expect(await h.model.decide(SESSION, [{ ...columns, value: 'Every field' }])).toEqual({
      ok: false,
      reason: 'decision-confirmed',
      decisionIds: ['columns']
    })
    expect(await h.model.decide(SESSION, [{ ...columns, status: 'assumed' }])).toMatchObject({
      ok: false,
      reason: 'decision-confirmed'
    })
    expect(h.stateItem().decisions.find((each) => each.id === 'columns')).toEqual(columns)
  })

  it('refuses the whole batch, so a new decision beside a locked one is not recorded either', async () => {
    const { h, columns } = await withConfirmedColumns()
    const fresh = { ...columns, id: 'scope', value: 'CSV only', status: 'assumed' as const }

    await h.model.decide(SESSION, [{ ...columns, value: 'Every field' }, fresh])

    expect(h.stateItem().decisions.some((each) => each.id === 'scope')).toBe(false)
  })

  it('still accepts new decisions, unchanged confirmed ones and changes to assumed or open ones', async () => {
    const { h, columns } = await withConfirmedColumns()
    const assumed = { ...columns, id: 'scope', value: 'CSV only', status: 'assumed' as const }
    const filename = h.stateItem().decisions.find((each) => each.id === 'filename')
    if (!filename) {
      throw new Error('filename was not recorded')
    }

    await h.model.decide(SESSION, [assumed])
    const result = await h.model.decide(SESSION, [
      columns,
      { ...assumed, value: 'CSV and JSON' },
      { ...filename, value: 'export.csv', status: 'confirmed' }
    ])

    expect(result).toEqual({ ok: true, count: 3 })
    expect(h.stateItem().decisions.find((each) => each.id === 'scope')?.value).toBe('CSV and JSON')
    expect(h.stateItem().decisions.find((each) => each.id === 'filename')).toMatchObject({
      value: 'export.csv',
      status: 'confirmed'
    })
  })

  it('holds the card value after confirm, accepts it restated, and refuses any other value', async () => {
    const { h, columns } = await withConfirmedColumns()
    const edit = await h.post(EDIT_CARD)
    await h.model.ownerAction(SESSION, { kind: 'confirm-edit', stepId: edit, decision: 'confirm' })
    const applied = h.stateItem().decisions.find((each) => each.id === 'columns')
    expect(applied).toMatchObject({ value: 'Every field', status: 'confirmed' })

    expect(await h.model.decide(SESSION, [{ ...columns, value: 'Every field' }])).toEqual({
      ok: true,
      count: 1
    })
    expect(await h.model.decide(SESSION, [{ ...columns, value: 'Something else' }])).toEqual({
      ok: false,
      reason: 'decision-confirmed',
      decisionIds: ['columns']
    })
    expect(h.stateItem().decisions.find((each) => each.id === 'columns')).toMatchObject({
      value: 'Every field',
      status: 'confirmed'
    })
  })

  it('does not treat a cancelled edit card as approval', async () => {
    const { h, columns } = await withConfirmedColumns()
    const edit = await h.post(EDIT_CARD)
    await h.model.ownerAction(SESSION, { kind: 'confirm-edit', stepId: edit, decision: 'cancel' })

    expect(await h.model.decide(SESSION, [{ ...columns, value: 'Every field' }])).toMatchObject({
      ok: false,
      reason: 'decision-confirmed'
    })
  })
})

describe('the status line and what the agent registers', () => {
  it('shows, updates and clears the live status line, and keeps the stage and research', async () => {
    const h = await harness()
    await h.begin()

    await h.model.status(SESSION, {
      text: 'Reading the code',
      stage: 'gray-areas',
      interruptible: true,
      research: 'ran'
    })
    expect(h.stateItem()).toMatchObject({
      stage: 'gray-areas',
      research: 'ran',
      status: {
        text: 'Reading the code',
        stage: 'gray-areas',
        interruptible: true,
        startedAt: '2026-11-30T12:00:00.000Z'
      }
    })

    await h.model.status(SESSION, { progress: '2 of 5' })
    expect(h.stateItem().status).toMatchObject({ text: 'Reading the code', progress: '2 of 5' })

    await h.model.status(SESSION, { clear: true })
    expect(h.stateItem().status).toBeUndefined()
    expect(h.stateItem().stage).toBe('gray-areas')
  })

  it('upserts decisions by id', async () => {
    const h = await harness()
    await h.begin()
    const decision = {
      id: 'scope',
      stage: 'gray-areas' as const,
      area: 'Scope',
      label: 'Scope',
      value: 'CSV only',
      status: 'assumed' as const
    }

    await h.model.decide(SESSION, [decision])
    const second = await h.model.decide(SESSION, [{ ...decision, value: 'CSV and JSON' }])

    expect(second).toEqual({ ok: true, count: 1 })
    expect(h.stateItem().decisions).toEqual([{ ...decision, value: 'CSV and JSON' }])
  })

  it('registers a mock version with its counts and reads it back', async () => {
    const h = await harness()
    await h.begin()

    const registered = await h.model.mock(SESSION, {
      html: '<p>mock</p>',
      version: 1,
      screens: { screens: [{ id: 'home', states: ['a', 'b'], gaps: ['x'] }, { id: 'list' }] }
    })

    expect(registered).toEqual({ ok: true, version: 1 })
    expect(h.stateItem().mocks).toEqual([{ version: 1, screens: 2, states: 2, gaps: 1 }])
    expect(h.stateItem().stages).toContain('ux-review')
    expect(await h.model.readMock(SESSION, 1)).toMatchObject({ html: '<p>mock</p>' })
    expect(await h.model.readMock(SESSION, 2)).toBeNull()
  })

  it('writes the spec into the session folder and records where', async () => {
    const h = await harness()
    await h.begin()

    const written = await h.model.spec(SESSION, '# The spec')

    expect(written).toEqual({ ok: true, path: join(h.folder, 'logic.md') })
    expect(h.stateItem().specPath).toBe(join(h.folder, 'logic.md'))
    expect(await h.model.readSpec(SESSION)).toEqual({
      markdown: '# The spec',
      path: join(h.folder, 'logic.md')
    })
  })

  it('refuses the agent calls for a chat with no brainstorm', async () => {
    const h = await harness()

    for (const result of [
      await h.model.status(SESSION, { text: 'x' }),
      await h.model.decide(SESSION, []),
      await h.model.mock(SESSION, { html: '', version: 1, screens: [] }),
      await h.model.spec(SESSION, '')
    ]) {
      expect(result).toEqual({ ok: false, reason: 'no-brainstorm' })
    }
  })

  it('reads a file the agent wrote in its scratch folder and refuses one outside it', async () => {
    const h = await harness()
    await h.begin()
    await mkdir(join(h.scratch, 'out'))
    await writeFile(join(h.scratch, 'out', 'a.json'), '{}')

    expect(await h.model.readScratch(SESSION, join(h.scratch, 'out', 'a.json'), 100)).toBe('{}')
    await expect(h.model.readScratch(SESSION, join(h.root, 'x'), 100)).rejects.toThrow()
  })
})

// Revisions of a view that asks for a decision, on the real host and journal: compare-and-write,
// replay by operation id, and what a restart, a damaged row or an answer leaves behind.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isAdmissibleAgentJournalItemBody } from '../../../../shared/agent-session-journal-schemas'
import type { AgentJournalVisualItem } from '../../../../shared/agent-session-journal-v1-items'
import { viewInteractionState } from '../../../../shared/view-spec/view-interaction-record'
import { EVERY_FIELD_VIEW } from '../../../../shared/view-spec/view-interaction.test-fixture'
import { viewReplyRefusal } from '../../../../shared/view-spec/view-reply-validation'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../../../shared/view-spec/view-spec-catalog-interaction'
import { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import {
  attach,
  hostTestState,
  replaceHostTestState,
  seedApproval
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-harness'
import { HOST_TEST_SESSION as SESSION } from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { visualIdentity } from '../../../native-chat/agent-session-wire/structured-agent-session-visuals'
import { openTestAgentSessionRecordStore } from '../../agent-session-record-store-test-harness'
import {
  journaledViews,
  openView,
  PASSIVE_VIEW_SPEC,
  readView,
  viewFailure,
  viewOperationId,
  writeView
} from './structured-agent-session-view-calls.test-fixture'

const DECISION = INTERACTIVE_VIEW_EXAMPLES.action
const OPEN_FOR_ANSWER = { status: 'available', answerable: true }

const titled = (title: string) => ({ ...DECISION, title })
const retitle = (value: string) => ({ ops: [{ op: 'replace', path: '/title', value }] })

beforeEach(async () => {
  setStructuredAgentSessionHost(hostTestState().host)
  await attach()
})

afterEach(() => setStructuredAgentSessionHost(null))

async function onlyView(): Promise<AgentJournalVisualItem> {
  const [view, ...others] = await journaledViews(hostTestState().host)
  if (!view || others.length > 0) {
    throw new Error(`expected one view, got ${view ? others.length + 1 : 0}`)
  }
  return view
}

/** Rewrites the only view's row as something other than `quirky view` left it. */
async function rewriteRow(change: (body: AgentJournalVisualItem) => unknown): Promise<void> {
  const { host, store } = hostTestState()
  const current = await onlyView()
  const written = change(current)
  if (!isAdmissibleAgentJournalItemBody(written)) {
    throw new Error('the journal would not keep this row')
  }
  const journal = await host.conversationJournal(SESSION)
  await journal.appendItem(visualIdentity(current.viewId), written, {
    fence: store.getRecord(SESSION)?.lease.runtimeFence ?? 0,
    turnScope: { kind: 'thread' }
  })
}

async function restartHost(): Promise<void> {
  const prior = hostTestState()
  await prior.host.flushAllStreamedEvents()
  const store = await openTestAgentSessionRecordStore(prior.root)
  const host = new StructuredAgentSessionHost({ ...prior.host.deps, store })
  replaceHostTestState({ store, host })
  setStructuredAgentSessionHost(host)
}

describe('revising a view that asks for a decision', () => {
  it('opens it available and hands its whole spec back', async () => {
    const opened = await writeView('open', { spec: DECISION })

    const { viewId, interaction } = await onlyView()
    expect(opened).toEqual({
      viewId,
      version: 1,
      closed: false,
      interaction: OPEN_FOR_ANSWER,
      replayed: false
    })
    expect(interaction).toEqual(DECISION.interaction)
    expect(await readView(viewId)).toEqual({
      viewId,
      version: 1,
      closed: false,
      interaction: OPEN_FOR_ANSWER,
      spec: DECISION
    })
  })

  it('refuses a title that turns a text field into a credential prompt', async () => {
    const error = await viewFailure(
      writeView('open', { spec: EVERY_FIELD_VIEW, title: 'Database password' })
    )

    expect(error.code).toBe('invalid-spec')
    expect(await journaledViews(hostTestState().host)).toEqual([])
  })

  it.each([
    ['update', { spec: titled('Late') }],
    ['patch', { patch: retitle('Late') }],
    ['close', {}]
  ] as const)('%s needs the version it is based on', async (verb, fields) => {
    const viewId = await openView(DECISION)

    const unguarded = await viewFailure(writeView(verb, { viewId, ...fields }))
    expect(await onlyView()).toMatchObject({ version: 1 })
    await writeView('update', { viewId, spec: titled('Newer'), expectedVersion: 1 })
    const newer = await onlyView()
    const stale = await viewFailure(writeView(verb, { viewId, ...fields, expectedVersion: 1 }))

    expect(unguarded).toMatchObject({ code: 'version-required', details: { version: 1 } })
    expect(stale).toMatchObject({
      code: 'stale-version',
      details: {
        viewId,
        version: 2,
        interaction: OPEN_FOR_ANSWER,
        nextSteps: [expect.stringContaining(`quirky view get --id ${viewId}`)]
      }
    })
    expect(await onlyView()).toEqual(newer)
  })

  it('logs which command was refused and why, and nothing the view or the change says', async () => {
    const viewId = await openView(DECISION)
    await viewFailure(writeView('patch', { viewId, patch: retitle('Late'), expectedVersion: 7 }))

    const refusals = hostTestState().log.entries.filter(
      ({ fields }) => fields.scope === 'view-publish'
    )
    expect(refusals.map(({ fields }) => fields)).toEqual([
      { scope: 'view-publish', method: 'agentSession.view.patch', reason: 'stale-version' }
    ])
  })

  it('lets one of two racing revisions of version 1 through', async () => {
    const viewId = await openView(DECISION)

    const settled = await Promise.allSettled(
      ['First', 'Second'].map((title) =>
        writeView('update', { viewId, spec: titled(title), expectedVersion: 1 })
      )
    )

    expect(settled).toEqual([
      { status: 'fulfilled', value: expect.objectContaining({ viewId, version: 2 }) },
      { status: 'rejected', reason: expect.objectContaining({ code: 'stale-version' }) }
    ])
    const view = await onlyView()
    expect(view.version).toBe(2)
    expect(JSON.parse(view.spec.head)).toMatchObject({ title: 'First' })
  })

  it('no longer takes an answer to a version it moved past', async () => {
    const viewId = await openView(DECISION)
    await writeView('patch', { viewId, patch: retitle('Newer'), expectedVersion: 1 })

    const state = viewInteractionState(await onlyView())

    expect(viewReplyRefusal(state, 1)).toBe('stale-version')
    expect(viewReplyRefusal(state, 2)).toBeUndefined()
  })

  it.each([
    ['drops the decision', { op: 'remove', path: '/interaction' }],
    ['supplies its own answer', { op: 'add', path: '/interaction/reply', value: {} }],
    [
      'picks a mode its controls do not fit',
      { op: 'replace', path: '/interaction/mode', value: 'form' }
    ]
  ])('leaves the row alone when a patch %s', async (_name, op) => {
    const viewId = await openView(DECISION)
    const before = await onlyView()

    const error = await viewFailure(
      writeView('patch', { viewId, patch: { ops: [op] }, expectedVersion: 1 })
    )

    expect(error.code).toBe('invalid-spec')
    expect(await onlyView()).toEqual(before)
  })

  it('freezes an answered view and never repeats the answer', async () => {
    const viewId = await openView(DECISION)
    await rewriteRow((body) => ({
      ...body,
      interaction: {
        ...body.interaction,
        reply: {
          viewVersion: 1,
          messageId: 'message-1',
          actionId: 'keep',
          actionLabel: 'Keep it as chosen',
          fields: []
        }
      }
    }))
    const answered = await onlyView()

    const failures = await Promise.all(
      [
        writeView('update', { viewId, spec: titled('Late'), expectedVersion: 1 }),
        writeView('patch', { viewId, patch: retitle('Late'), expectedVersion: 1 }),
        writeView('close', { viewId, expectedVersion: 1 })
      ].map(viewFailure)
    )
    const read = await readView(viewId)

    expect(failures.map((each) => each.code)).toEqual(['answered', 'answered', 'answered'])
    expect(await onlyView()).toEqual(answered)
    expect(read).toMatchObject({ interaction: { status: 'answered', answerable: false } })
    expect(JSON.stringify([read, failures.map((each) => each.details)])).not.toContain('as chosen')
  })
})

describe('retrying a view write by its operation id', () => {
  it('answers a repeated open from the first card, however far it has moved on', async () => {
    const operationId = viewOperationId()
    const opened = await writeView('open', { spec: DECISION }, { operationId })
    const { viewId } = await onlyView()
    await writeView('update', { viewId, spec: titled('Newer'), expectedVersion: 1 })

    const replayed = await writeView('open', { spec: DECISION }, { operationId })

    expect(replayed).toEqual({ ...Object(opened), replayed: true })
    expect(await onlyView()).toMatchObject({ viewId, version: 2 })
  })

  it.each(['open', 'update'] as const)(
    'writes once when an %s races its own retry',
    async (verb) => {
      const fields =
        verb === 'open'
          ? { spec: DECISION }
          : { viewId: await openView(DECISION), spec: titled('Newer'), expectedVersion: 1 }
      const operationId = viewOperationId()

      const answers = await Promise.all([
        writeView(verb, fields, { operationId }),
        writeView(verb, fields, { operationId })
      ])

      const { viewId, version } = await onlyView()
      expect(version).toBe(verb === 'open' ? 1 : 2)
      expect(answers).toEqual([
        expect.objectContaining({ viewId, version, replayed: false }),
        expect.objectContaining({ viewId, version, replayed: true })
      ])
    }
  )

  it('keeps the newest content and a waiting question when the older result arrives last', async () => {
    const viewId = await openView(DECISION)
    const approval = await seedApproval()
    const older = { viewId, spec: titled('Older'), expectedVersion: 1 }
    const operationId = viewOperationId()
    await writeView('update', older, { operationId })
    await writeView('update', { viewId, spec: titled('Latest'), expectedVersion: 2 })

    const late = await writeView('update', older, { operationId })

    expect(late).toMatchObject({ viewId, version: 2, replayed: true })
    const view = await onlyView()
    expect(view).toMatchObject({ viewId, version: 3 })
    expect(JSON.parse(view.spec.head)).toMatchObject({ title: 'Latest' })
    const { items } = await hostTestState().host.journalSnapshot(SESSION)
    expect(items.find((item) => item.itemId === approval.itemId)).toMatchObject({
      revision: approval.revision,
      body: { kind: 'approval', resolution: { state: 'pending' } }
    })
  })

  it('refuses an id reused for a different change', async () => {
    const operationId = viewOperationId()
    const viewId = await openView(DECISION, {}, operationId)
    const before = await onlyView()

    const reopened = await viewFailure(
      writeView('open', { spec: titled('Another') }, { operationId })
    )
    const updated = await viewFailure(
      writeView('update', { viewId, spec: DECISION, expectedVersion: 1 }, { operationId })
    )

    expect([reopened.code, updated.code]).toEqual(['operation-conflict', 'operation-conflict'])
    expect(await onlyView()).toEqual(before)
  })

  it('leaves the id of a refused write free to use again', async () => {
    const viewId = await openView(DECISION)
    const operationId = viewOperationId()
    const fields = { viewId, spec: titled('Second'), expectedVersion: 2 }
    expect((await viewFailure(writeView('update', fields, { operationId }))).code).toBe(
      'stale-version'
    )
    await writeView('update', { viewId, spec: titled('First'), expectedVersion: 1 })

    expect(await writeView('update', fields, { operationId })).toMatchObject({
      version: 3,
      replayed: false
    })
  })

  it('replays a close that found the view already closed', async () => {
    const viewId = await openView(DECISION)
    await writeView('close', { viewId, expectedVersion: 1 })
    const operationId = viewOperationId()
    const again = await writeView('close', { viewId }, { operationId })

    const replayed = await writeView('close', { viewId }, { operationId })

    expect(again).toMatchObject({
      ok: true,
      version: 2,
      closed: true,
      interaction: { status: 'closed', answerable: false },
      replayed: false
    })
    expect(replayed).toEqual({ ...Object(again), replayed: true })
  })
})

describe('views read back from the journal', () => {
  it('a restarted host revises the same row and still knows the operations it ran', async () => {
    const operationId = viewOperationId()
    const viewId = await openView(DECISION, { placement: 'pane' }, operationId)
    await restartHost()

    const replayed = await writeView('open', { spec: DECISION, placement: 'pane' }, { operationId })
    const patched = await writeView('patch', {
      viewId,
      patch: retitle('After'),
      expectedVersion: 1
    })

    expect(replayed).toMatchObject({ viewId, version: 1, replayed: true })
    expect(patched).toMatchObject({ viewId, version: 2, interaction: OPEN_FOR_ANSWER })
    expect(await onlyView()).toMatchObject({ viewId, version: 2, placement: 'pane' })
  })

  it.each([
    ['truncated', true, '{"title":"Pla'],
    ['corrupt', false, 'not json']
  ])(
    'refuses to read or patch %s content but still takes a whole new spec',
    async (_name, truncated, head) => {
      const viewId = await openView(PASSIVE_VIEW_SPEC)
      await rewriteRow((body) => ({ ...body, spec: { ...body.spec, head, truncated } }))
      const damaged = await onlyView()

      const failures = await Promise.all(
        [readView(viewId), writeView('patch', { viewId, patch: retitle('a') })].map(viewFailure)
      )

      expect(failures.map((each) => each.code)).toEqual(['spec-unavailable', 'spec-unavailable'])
      expect(failures[0]?.details).toMatchObject({ version: 1, nextSteps: [expect.any(String)] })
      expect(await onlyView()).toEqual(damaged)
      expect(await writeView('update', { viewId, spec: PASSIVE_VIEW_SPEC })).toMatchObject({
        version: 2
      })
    }
  )

  it("closes but never rewrites a newer build's interaction", async () => {
    const viewId = await openView(DECISION)
    await rewriteRow((body) => ({ ...body, interaction: { ...body.interaction, version: 2 } }))
    const newer = await onlyView()

    const updated = await viewFailure(
      writeView('update', { viewId, spec: DECISION, expectedVersion: 1 })
    )
    expect(updated.code).toBe('spec-unavailable')
    expect(await onlyView()).toEqual(newer)

    await writeView('close', { viewId, expectedVersion: 1 })
    expect(await onlyView()).toEqual({ ...newer, version: 2, closed: true })
  })
})

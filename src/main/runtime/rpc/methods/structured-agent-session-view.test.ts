import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUN_COST_VIEW } from '../../../../packages/plugin-sdk/resource-views-fixtures'
import { agentJournalItemKey } from '../../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session-journal-types'
import { resourceViewDefinition } from '../../../../shared/plugins/resource-view-definition'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../../../shared/view-spec/view-spec-catalog-interaction'
import { codexProviderHandle } from '../../../../shared/agent-session-provider-handle-encoding'
import { agentJournalTurnBody } from '../../../../shared/agent-session-turn-record'
import { resourceViewChatCards } from '../../../native-chat/agent-session-wire/resource-view-chat-card'
import {
  attach,
  attachParams,
  CALLER,
  hostTestState
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-harness'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { visualIdentity } from '../../../native-chat/agent-session-wire/structured-agent-session-visuals'
import {
  journaledViews,
  openView,
  PASSIVE_VIEW_SPEC as SPEC,
  readView,
  viewCallContext,
  viewFailure,
  writeView
} from './structured-agent-session-view-calls.test-fixture'

const retitle = (value: string) => ({ ops: [{ op: 'replace', path: '/title', value }] })

beforeEach(async () => {
  setStructuredAgentSessionHost(hostTestState().host)
  await attach()
})

afterEach(() => setStructuredAgentSessionHost(null))

const views = (sessionId?: string) => journaledViews(hostTestState().host, sessionId)

async function turnRow(state: 'running' | 'completed'): Promise<string> {
  const { host, store } = hostTestState()
  const identity = {
    provider: 'codex',
    threadId: HOST_TEST_THREAD,
    turnId: 'turn-1',
    ordinal: 900
  } as const
  await (
    await host.conversationJournal(SESSION)
  ).appendItem(
    identity,
    {
      kind: 'turn',
      turnId: 'turn-1',
      state,
      startedAt: 1,
      ...(state === 'running' ? {} : { completedAt: 2 })
    },
    {
      fence: store.getRecord(SESSION)?.lease.runtimeFence ?? 0,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
  return agentJournalItemKey(identity)
}

describe('agentSession.view.* for a view that asks for nothing', () => {
  it('open writes version 1 and says where the view stands', async () => {
    const opened = await writeView('open', { spec: SPEC, title: 'Plan', placement: 'pane' })

    expect(opened).toEqual({
      viewId: expect.any(String),
      version: 1,
      closed: false,
      interaction: null,
      replayed: false
    })
    const [body, ...others] = await views()
    expect(others).toEqual([])
    expect(body).toMatchObject({ version: 1, placement: 'pane', title: 'Plan' })
    expect(JSON.parse(body?.spec.head ?? '')).toEqual(SPEC)
  })

  it('update and patch need no version and keep the row, placement and turn it was opened in', async () => {
    const turnItemId = await turnRow('running')
    const viewId = await openView(SPEC)
    await turnRow('completed')

    const updated = await writeView('update', { viewId, spec: { ...SPEC, title: 'Plan 2' } })
    const patched = await writeView('patch', { viewId, patch: retitle('Plan 3') })

    expect(updated).toMatchObject({ viewId, version: 2, replayed: false })
    expect(patched).toMatchObject({ viewId, version: 3, replayed: false })
    expect(await readView(viewId)).toEqual({
      viewId,
      version: 3,
      closed: false,
      interaction: null,
      spec: { ...SPEC, title: 'Plan 3' }
    })
    expect(await views()).toEqual([expect.objectContaining({ viewId, placement: 'inline' })])
    const journal = await hostTestState().host.conversationJournal(SESSION)
    expect(journal.item(agentJournalItemKey(visualIdentity(viewId)))?.turnScope).toEqual({
      kind: 'turn',
      turnItemId
    })
  })

  it('holds a revision to a version the caller does name', async () => {
    const viewId = await openView(SPEC)
    await writeView('update', { viewId, spec: SPEC, expectedVersion: 1 })

    const stale = await viewFailure(writeView('close', { viewId, expectedVersion: 1 }))

    expect(stale.code).toBe('stale-version')
    expect(await views()).toEqual([expect.objectContaining({ version: 2 })])
    expect((await views())[0]).not.toHaveProperty('closed')
  })

  it('writes nothing for an invalid spec and lists only so many of its errors', async () => {
    const children = Array.from({ length: 60 }, () => ({ type: 'nope' }))
    const error = await viewFailure(
      writeView('open', { spec: { title: 'x', root: { type: 'stack', children } } })
    )

    expect(error.code).toBe('invalid-spec')
    expect(error.details?.errors).toHaveLength(21)
    expect(await views()).toEqual([])
  })

  it('writes nothing when a patch leaves an invalid spec', async () => {
    const viewId = await openView(SPEC)
    const before = await views()

    const error = await viewFailure(
      writeView('patch', {
        viewId,
        patch: { ops: [{ op: 'replace', path: '/root/type', value: 'nope' }] }
      })
    )

    expect(error.code).toBe('invalid-spec')
    expect(await views()).toEqual(before)
  })

  it('never starts asking for a decision', async () => {
    const { interaction, ...passive } = INTERACTIVE_VIEW_EXAMPLES.action
    const viewId = await openView(passive)
    const before = await views()

    const patched = await viewFailure(
      writeView('patch', {
        viewId,
        expectedVersion: 1,
        patch: { ops: [{ op: 'add', path: '/interaction', value: interaction }] }
      })
    )
    const updated = await viewFailure(
      writeView('update', { viewId, expectedVersion: 1, spec: INTERACTIVE_VIEW_EXAMPLES.action })
    )

    expect([patched.code, updated.code]).toEqual(['not-interactive', 'not-interactive'])
    expect(await views()).toEqual(before)
  })

  it('refuses update and patch of a closed view but lets get and close through', async () => {
    const viewId = await openView(SPEC)
    await writeView('close', { viewId })
    const closed = await views()

    const update = await viewFailure(writeView('update', { viewId, spec: SPEC }))
    const patch = await viewFailure(writeView('patch', { viewId, patch: retitle('a') }))
    const closeAgain = await writeView('close', { viewId, expectedVersion: 1 })

    expect([update.code, patch.code]).toEqual(['closed', 'closed'])
    expect(closeAgain).toMatchObject({ ok: true, version: 2, closed: true })
    expect(await readView(viewId)).toMatchObject({ closed: true, version: 2, spec: SPEC })
    expect(await views()).toEqual(closed)
  })
})

it('lets an agent close a card that Quirky fills in, but not write in it', async () => {
  const { host, store } = hostTestState()
  const turn = agentJournalTurnBody({
    turnId: 'turn-1',
    state: 'running',
    userItemId: 'quirky:asked',
    startedAt: 1
  })
  await (
    await host.conversationJournal(SESSION)
  ).appendItem({ provider: 'quirky', clientMessageId: 'turn' }, turn, {
    fence: store.getRecord(SESSION)?.lease.runtimeFence ?? 0,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  })
  const { cards } = host.views.reports(SESSION)
  const report = { template: 'progress.v1', title: 'Fixing the retry' }
  const shown = await cards.show({ callId: 'call', report }, new AbortController().signal)
  const viewId = shown?.ok ? shown.viewId : ''
  const before = await views()

  for (const change of [
    writeView('update', { viewId, spec: SPEC }),
    writeView('patch', { viewId, patch: retitle('All checks passed') })
  ]) {
    expect((await viewFailure(change)).code).toBe('session-refused')
  }
  expect(await views()).toEqual(before)
  expect(before).toHaveLength(1)

  expect(await writeView('close', { viewId })).toMatchObject({ viewId, closed: true })
})

it('lets an agent close the preview of a proposed view, but not write in it', async () => {
  const { host } = hostTestState()
  const definition = resourceViewDefinition.parse(RUN_COST_VIEW)
  const proposed = {
    projectKey: 'project:p1',
    viewId: 'view_1b9d6bcd',
    content: { definition, addresses: {} }
  }
  const chat = { sessionId: SESSION, workspaceId: 'repo::/srv/checkout' }
  await resourceViewChatCards(async () => host)(chat, proposed)
  const before = await views()
  const viewId = before[0]?.viewId ?? ''

  for (const change of [
    writeView('update', { viewId, spec: SPEC }),
    writeView('patch', { viewId, patch: retitle('Approved') })
  ]) {
    expect((await viewFailure(change)).code).toBe('session-refused')
  }
  expect(await views()).toEqual(before)
  expect(before).toEqual([expect.objectContaining({ resourceView: expect.anything() })])

  expect(await writeView('close', { viewId })).toMatchObject({ viewId, closed: true })
})

describe('agentSession.view.* authority', () => {
  it('reports every call on a view this chat never opened as not-found', async () => {
    const viewId = 'missing'
    const failures = await Promise.all(
      [
        writeView('update', { viewId, spec: SPEC }),
        writeView('patch', { viewId, patch: retitle('a') }),
        writeView('close', { viewId }),
        readView(viewId)
      ].map(viewFailure)
    )

    expect(failures.map((each) => each.code)).toEqual(Array(4).fill('not-found'))
    expect(await views()).toEqual([])
  })

  it('refuses a write on a host that may only read the chat, and still reads it', async () => {
    const viewId = await openView(SPEC)
    const before = await views()
    const readOnly = vi.spyOn(hostTestState().store, 'readOnly', 'get').mockReturnValue(true)

    const error = await viewFailure(writeView('update', { viewId, spec: SPEC }))
    const read = await readView(viewId)
    readOnly.mockRestore()

    expect(error.code).toBe('session-refused')
    expect(read).toMatchObject({ version: 1, spec: SPEC })
    expect(await views()).toEqual(before)
  })

  it('refuses a call with no session claim or another session', async () => {
    const viewId = await openView(SPEC)
    const before = await views()
    const failures = await Promise.all(
      [null, 'session-beta'].map((claim) =>
        viewFailure(writeView('close', { viewId }, { ctx: viewCallContext(claim) }))
      )
    )

    expect(failures.map((each) => each.code)).toEqual(['session-refused', 'session-refused'])
    expect(await views()).toEqual(before)
  })

  it("answers another chat's view id as one it does not know", async () => {
    const other = 'session-beta'
    const threadId = '019fd532-7c11-7a90-b6de-4e1a2c3d5f61'
    const { acquire, host } = hostTestState()
    acquire.mockImplementationOnce(async ({ fence, spawnToken }) => ({
      acquisitionGeneration: globalThis.crypto.randomUUID(),
      process: { hostId: 'local', pid: 4343, processStartTimeMs: HOST_TEST_NOW, spawnToken },
      link: {
        linkId: 'link-beta',
        handle: codexProviderHandle(threadId),
        origin: 'created',
        mintedAtFence: fence,
        observedAt: HOST_TEST_NOW
      }
    }))
    expect(
      await host.attach(
        CALLER,
        attachParams({
          envelope: { ...attachParams().envelope, sessionId: other },
          providerHandle: { kind: 'codex', threadId }
        })
      )
    ).toMatchObject({ ok: true })
    const viewId = await openView(SPEC)
    const before = await views()

    const failures = await Promise.all(
      [
        writeView('update', { viewId, spec: SPEC }, { sessionId: other }),
        writeView('patch', { viewId, patch: retitle('a') }, { sessionId: other }),
        writeView('close', { viewId }, { sessionId: other }),
        readView(viewId, other)
      ].map(viewFailure)
    )

    expect(failures.map((each) => each.code)).toEqual(Array(4).fill('not-found'))
    expect(await views()).toEqual(before)
    expect(await views(other)).toEqual([])
  })
})

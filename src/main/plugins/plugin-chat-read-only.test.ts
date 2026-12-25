import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { sessionAccessSupportResult } from '../../shared/plugins/session-access'
import { sessionContinueChatResult } from '../../shared/plugins/session-continuation'
import { isReadOnlySession } from '../native-chat/read-only-session-gate'
import {
  budgets,
  CHAT,
  dispatch,
  installPluginChatRig,
  plugin,
  read,
  rest,
  restart,
  rig,
  running,
  saveConversation,
  start,
  turn,
  WORKTREE
} from './plugin-chat-test-rig'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'

installPluginChatRig()

const access = 'read-only'
const OTHER_SETTINGS = { status: 'refused', code: 'launch_failed' }

describe('a chat that only reads', () => {
  it('needs its own contract, which also answers what is supported', async () => {
    const others = plugin(['sessions.chats', 'sessions.isolated'])
    await expect(dispatch('sessions.startChat', { ...CHAT, access }, others)).rejects.toThrow(
      'unsupported_contract'
    )
    expect(rig.store.listRecords()).toEqual([])

    const support = { projectKey: 'project:a', agent: 'claude' }
    const alone = plugin(['sessions.chats', 'sessions.readOnly'])
    expect(await dispatch('sessions.accessSupport', support, alone)).toMatchObject({
      isolated: true
    })
  })

  it('is held to reading before its agent starts, also after a restart and in a later message', async () => {
    const held: unknown[] = []
    const acquire = rig.adapter.acquire.getMockImplementation()
    rig.adapter.acquire.mockImplementation(async (input) => {
      const { sessionId } = input.identity
      held.push([
        rig.store.getRecord(sessionId)?.launchBounds,
        isReadOnlySession(sessionId),
        input.permissionMode
      ])
      return acquire!(input)
    })
    const bounds = { v: 1, isIsolated: true, access }
    saveConversation()
    const sessionId = await running(undefined, { access })
    expect(rig.store.getRecord(sessionId)?.permissionMode).toBe('ask')
    await turn(sessionId, 'turn-1')
    await rest(sessionId)
    await restart()

    expect(
      sessionContinueChatResult.parse(
        await dispatch('sessions.continueChat', {
          operationId: 'again',
          projectKey: 'project:a',
          sessionId,
          prompt: 'Go on'
        })
      )
    ).toMatchObject({ status: 'continued' })

    await vi.waitFor(() => expect(held).toHaveLength(2))
    expect(held).toEqual([
      [bounds, true, 'ask'],
      [bounds, true, 'ask']
    ])
    expect(await read(sessionId)).toMatchObject({ permissionMode: 'ask', limits: null })
  })

  it('keeps its limits beside it, and takes a slot of its lease', async () => {
    const leases = new PluginExecutionLeaseRegistry()
    leases.acquire('lab.evaluations', 'gen-1', {
      projectKey: 'project:a',
      operationId: 'lease-1',
      leaseId: 'lease-1',
      allowedWorkspaceIds: [WORKTREE],
      maxConcurrentWorkers: 1,
      allowExpansion: false,
      ttlMs: 60_000
    })
    const leased = (operationId: string) =>
      dispatch(
        'sessions.startChat',
        {
          ...CHAT,
          operationId,
          access,
          limits: { costMicros: 5_000_000, activeMs: 60_000 },
          leaseId: 'lease-1'
        },
        undefined,
        { leases }
      )
    expect(await leased('first')).toMatchObject({ status: 'started' })
    expect(rig.store.listRecords()[0]?.launchBounds).toMatchObject({
      access,
      isIsolated: true,
      costMicros: 5_000_000,
      activeMs: 60_000
    })
    await vi.waitFor(() => expect(budgets()).toEqual([5]))
    expect(await leased('second')).toMatchObject({
      status: 'refused',
      code: 'worker_cap_reached'
    })
  })

  it('answers a repeat only when it asks for the same', async () => {
    const isolation = 'no-personal-settings'
    const sessionId = await running(undefined, { access })
    expect(await start({ access, isolation })).toMatchObject({ status: 'started', sessionId })
    expect(await start({})).toMatchObject(OTHER_SETTINGS)
    expect(await start({ isolation })).toMatchObject(OTHER_SETTINGS)
    expect(rig.store.listRecords()).toHaveLength(1)
  })

  it.each([
    ['codex', "Codex always has a shell and reads its own settings, so Quirky can't isolate it."],
    ['omp', "omp keeps a shell here, so Quirky can't make it read-only for this."],
    [
      'antigravity',
      "Antigravity runs the project's own hooks and tools without asking, so Quirky can't isolate it."
    ],
    ['pi', "Quirky can't check that Pi only reads."]
  ])('refuses %s with its reason, and says it when asked', async (agent, reason) => {
    const result = await start({ agent, model: null, access })
    expect(result).toEqual({ status: 'refused', code: 'access_unsupported', reason })
    expect(rig.store.listRecords()).toEqual([])
    const support = sessionAccessSupportResult.parse(
      await dispatch('sessions.accessSupport', { projectKey: 'project:a', agent })
    )
    expect(support).toMatchObject({ isolated: false, readOnlyTools: null })
    expect(support.reason).toContain(reason)
  })

  it('is refused where Claude signs in through the settings of the person', async () => {
    mkdirSync(join(rig.root, 'claude-home'), { recursive: true })
    writeFileSync(
      join(rig.root, 'claude-home', 'settings.json'),
      JSON.stringify({ apiKeyHelper: '/bin/key' })
    )
    expect(await start({ access })).toMatchObject({ code: 'access_unsupported' })
    expect(rig.store.listRecords()).toEqual([])
  })
})

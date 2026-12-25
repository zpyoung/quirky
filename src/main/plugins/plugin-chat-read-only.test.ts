import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { sessionAccessSupportResult } from '../../shared/plugins/session-access'
import { sessionContinueChatResult } from '../../shared/plugins/session-continuation'
import { agentSessionFailureFact } from '../../shared/agent-session-failure'
import { AgentSessionAcquisitionRefusal } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { IN_PROCESS_OPTIONS_READER } from '../native-chat/agent-session-wire/structured-agent-session-options-read'
import { isReadOnlySession } from '../native-chat/read-only-session-gate'
import {
  answer,
  budgets,
  CHAT,
  dispatch,
  installPluginChatRig,
  plugin,
  read,
  readReply,
  rest,
  restart,
  rig,
  running,
  saveConversation,
  start,
  turn,
  WORKTREE,
  write
} from './plugin-chat-test-rig'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import { workspacesOwner } from './plugin-workspaces-owner'

installPluginChatRig()

const access = 'read-only'
const OTHER_SETTINGS = { status: 'refused', code: 'operation_reused' }

const goOn = async (sessionId: string, operationId = 'again') =>
  sessionContinueChatResult.parse(
    await dispatch('sessions.continueChat', {
      operationId,
      projectKey: 'project:a',
      sessionId,
      prompt: 'Go on'
    })
  )

describe('a chat that only reads', () => {
  it('can be asked for by a plugin that lists only `sessions`', async () => {
    const support = { projectKey: 'project:a', agent: 'claude' }
    expect(plugin().manifest.requires).not.toHaveProperty(['sessions.readOnly'])
    expect(await dispatch('sessions.accessSupport', support)).toMatchObject({ isolated: true })
    expect(await start({ access })).toMatchObject({ status: 'started' })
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

    expect(await goOn(sessionId)).toMatchObject({ status: 'continued' })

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

  it('says why it was closed for a tool too many, and never starts that agent again', async () => {
    const reason = 'Claude reports more tools than this chat may have: Bash'
    saveConversation()
    const sessionId = await running(undefined, { access })
    await answer(sessionId, 'turn-1', 'Nothing to see here.')
    await vi.waitFor(async () => expect((await read(sessionId)).state).not.toBe('starting'))
    const child = rig.host.collaboratorsForTests().sessions.get(sessionId)?.child
    if (!child?.generation) {
      throw new Error('The chat has no agent.')
    }
    await rig.host.handleAdapterEvent({
      type: 'ended',
      sessionId,
      reason,
      failure: agentSessionFailureFact('extraToolsOffered', {
        detail: { text: reason, audience: 'log' }
      }),
      cause: 'unexpected-exit',
      fence: child.fence,
      acquisitionGeneration: child.generation
    })
    await restart()

    const refusal = { code: 'access_unsupported', reason }
    expect(await read(sessionId)).toMatchObject({ state: 'ended', refusal })
    expect(await readReply(sessionId)).toEqual({ found: true, reply: null })
    expect(await goOn(sessionId)).toEqual({ status: 'refused', ...refusal })
    await write(sessionId, 'Go on')
    await vi.waitFor(async () => {
      const { submissions } = await rig.host.journalSnapshot(sessionId)
      expect(submissions.at(-1)?.rejection).toMatchObject({
        kind: 'extraToolsOffered',
        detail: { text: reason }
      })
    })
    expect(rig.adapter.acquire).toHaveBeenCalledTimes(1)
  })

  it('says so too when the tools came before its agent was on record', async () => {
    const reason = 'Claude reports more tools than this chat may have: Bash'
    rig.adapter.acquire.mockRejectedValueOnce(
      new AgentSessionAcquisitionRefusal(reason, 'extraToolsOffered')
    )
    const started = await start({ access })
    if (started.status !== 'started') {
      throw new Error(started.reason)
    }
    const { sessionId } = started
    const refusal = { code: 'access_unsupported', reason }
    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', refusal })
    )

    expect(await goOn(sessionId)).toEqual({ status: 'refused', ...refusal })
    await write(sessionId, 'Go on')
    await vi.waitFor(async () => {
      const { submissions } = await rig.host.journalSnapshot(sessionId)
      expect(submissions).toHaveLength(2)
      expect(submissions.at(-1)?.rejection).toMatchObject({ kind: 'extraToolsOffered' })
    })
    expect(rig.adapter.acquire).toHaveBeenCalledTimes(1)
  })

  it('takes no message that would change its mode', async () => {
    const sessionId = await running(undefined, { access })
    expect(await rig.host.readOptions(sessionId, IN_PROCESS_OPTIONS_READER)).toMatchObject({
      isReadOnly: true
    })
    expect(await write(sessionId, 'Plan it', { interactionMode: 'plan' })).toMatchObject({
      ok: false,
      refusal: { details: { reason: 'limitedChat' } }
    })
    expect(await write(sessionId, 'Go on', { interactionMode: 'default' })).toMatchObject({
      ok: true
    })
  })

  it('starts in a folder the plugin made for it', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: making a folder reads neither the store nor the runtime.
    const workspaces = workspacesOwner({} as never, {} as never, rig.root)
    const made = await workspaces.createFolder('lab.evaluations', {
      operationId: 'folder-1',
      projectKey: 'project:a',
      name: 'trial',
      seedFiles: [{ relativePath: 'src/answer.ts', content: 'export const answer = 41' }]
    })
    if (made.status !== 'created') {
      throw new Error(made.reason)
    }

    const sessionId = await running(undefined, { access, workspaceId: made.workspaceId })

    expect(rig.store.getRecord(sessionId)).toMatchObject({
      launchDirectory: made.path,
      launchBounds: { access }
    })
  })

  it('starts beside project settings that Claude will not read', async () => {
    mkdirSync(join(rig.root, 'workspace', '.claude'), { recursive: true })
    writeFileSync(
      join(rig.root, 'workspace', '.claude', 'settings.json'),
      JSON.stringify({ sandbox: {} })
    )
    expect(await start({ access })).toMatchObject({ status: 'started' })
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

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { sessionAccessSupportResult } from '../../shared/plugins/session-access'
import { AgentSessionPreSpawnError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import {
  budgets,
  dispatch,
  read,
  rest,
  restart,
  rig,
  running,
  start,
  installPluginChatRig,
  write
} from './plugin-chat-test-rig'

installPluginChatRig()

const isolation = 'no-personal-settings'

function writeSettings(folder: string, settings: object): void {
  mkdirSync(join(rig.root, folder), { recursive: true })
  writeFileSync(join(rig.root, folder, 'settings.json'), JSON.stringify(settings))
}

async function support(agent: string) {
  return sessionAccessSupportResult.parse(
    await dispatch('sessions.accessSupport', { projectKey: 'project:a', agent })
  )
}

describe('an isolated chat', () => {
  it('stays isolated at every start, and keeps the limits it was metered by', async () => {
    const sessionId = await running({ costMicros: 1_000_000 }, { isolation })
    await rest(sessionId)
    await restart()
    expect((await read(sessionId)).limits).toMatchObject({
      costMicros: 1_000_000,
      costEnforcement: 'between-replies'
    })

    await write(sessionId, 'Go on')

    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect(rig.store.getRecord(sessionId)?.launchBounds).toMatchObject({ isIsolated: true })
  })

  it('keeps its limits beside it', async () => {
    const sessionId = await running({ costMicros: 1_000_000, activeMs: 60_000 }, { isolation })
    expect(rig.store.getRecord(sessionId)?.launchBounds).toMatchObject({
      isIsolated: true,
      activeMs: 60_000
    })
  })

  it('holds an isolated chat to its cost and time limits from the first process', async () => {
    const sessionId = await running({ costMicros: 1_000_000, activeMs: 60_000 }, { isolation })
    expect(rig.store.getRecord(sessionId)?.launchBounds).toMatchObject({
      isIsolated: true,
      costMicros: 1_000_000,
      activeMs: 60_000
    })
    expect(budgets()).toEqual([1])
  })

  it.each([
    {
      name: 'an unnamed model',
      chat: { model: undefined },
      code: 'model_unpriced'
    },
    {
      name: 'a model without a price',
      chat: { model: 'claude-future-99' },
      code: 'model_unpriced'
    },
    {
      name: 'an agent whose cost cannot be limited',
      chat: { agent: 'codex', model: 'gpt-5' },
      code: 'limit_unsupported'
    }
  ])('refuses isolation with a cost limit for $name and starts nothing', async ({ chat, code }) => {
    expect(await start({ ...chat, isolation, limits: { costMicros: 1_000_000 } })).toMatchObject({
      status: 'refused',
      code
    })
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('refuses isolation for an agent that cannot be isolated, limits or not', async () => {
    expect(await start({ agent: 'omp', isolation, limits: { activeMs: 60_000 } })).toMatchObject({
      status: 'refused',
      code: 'access_unsupported'
    })
    expect(rig.store.listRecords()).toEqual([])
  })

  it.each([
    { name: 'without', first: { isolation, limits: { costMicros: 1_000_000 } }, second: {} },
    { name: 'with', first: {}, second: { isolation, limits: { costMicros: 1_000_000 } } }
  ])('refuses a repeat that asks for a chat $name isolation', async ({ first, second }) => {
    await running(undefined, first)
    expect(await start(second)).toMatchObject({ status: 'refused', code: 'operation_reused' })
    expect(rig.store.listRecords()).toHaveLength(1)
  })

  it.each([
    {
      name: 'Codex',
      chat: { agent: 'codex', model: 'gpt-5' },
      prepare: () => {},
      reason: "Codex always has a shell and reads its own settings, so Quirky can't isolate it."
    },
    {
      name: 'a Claude that signs in through the settings of the person',
      chat: {},
      prepare: () => writeSettings('claude-home', { apiKeyHelper: '/bin/key' }),
      reason: "Claude signs in through your own settings here, so Quirky can't isolate it."
    },
    {
      name: 'a project that changes the sandbox',
      chat: {},
      prepare: () => writeSettings('workspace/.claude', { sandbox: {} }),
      reason:
        "The project's own Claude settings change the sandbox, or open folders or websites outside it, so Quirky can't isolate Claude here."
    }
  ])('refuses $name and starts nothing', async ({ chat, prepare, reason }) => {
    prepare()
    expect(await start({ ...chat, isolation })).toEqual({
      status: 'refused',
      code: 'access_unsupported',
      reason
    })
    expect(rig.store.listRecords()).toEqual([])
  })

  it('tells a person who writes in it why it cannot start', async () => {
    const sessionId = await running({ costMicros: 1_000_000 }, { isolation })
    await rest(sessionId)
    rig.adapter.acquire.mockRejectedValueOnce(
      new AgentSessionPreSpawnError(new Error('No'), { reason: 'isolationUnavailable' })
    )

    await write(sessionId, 'Go on')

    await vi.waitFor(async () => {
      const { submissions } = await rig.host.journalSnapshot(sessionId)
      expect(submissions.at(-1)?.rejection).toMatchObject({ kind: 'isolationUnavailable' })
    })
  })
})

describe('what an isolated chat can be promised', () => {
  it('claims nothing about files outside the workspace, and says what is not proven', async () => {
    expect(await support('claude')).toEqual({
      isolated: true,
      readOnlyTools: ['Read', 'Grep', 'Glob'],
      filesOutsideWorkspace: 'not-denied',
      workspaceWrites: 'not-confined',
      hardCostCap: false,
      reason: expect.stringContaining('Not proven yet on a Mac where Claude is signed in')
    })
  })

  it('says why an agent cannot be isolated', async () => {
    expect(await support('omp')).toMatchObject({
      isolated: false,
      reason: expect.stringContaining("so it can't isolate it")
    })
    writeSettings('claude-home', { env: { ANTHROPIC_API_KEY: 'key' } })
    expect(await support('claude')).toMatchObject({
      isolated: false,
      reason: "Claude signs in through your own settings here, so Quirky can't isolate it."
    })
  })
})

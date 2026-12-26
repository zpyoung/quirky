// What a chat's start hands Pi for its extension, and what the chat then says about it. The test
// plays the extension over the socket Pi was given.

import { mkdtempSync, rmSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HARNESS_BRIDGE_SOCKET_ENV } from '../../../shared/harness-bridge/harness-bridge-frames'
import type { ApprovedAgentExtension } from '../../../shared/plugins/plugin-approval'
import {
  closeTestJournalHostDatabase,
  openTestJournalHostDatabase
} from '../../native-chat/agent-session-journal/journal-host-database-test-support'
import { builtInPiRpcProfile } from '../rpc-agent-profile'
import {
  closePiRpcAdapterFixtures,
  file,
  sessionId,
  setup
} from '../rpc-session-adapter.test-fixture'
import { ChatContext } from '../../native-chat/chat-context/chat-context'
import { extensionDigest } from './approved-extension-copy'
import { HarnessBridgeRecords } from './harness-bridge-records'
import { planHarnessExtension, type HarnessExtensionSource } from './harness-extension-plan'
import { HarnessSession } from './harness-session'

const CODE = Buffer.from('export default () => {}\n')

let stateDirectory: string
let approved: ApprovedAgentExtension | null
const delegationTurnedOff = vi.fn()
const followers = new Set<() => void>()
const sockets: Socket[] = []

beforeEach(() => {
  stateDirectory = mkdtempSync(join(tmpdir(), 'harness-session-'))
  approved = {
    entry: 'extension/index.mjs',
    sha256: extensionDigest(CODE),
    modules: ['run-summary'],
    allowUntested: true
  }
})
afterEach(async () => {
  vi.useRealTimers()
  for (const socket of sockets.splice(0)) {
    socket.destroy()
  }
  await closePiRpcAdapterFixtures()
  closeTestJournalHostDatabase(stateDirectory)
  rmSync(stateDirectory, { recursive: true, force: true })
})

/** What a person's decision in Settings, or an update of the plugin, does to a running host. */
function decide(next: Partial<ApprovedAgentExtension> | null): void {
  approved = next && approved && { ...approved, ...next }
  for (const follower of followers) {
    follower()
  }
}

const source: HarnessExtensionSource = {
  approved: () => approved,
  read: async () => CODE,
  onChanged: (listener) => {
    followers.add(listener)
    return () => followers.delete(listener)
  }
}

const plan = () =>
  planHarnessExtension({
    source,
    versionOutput: 'Pi-Bolt 99.0.0, Pi 1.0.0, linux-x64',
    stateDirectory,
    loads: async (_path, mayLoad) => mayLoad()
  })

async function start(
  beforeSpawn: () => void = () => {},
  capabilities: { plugins: null; agentManifest?: () => Promise<{ status: 'unavailable' }> } = {
    plugins: null
  }
) {
  const harness = await plan()
  const database = () => openTestJournalHostDatabase(stateDirectory)
  const chat = await setup({}, undefined, {
    profile: { ...builtInPiRpcProfile(), harnessExtension: source },
    harness: {
      records: new HarnessBridgeRecords(database),
      chatContext: new ChatContext(database),
      checkPlan: () => null,
      projectKnowledge: () => null,
      capabilities,
      reportViews: () => null,
      delegation: () => null,
      delegationTurnedOff,
      changeOwnership: () => null
    },
    resolveLaunch: async () => ({
      command: '/host/bin/pi',
      cwd: '/host/folder',
      fullAccess: true,
      previous: null,
      extraArgs: ['--mine'],
      start: async (_command, spawn) => {
        beforeSpawn()
        return spawn()
      },
      harness: { plan: harness, workspaceKind: 'folder' }
    })
  })
  const launch = chat.openConnection.mock.calls[0]?.[0]
  const notes = async (): Promise<string[]> =>
    (await chat.rig.rows()).flatMap(({ body }) =>
      body.kind === 'status' && body.presentation?.startsWith('harness-') ? [body.text] : []
    )
  return { ...chat, harness, launch, notes }
}

/** Connects the way the approved extension does and waits for the host's welcome. */
async function extensionOf(
  { launch }: Awaited<ReturnType<typeof start>>,
  modules = ['run-summary'],
  more: Record<string, unknown> = {}
) {
  const socket = connect(launch?.env?.[HARNESS_BRIDGE_SOCKET_ENV] ?? '')
  sockets.push(socket)
  const received: Record<string, unknown>[] = []
  createInterface({ input: socket }).on('line', (line) => received.push(JSON.parse(line)))
  const next = (type: string) =>
    vi.waitFor(() => {
      const at = received.findIndex((each) => each.type === type)
      if (at === -1) {
        throw new Error(`no ${type} yet`)
      }
      return received.splice(at, 1)[0]!
    })
  const send = (frame: Record<string, unknown>) => socket.write(`${JSON.stringify(frame)}\n`)
  send({
    type: 'hello',
    versions: [1],
    modules,
    sessionFile: file,
    reason: 'startup',
    ...more
  })
  const { scope, settings } = await next('welcome')
  return { next, send, scope, settings }
}

it('adds the approved copy after the agent’s own arguments, and scopes the bridge to the chat', async () => {
  const chat = await start()
  expect(chat.launch?.args).toEqual(['--mode', 'rpc', '--mine', '-e', chat.harness.copy?.path])
  const { scope } = await extensionOf(chat)
  expect(scope).toEqual({
    host: 'local',
    workspace: 'folder-1',
    session: sessionId,
    generation: chat.acquired.acquisitionGeneration
  })
  await expect(chat.notes()).resolves.toEqual([
    'Run summary is on, but Quirky hasn’t tested Pi-Bolt 99.0.0 on linux-x64.'
  ])
})

it('answers that nothing may be collected, whatever the trajectory module sends', async () => {
  approved = approved && { ...approved, modules: ['trajectory'] }
  const chat = await start()
  const { next, send, scope } = await extensionOf(chat, ['trajectory'])
  const call = { type: 'request', scope, run: null, module: 'trajectory', deadlineMs: 5_000 }
  send({ ...call, id: 'ask', name: 'collection', params: {} })
  await expect(next('reply')).resolves.toMatchObject({
    id: 'ask',
    ok: true,
    result: { open: false }
  })
  const fact = {
    name: 'settlement:entry-1',
    revision: 1,
    sequence: 1,
    observedAt: '2026-01-02T03:04:05.000Z',
    run: null,
    branch: 'main',
    actor: 'agent',
    span: 'settlement-entry-1',
    parentSpan: null,
    missing: [],
    body: { type: 'settlement', target: 'turn', outcome: 'success' }
  }
  const params = { epoch: 'epoch-1', key: '0'.repeat(24), lost: 0, facts: [fact] }
  send({ ...call, id: 'send', name: 'capture', params })
  await expect(next('reply')).resolves.toMatchObject({
    id: 'send',
    ok: true,
    result: { open: false }
  })
})

it.each([
  ['its approval goes away', () => decide(null), []],
  [
    'the plugin updates',
    () => decide({ changed: true }),
    [expect.stringContaining('the extension changed since you allowed it')]
  ]
])('starts Pi without the extension when %s at the last moment', async (_case, arrange, notes) => {
  const chat = await start(arrange)
  expect(chat.launch?.args).toEqual(['--mode', 'rpc', '--mine'])
  expect(chat.launch?.env).not.toHaveProperty(HARNESS_BRIDGE_SOCKET_ENV)
  await expect(chat.notes()).resolves.toEqual(notes)
})

it('follows a person turning a module off and on again in a running chat', async () => {
  const chat = await start()
  const { next } = await extensionOf(chat)
  decide({ modules: [] })
  await expect(next('modules')).resolves.toMatchObject({ modules: [] })
  await expect(chat.notes()).resolves.toEqual(['Pi modules are off.'])

  decide({ modules: ['run-summary'] })
  await expect(next('modules')).resolves.toMatchObject({ modules: ['run-summary'] })
  await expect(chat.notes()).resolves.toEqual([
    'Run summary is on, but Quirky hasn’t tested Pi-Bolt 99.0.0 on linux-x64.'
  ])
})

it('says when delegation is turned off, for a chat whose program is gone too', async () => {
  approved = approved && { ...approved, modules: ['delegation', 'run-summary'] }
  const chat = await start()
  delegationTurnedOff.mockClear()
  decide({ modules: ['delegation'] })
  chat.connection.exit()
  expect(delegationTurnedOff).not.toHaveBeenCalled()

  decide({ modules: ['run-summary'] })
  expect(delegationTurnedOff.mock.calls).toEqual([['pi']])
  await chat.adapter.closeAll()
  decide(null)
  expect(delegationTurnedOff).toHaveBeenCalledOnce()
})

it('stops an untested module in a running chat once untested versions are not allowed', async () => {
  const chat = await start()
  const { next } = await extensionOf(chat)
  decide({ allowUntested: false })
  await expect(next('modules')).resolves.toMatchObject({ modules: [] })
  await expect(chat.notes()).resolves.toEqual([
    'Run summary is off because Quirky hasn’t tested Pi-Bolt 99.0.0 on linux-x64.'
  ])

  decide({ allowUntested: true })
  await expect(next('modules')).resolves.toMatchObject({ modules: ['run-summary'] })
})

it('has the agent answer in text where the chat shows no reports, however it was set', async () => {
  approved = approved && { ...approved, cards: 'automatic' }
  const { settings } = await extensionOf(await start(), ['run-summary'], { settings: true })
  expect(settings).toEqual({ present: { cards: 'text' } })
})

it('licenses the manifest capability only when a source is wired', async () => {
  const { settings } = await extensionOf(
    await start(undefined, {
      plugins: null,
      agentManifest: async () => ({ status: 'unavailable' })
    }),
    ['run-summary'],
    { settings: true }
  )
  expect(settings).toEqual({ present: { cards: 'text' }, 'pinned-context': { manifest: true } })
})

it('writes down an update that was never confirmed when Pi exits', async () => {
  const chat = await start()
  const { next, send, scope } = await extensionOf(chat)
  chat.connection.receive({ type: 'agent_start' })
  send({
    type: 'event',
    id: 'event-1',
    scope,
    run: 1,
    module: 'run-summary',
    name: 'run-finished',
    payload: { toolCalls: 0, toolFailures: 0, durationMs: 1 }
  })
  await next('command')
  chat.connection.exit()

  await vi.waitFor(async () =>
    expect(await chat.notes()).toContainEqual(
      expect.stringMatching(/^Run summary: .* hasn’t confirmed 1 update from Quirky\.$/)
    )
  )
})

/** One process of a chat whose row `earlier` an earlier process left; `latest` is what it says now. */
async function openedAfter(earlier: string) {
  const session = await HarnessSession.prepare({
    plan: await plan(),
    scope: { host: 'local', workspace: 'folder-1', session: sessionId, generation: 'process-2' },
    agentName: 'Pi',
    lineage: { previous: null },
    checks: () => null,
    knowledge: () => null,
    delegation: () => null,
    ownership: () => null,
    workspaceKind: 'folder',
    folder: stateDirectory,
    views: () => null,
    capabilities: { plugins: null },
    records: new HarnessBridgeRecords(() => openTestJournalHostDatabase(stateDirectory)),
    chatContext: new ChatContext(() => openTestJournalHostDatabase(stateDirectory)),
    logger: { warn: () => {}, error: () => {} }
  })
  const chat = { latest: earlier, cleared: [] as string[] }
  const open = () => {
    const notes: Parameters<HarnessSession['opened']>[1] = {
      apply: (events) => {
        for (const event of events) {
          if (event.type === 'item.update' && event.body.kind === 'status') {
            chat.latest = event.body.text
          }
        }
      },
      visitItems: (visit) =>
        visit('row-1', 1, { kind: 'status', presentation: 'harness-modules', text: earlier }),
      clearStatus: (module) => chat.cleared.push(module)
    }
    session.opened(file, notes, async () => ({
      turnId: 'turn-1',
      stop: new AbortController().signal,
      messageTakenAt: null,
      messageWaiting: () => false
    }))
  }
  return { session, chat, open }
}

it('takes back what an earlier process said once every module is off', async () => {
  approved = null
  const { session, chat, open } = await openedAfter('Run summary is on.')
  open()
  expect(chat).toEqual({
    latest: 'Pi modules are off.',
    cleared: [
      'run-summary',
      'check-plan',
      'check-correction',
      'shorter-output',
      'pinned-context',
      'trajectory',
      'trajectory-history',
      'tool-selection',
      'present',
      'language-tools',
      'edit-versions',
      'change-impact',
      'delegation',
      'ownership',
      'project-knowledge'
    ]
  })
  session.close()
})

it('says that a decision made after the start waits for the next one', async () => {
  approved = approved && { ...approved, changed: true }
  const { session, chat, open } = await openedAfter('Run summary is on.')
  open()
  expect(chat.latest).toContain('the extension changed since you allowed it')
  decide({ changed: undefined })
  expect(chat.latest).toBe('Pi modules are off. Your changes apply when this chat next starts.')
  session.close()
})

it('never runs a module that changes requests on an untested build, and names the build', async () => {
  approved = approved && { ...approved, modules: ['run-summary', 'pinned-context'] }
  const { session, chat, open } = await openedAfter('')
  open()
  expect(session.standing('pinned-context')).toEqual({
    state: 'off',
    reason: 'not-tested',
    build: 'Pi-Bolt 99.0.0 on linux-x64'
  })
  expect(chat.latest).toContain(
    'Pinned context is off because Quirky hasn’t tested Pi-Bolt 99.0.0 on linux-x64.'
  )
  decide({ modules: ['run-summary'] })
  expect(session.standing('pinned-context')).toEqual({ state: 'off', reason: 'turned-off' })
  session.close()
})

it('keeps the reason an extension was not loaded, and waits for none to connect', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { session, chat, open } = await openedAfter('')
  decide({ changed: true })
  expect(session.launchAdditions().args).toEqual([])
  open()
  vi.advanceTimersByTime(60_000)
  expect(chat.latest).toContain('the extension changed since you allowed it')
  session.close()
})

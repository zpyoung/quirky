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
import {
  closePiRpcAdapterFixtures,
  file,
  sessionId,
  setup
} from '../rpc-session-adapter.test-fixture'
import { extensionDigest } from './approved-extension-copy'
import { HarnessBridgeRecords } from './harness-bridge-records'
import { planHarnessExtension, type HarnessExtensionPlan } from './harness-extension-plan'

const CODE = Buffer.from('export default () => {}\n')

let stateDirectory: string
let approved: ApprovedAgentExtension | null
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
  for (const socket of sockets.splice(0)) {
    socket.destroy()
  }
  await closePiRpcAdapterFixtures()
  closeTestJournalHostDatabase(stateDirectory)
  rmSync(stateDirectory, { recursive: true, force: true })
})

async function start(beforeSpawn: () => void = () => {}) {
  const harness: HarnessExtensionPlan | null = await planHarnessExtension({
    source: { approved: () => approved, read: async () => CODE },
    versionOutput: 'Pi-Bolt 99.0.0, Pi 1.0.0, linux-x64',
    stateDirectory,
    loads: async (_path, mayLoad) => mayLoad()
  })
  const chat = await setup({}, undefined, {
    harnessRecords: new HarnessBridgeRecords(() => openTestJournalHostDatabase(stateDirectory)),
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
      ...(harness ? { harness } : {})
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
async function extensionOf({ launch }: Awaited<ReturnType<typeof start>>) {
  const socket = connect(launch?.env?.[HARNESS_BRIDGE_SOCKET_ENV] ?? '')
  sockets.push(socket)
  const received: Record<string, unknown>[] = []
  createInterface({ input: socket }).on('line', (line) => received.push(JSON.parse(line)))
  const next = (type: string) =>
    vi.waitFor(() => {
      const frame = received.find((each) => each.type === type)
      if (!frame) {
        throw new Error(`no ${type} yet`)
      }
      return frame
    })
  const send = (frame: Record<string, unknown>) => socket.write(`${JSON.stringify(frame)}\n`)
  send({
    type: 'hello',
    versions: [1],
    modules: ['run-summary'],
    sessionFile: file,
    reason: 'startup'
  })
  const { scope } = await next('welcome')
  return { next, send, scope }
}

it('adds the approved copy after the agent’s own arguments, and scopes the bridge to the chat', async () => {
  const chat = await start()
  expect(chat.launch?.args).toEqual(['--mode', 'rpc', '--mine', '-e', chat.harness?.copy?.path])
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

it('starts Pi without the extension when its approval goes away at the last moment', async () => {
  const chat = await start(() => (approved = null))
  expect(chat.launch?.args).toEqual(['--mode', 'rpc', '--mine'])
  expect(chat.launch?.env).not.toHaveProperty(HARNESS_BRIDGE_SOCKET_ENV)
  await expect(chat.notes()).resolves.toEqual([
    expect.stringContaining('the extension changed since you allowed it')
  ])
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

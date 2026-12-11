import type { SessionStore, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DaemonClient } from '../daemon/client'
import { createDaemonFileLog } from '../daemon/daemon-file-log'
import { getDaemonEntryPath } from '../daemon/daemon-launch-paths'
import { DaemonServer } from '../daemon/daemon-server'
import { PROTOCOL_VERSION } from '../daemon/types'
import type { StructuredAgentSessionSinkBarrier } from '../native-chat/agent-session-wire/structured-agent-session-event-sink'
import { ProviderRelayChannel } from '../provider-relay/provider-relay-channel'
import { providerRelaySpawnSpec } from '../provider-relay/provider-relay-spawn-spec'
import type { StructuredProviderRelayPlacement } from '../runtime/structured-provider-relay'
import type { OpenClaudeRelay } from './claude-relay-connection'
import {
  openClaudeStreamJsonConnection,
  type ClaudeStreamJsonConnection,
  type ClaudeStreamJsonConnectionHandlers
} from './claude-stream-json-connection'

const SESSION_ID = '5348c19f-6a54-4c2e-9c68-9c2b1a3d4e5f'
const FIXTURE_VERSION = '2026.1210.5'
const CANARY_NAME = 'QUIRKY_TEST_RELAY_SPAWN_MARKER'
const CANARY_VALUE = 'synthetic-marker-for-claude-relay-test'
const dup = { type: 'system', subtype: 'fixture', text: 'same γ' }
const tail = { type: 'system', subtype: 'fixture', text: 'after' }
const durable: StructuredAgentSessionSinkBarrier = { ok: true }
const journal = {
  flush: () => true,
  written: async () => durable,
  turnId: () => null
}
const waitOptions = { timeout: 4_000, interval: 20 }

let profile: string
let cleanup: (() => Promise<void>) | undefined
vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({
    getPath: () => profile,
    getAppPath: () => profile,
    getVersion: () => FIXTURE_VERSION
  })
}))
afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
})

function relayOf(connection: ClaudeStreamJsonConnection) {
  if (!connection.relay) {
    throw new Error('Expected the connection to use the daemon relay')
  }
  return connection.relay
}

async function fixture(frames: unknown[] | ((configDir: string) => unknown[])) {
  profile = await mkdtemp(join(tmpdir(), 'q-cursor-'))
  const directory = profile
  const socketPath = join(directory, 'daemon.sock')
  const tokenPath = join(directory, 'daemon.token')
  const logPath = join(directory, 'daemon.log')
  const log = createDaemonFileLog(logPath)
  const server = new DaemonServer({
    socketPath,
    appVersion: FIXTURE_VERSION,
    entryPath: getDaemonEntryPath(),
    tokenPath,
    log,
    spawnSubprocess: () => {
      throw new Error('The fixture must not start a PTY')
    }
  })
  const clients = new Set<DaemonClient>()
  cleanup = async () => {
    for (const client of clients) {
      client.disconnect()
    }
    try {
      await server.shutdown()
    } finally {
      log.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
  const connect = async () => {
    const client = new DaemonClient({ socketPath, tokenPath })
    clients.add(client)
    await client.ensureConnected()
    const identity = client.getDaemonIdentity()
    if (!identity?.providerRelayKeep) {
      throw new Error('Expected an authenticated daemon with kept relays')
    }
    return new ProviderRelayChannel(client, PROTOCOL_VERSION, identity.launchNonce, true)
  }
  const configDir = join(directory, 'claude')
  const scenario = join(directory, 'scenario.json')
  await writeFile(
    scenario,
    JSON.stringify({
      controlResponseLeadingFrames: {
        set_model: typeof frames === 'function' ? frames(configDir) : frames
      },
      steps: [{ delayMs: 35_000 }]
    })
  )
  const launch = {
    pathToClaudeCodeExecutable: join(
      __dirname,
      '__fixtures__',
      'claude-agent-sdk-scripted-cli.mjs'
    ),
    cwd: directory,
    options: { sessionId: SESSION_ID, settingSources: [] },
    env: {
      CLAUDE_CONFIG_DIR: configDir,
      QUIRKY_SDK_CONTRACT_SCENARIO_PATH: scenario,
      [CANARY_NAME]: CANARY_VALUE
    }
  } satisfies Parameters<typeof openClaudeStreamJsonConnection>[0]
  await server.start()
  const monitor = await connect()
  const openRelay: OpenClaudeRelay = async (spec, env) => {
    if (!spec) {
      return null
    }
    if (env?.[CANARY_NAME] !== CANARY_VALUE) {
      throw new Error('The SDK did not pass the synthetic spawn marker')
    }
    const channel = await connect()
    const spawned = await channel.spawn(providerRelaySpawnSpec(spec, env), 'claude-cursor-fixture')
    if ('refused' in spawned) {
      throw new Error(`Inert relay launch refused: ${spawned.refused}`)
    }
    if ('spawnError' in spawned) {
      throw new Error('Could not start the inert relay child')
    }
    if (spawned.daemonInstance !== channel.daemonInstance) {
      throw new Error('Inert relay launch came from a different daemon')
    }
    const { relayId, pid } = spawned
    return { channel, relayId, pid, fromSeq: 0, reattaching: false }
  }
  const row = async () => {
    const { relays } = await monitor.list()
    const [only] = relays
    if (relays.length !== 1 || !only || only.pid === null) {
      throw new Error('Expected the same single owned relay in the daemon census')
    }
    return { ...only, pid: only.pid }
  }
  return {
    launch,
    openRelay,
    row,
    monitor,
    async open(handlers: ClaudeStreamJsonConnectionHandlers) {
      const connection = await openClaudeStreamJsonConnection(
        launch,
        handlers,
        undefined,
        undefined,
        openRelay
      )
      await connection.initializationResult()
      await relayOf(connection).releaseReplay(journal)
      return connection
    },
    async restart(handlers: ClaudeStreamJsonConnectionHandlers) {
      const { relayId, pid, ackedSeq } = await row()
      const placement: StructuredProviderRelayPlacement = {
        channel: await connect(),
        relayId,
        pid,
        fromSeq: 0,
        knownReleasedThrough: ackedSeq,
        reattaching: true
      }
      const connection = await openClaudeStreamJsonConnection(
        launch,
        handlers,
        undefined,
        undefined,
        async (spec) => {
          if (spec) {
            throw new Error('A restarted reader must not launch a second child')
          }
          return placement
        }
      )
      await connection.initializationResult()
      return connection
    },
    async checkSpawnLog() {
      log.close()
      const contents = await readFile(logPath, 'utf8')
      expect(contents.includes('"event":"relay-spawned"')).toBe(true)
      expect(contents.includes(CANARY_NAME) || contents.includes(CANARY_VALUE)).toBe(false)
    }
  }
}

it('consumes more than the bounded receipt buffer of exact UUID-less duplicates and advances the daemon cursor', async () => {
  const burst = 256
  const batches = 17
  const rig = await fixture(Array.from({ length: burst }, () => dup))
  let received = 0
  const fault = vi.fn()
  const connection = await rig.open({
    onMessage: (message) => {
      if (
        message.type !== dup.type ||
        message.subtype !== dup.subtype ||
        message.text !== dup.text
      ) {
        throw new Error('An unexpected fixture message reached the consumer')
      }
      received += 1
    },
    onFault: fault
  })
  for (let batch = 1; batch <= batches; batch++) {
    await connection.setModel('inert-fixture', { timeoutMs: 4_000 })
    await vi.waitFor(() => expect(received).toBe(batch * burst), waitOptions)
  }
  expect(await relayOf(connection).detach()).toBe(true)
  expect(await rig.row()).toMatchObject({ ackedSeq: 1 + batches * (burst + 1), exit: null })
  expect(fault).not.toHaveBeenCalled()
  await rig.checkSpawnLog()
}, 20_000)

it('replays a failed handler and repeated duplicates until a restarted reader durably acknowledges them', async () => {
  const rig = await fixture([dup, dup, dup, tail])
  const observed: unknown[] = []
  const failed = Promise.withResolvers<Error>()
  const first: ClaudeStreamJsonConnection = await rig.open({
    onMessage: (message) => {
      if (observed.length > 0) {
        throw new Error('Inert application handler failed')
      }
      observed.push(message.text)
      first.pauseReading?.()
    },
    onFault: failed.resolve
  })
  await vi.waitFor(async () => expect((await rig.row()).ackedSeq).toBe(1), waitOptions)
  const { relayId, pid } = await rig.row()
  const command = first.setModel('inert-fixture', { timeoutMs: 4_000 }).catch(() => {})
  await vi.waitFor(async () => expect((await rig.row()).ackedSeq).toBe(2), waitOptions)
  first.resumeReading?.()
  expect((await failed.promise).message).toBe('Inert application handler failed')
  expect(observed).toEqual([dup.text])
  await command
  await vi.waitFor(async () => {
    expect(await rig.row()).toMatchObject({
      relayId,
      pid,
      attached: false,
      ackedSeq: 2,
      nextSeq: 7
    })
  }, waitOptions)

  const unreadable: StructuredAgentSessionSinkBarrier = {
    ok: false,
    error: new Error('Inert durable write failed')
  }
  for (const barrier of [unreadable, durable]) {
    const replayed: unknown[] = []
    const reopened = await rig.restart({ onMessage: (message) => replayed.push(message.text) })
    expect(replayed).toEqual([])
    await relayOf(reopened).releaseReplay({ ...journal, written: async () => barrier })
    expect(replayed).toEqual([dup.text, dup.text, tail.text])
    expect(await relayOf(reopened).detach()).toBe(true)
    expect(await rig.row()).toMatchObject({ relayId, pid, ackedSeq: barrier.ok ? 6 : 2 })
  }
  const afterCommit = vi.fn()
  const reopened = await rig.restart({ onMessage: afterCommit })
  await relayOf(reopened).releaseReplay(journal)
  expect(afterCommit).not.toHaveBeenCalled()
  expect(await relayOf(reopened).detach()).toBe(true)
}, 20_000)

it.each([
  [
    'well-shaped',
    { type: 'transcript_mirror', filePath: '/inert.jsonl', entries: [{ type: 'summary' }] }
  ],
  ['malformed', { type: 'transcript_mirror' }]
])(
  'does not take a %s mirror or skip over it on restart',
  async (_shape, mirror) => {
    const rig = await fixture([mirror, tail])
    const failed = Promise.withResolvers<Error>()
    const delivered = vi.fn()
    const first = await rig.open({ onMessage: delivered, onFault: failed.resolve })
    await vi.waitFor(async () => expect((await rig.row()).ackedSeq).toBe(1), waitOptions)
    const { relayId, pid } = await rig.row()
    const command = first.setModel('inert-fixture', { timeoutMs: 4_000 }).catch(() => {})
    expect((await failed.promise).message).toBe('Claude relay cannot handle transcript mirrors')
    await command

    for (let attempt = 0; attempt < 2; attempt++) {
      await vi.waitFor(async () => {
        expect(await rig.row()).toMatchObject({
          relayId,
          pid,
          attached: false,
          ackedSeq: 1,
          nextSeq: 5,
          exit: null
        })
      }, waitOptions)
      const reopened = await rig.restart({ onMessage: delivered })
      await expect(relayOf(reopened).releaseReplay(journal)).rejects.toThrow(
        'Claude relay cannot handle transcript mirrors'
      )
    }
    expect(delivered).not.toHaveBeenCalled()
  },
  20_000
)

it.each(['success', 'failure'] as const)(
  'keeps an SDK mirror store off the relay during append %s',
  async (outcome) => {
    const entry = { type: 'summary', summary: 'inert mirrored text' }
    const rig = await fixture((configDir) => [
      {
        type: 'transcript_mirror',
        filePath: join(configDir, 'projects', 'inert', `${SESSION_ID}.jsonl`),
        entries: [entry]
      },
      { type: 'result', subtype: 'success', session_id: SESSION_ID, is_error: false }
    ])
    const appendStarted = Promise.withResolvers<void>()
    const allowAppend = Promise.withResolvers<void>()
    const persisted: SessionStoreEntry[] = []
    const sessionStore: SessionStore = {
      append: async (_key, entries) => {
        appendStarted.resolve()
        await allowAppend.promise
        if (outcome === 'failure') {
          throw new Error('Inert mirror backend failed')
        }
        persisted.push(...entries)
      },
      load: async () => null
    }
    const events: unknown[] = []
    const launch = { ...rig.launch, options: { ...rig.launch.options, sessionStore } }
    const connection = await openClaudeStreamJsonConnection(
      launch,
      { onMessage: (message) => events.push(message.subtype) },
      undefined,
      undefined,
      rig.openRelay
    )
    try {
      await connection.initializationResult()
      const command = connection.setModel('inert-fixture', { timeoutMs: 4_000 })
      void command.catch(() => {})
      await appendStarted.promise
      expect(events).toEqual([])
      expect(persisted).toEqual([])
      expect((await rig.monitor.list()).relays).toEqual([])
      allowAppend.resolve()
      await command
      await vi.waitFor(() => {
        expect(events).toEqual(outcome === 'success' ? ['success'] : ['mirror_error', 'success'])
      }, waitOptions)
      expect(persisted).toEqual(outcome === 'success' ? [entry] : [])
    } finally {
      allowAppend.resolve()
      await connection.close()
    }
  },
  20_000
)

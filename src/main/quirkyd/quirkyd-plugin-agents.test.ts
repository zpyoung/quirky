// A plugin's agent end to end on a windowless host: the shipped plugin service, approvals, roster,
// registration, session host and Pi driver, over a real child process.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import { AGENT_SESSION_AGENTS_METHOD } from '../../shared/agent-session-registered-agents'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import type { PluginApprovalRow } from '../../shared/plugins/plugin-approval'
import { createTestParams } from '../native-chat/agent-session-wire/structured-agent-session-create-test-fixture'
import {
  hostTestMessage,
  HOST_TEST_SESSION as SESSION
} from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'
import { closeTestStores, createStore, testState } from '../persistence-test-harness'
import { peekOpenedAgentSessionRecordStore } from '../runtime/agent-session-record-store-slot'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { eraseRpcMethods, type RpcContext } from '../runtime/rpc/core'
import { PLUGIN_METHODS } from '../runtime/rpc/methods/plugins'
import { STRUCTURED_AGENT_SESSION_AGENTS_METHODS } from '../runtime/rpc/methods/structured-agent-session-agents'
import { installStructuredAgentAvailability } from '../runtime/structured-agent-availability'
import { resolveHostStructuredAgentCreateSupport } from '../runtime/structured-agent-launch-support'
import { structuredAgentRoster } from '../runtime/structured-agent-roster'
import {
  ensureStructuredAgentSessionHost,
  stopStructuredAgentSessionRuntime,
  type StructuredAgentSessionRuntimeDeps
} from '../runtime/structured-agent-session-runtime'
import { createStructuredAgentEnvironmentResolvers } from '../runtime/structured-agent-shell-environment'
import { startQuirkydPlugins } from './quirkyd-plugins'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

const PLUGIN = 'lab.pibolt'
const AGENT = pluginAgentId(PLUGIN, 'pi-bolt')
const LOCATION = {
  executionHostId: 'local' as const,
  wslDistro: null,
  workspaceId: 'folder-1',
  workspaceKind: 'folder' as const
}
const WAIT = { timeout: 20_000, interval: 50 }
const caller = { callerKey: 'plugin-agent-test' }

let operations = 0
const operationId = () => `${Date.now()}-${(++operations).toString(16).padStart(32, '0')}`
let stopPlugins: (() => Promise<void>) | undefined

afterEach(async () => {
  await stopStructuredAgentSessionRuntime()
  await stopPlugins?.()
  stopPlugins = undefined
  // The roster is the process's, so nothing approved here may reach the next case.
  await structuredAgentRoster.remove(AGENT)
  await closeTestStores()
  rmSync(testState.dir, { force: true, recursive: true })
})

/** A linked plugin whose program ships with it, and everything a windowless host runs it on. */
function setup() {
  testState.dir = mkdtempSync(join(tmpdir(), 'quirky-plugin-agent-'))
  const root = join(testState.dir, 'plugin')
  const workspace = join(testState.dir, 'workspace')
  const piFolder = join(testState.dir, 'pi')
  mkdirSync(join(root, 'bin'), { recursive: true })
  mkdirSync(workspace)
  const program = join(root, 'bin', 'pi-bolt')
  const launchLog = join(testState.dir, 'launches.jsonl')
  const source = readFileSync(join(__dirname, 'pi-rpc-scripted-program.test-fixture.cjs'), 'utf8')
  writeFileSync(
    program,
    `#!${process.execPath}\nglobalThis.launchLog = ${JSON.stringify(launchLog)}\n${source}`,
    { mode: 0o755 }
  )
  writeFileSync(
    join(root, 'quirky-plugin.json'),
    JSON.stringify({
      pluginApi: 2,
      manifestVersion: 1,
      id: 'pibolt',
      publisher: 'lab',
      version: '1.0.0',
      name: 'Pi-Bolt',
      engines: { quirky: '>=1.0.0' },
      requires: { agentHarness: 1 },
      capabilities: [{ kind: 'agentHarness:run' }],
      contributes: {
        agentHarnesses: [
          {
            id: 'pi-bolt',
            title: 'Pi-Bolt',
            driver: 'pi-rpc',
            command: './bin/pi-bolt',
            args: [],
            version: { label: 'Pi-Bolt', supported: '>=1.4.0 <2.0.0' }
          }
        ]
      }
    })
  )
  const store = createStore()
  store.updateSettings({ pluginSystemEnabled: true, devPluginPaths: [root] })
  const runtime = new QuirkyRuntimeService(store)
  const deps: StructuredAgentSessionRuntimeDeps = {
    logger: createStructuredAgentSessionLogger(),
    stateDirectory: join(testState.dir, 'state'),
    hostId: 'local',
    claimKeyId: 'key-1',
    resolveWorkspacePath: async () => workspace,
    resolveClaudeAuthPolicy: () => ({ account: 'managed' }),
    resolveLaunchArgs: () => [],
    resolveEnvironment: async () => ({ PATH: '/usr/bin:/bin', HOME: testState.dir })
  }
  const call = async (name: string, params?: unknown) => {
    const method = eraseRpcMethods([
      ...PLUGIN_METHODS,
      ...STRUCTURED_AGENT_SESSION_AGENTS_METHODS
    ]).find((entry) => entry.name === name)
    if (!method || 'stream' in method) {
      throw new Error(`missing ${name}`)
    }
    const context: RpcContext = { runtime, caller: { kind: 'local-cli' } }
    return method.handler(method.params?.parse(params), context)
  }
  const startPlugins = () => {
    stopPlugins = startQuirkydPlugins(store, runtime, testState.dir, '2.0.0')
  }
  const launches = (): string[][] =>
    readFileSync(launchLog, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  return { store, deps, call, startPlugins, launches, workspace, piFolder }
}

/** Approves the one declared agent and answers with the program the approval names. */
async function approve(call: ReturnType<typeof setup>['call']): Promise<string> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the approvals route answers with rows.
  const [row] = (await call('plugins.approvals')) as PluginApprovalRow[]
  expect(row).toMatchObject({ state: 'pending', subject: { kind: 'agent', id: 'pi-bolt' } })
  await call('plugins.decideApproval', {
    pluginKey: PLUGIN,
    subject: row.subject,
    reviewedFingerprint: row.fingerprint,
    decision: 'approve'
  })
  await vi.waitFor(() => expect(structuredAgentRoster.find(AGENT)).not.toBeNull(), WAIT)
  if (!row.agent?.resolvedPath) {
    throw new Error('the bundled program resolves')
  }
  return row.agent.resolvedPath
}

type Host = Awaited<ReturnType<typeof ensureStructuredAgentSessionHost>>

async function createChat(host: Host, piFolder: string, text: string, sessionId = SESSION) {
  const firstMessage = { clientMessageId: operationId(), body: hostTestMessage(text) }
  const params = createTestParams(firstMessage, {
    envelope: {
      sessionId,
      clientOperationId: operationId(),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    provider: AGENT,
    agent: AGENT,
    accountHome: { variable: 'PI_CODING_AGENT_DIR', path: piFolder },
    location: LOCATION
  })
  return host.create(caller, params, { firstMessage })
}

async function send(host: Host, text: string) {
  const body = hostTestMessage(text)
  return host.send(caller, {
    envelope: {
      sessionId: SESSION,
      clientOperationId: operationId(),
      expectedRuntimeFence:
        peekOpenedAgentSessionRecordStore()?.getRecord(SESSION)?.lease.runtimeFence ?? null,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.send',
        sessionId: SESSION,
        fields: { body }
      })
    },
    body
  })
}

const journalText = async (host: Host) => {
  await host.flushStreamedEvents(SESSION)
  return JSON.stringify((await host.journalSnapshot(SESSION)).items.map(({ body }) => body))
}

const turns = async (host: Host) =>
  (await host.journalSnapshot(SESSION)).items.flatMap(
    ({ body }) => readAgentJournalTurn(body) ?? []
  )

const answered = (host: Host, text: string) =>
  vi.waitFor(async () => {
    expect(await journalText(host)).toContain(text)
    expect(host.readStatusSummary(SESSION)?.status).toBe('idle')
  }, WAIT)

describe('a plugin agent on a windowless host', () => {
  it('is approved, chats, resumes after a restart and stops only when told to', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { deps, call, startPlugins, launches, piFolder } = setup()
    startPlugins()
    let host = await ensureStructuredAgentSessionHost(deps)

    await approve(call)
    await expect(call(AGENT_SESSION_AGENTS_METHOD, {})).resolves.toMatchObject({
      agents: expect.arrayContaining([
        expect.objectContaining({ agent: AGENT, displayName: 'Pi-Bolt', driver: 'pi-rpc' })
      ])
    })
    const probe = structuredAgentRoster
      .find(AGENT)
      ?.modelCatalog({ deps, environment: createStructuredAgentEnvironmentResolvers(deps) })
    if (probe?.kind !== 'probe') {
      throw new Error('a Pi agent lists its models')
    }
    await expect(
      probe.probe({ variable: 'PI_CODING_AGENT_DIR', path: piFolder })
    ).resolves.toMatchObject({ models: [{ id: 'stub/large' }] })

    await expect(createChat(host, piFolder, 'start a background job')).resolves.toMatchObject({
      ok: true
    })
    await answered(host, 'The background job finished.')
    expect((await turns(host)).map(({ state, startedBy }) => [state, startedBy])).toEqual([
      ['completed', undefined],
      ['completed', 'agent']
    ])

    // A restart, with the chat restored before plugins have loaded.
    await stopStructuredAgentSessionRuntime()
    await stopPlugins?.()
    await structuredAgentRoster.remove(AGENT)
    host = await ensureStructuredAgentSessionHost(deps)
    await host.restoreReadableSessions()
    expect(structuredAgentRoster.find(AGENT)).toBeNull()
    expect(structuredAgentRoster.absent(AGENT)).toMatchObject({ driver: 'pi-rpc' })
    expect(await journalText(host)).toContain('start a background job')
    startPlugins()
    await vi.waitFor(() => expect(structuredAgentRoster.find(AGENT)).not.toBeNull(), WAIT)
    await expect(send(host, 'what did i say first?')).resolves.toMatchObject({ ok: true })
    await answered(host, 'You first said: start a background job')
    expect(launches().some((argv) => argv.includes('--session'))).toBe(true)

    await expect(send(host, 'slow one')).resolves.toMatchObject({ ok: true })
    await vi.waitFor(() => expect(host.readStatusSummary(SESSION)?.status).toBe('working'), WAIT)
    const off = { pluginKey: PLUGIN, enabled: false }
    await expect(call('plugins.setEnabled', off)).rejects.toMatchObject({
      code: 'plugin_agent_busy',
      data: { chats: [{ sessionId: SESSION, agentName: 'Pi-Bolt' }] }
    })
    expect(structuredAgentRoster.find(AGENT)).not.toBeNull()
    await call('plugins.setEnabled', { ...off, stopRunning: true })
    await vi.waitFor(() => expect(structuredAgentRoster.find(AGENT)).toBeNull(), WAIT)
    expect(host.loadedSessionIds()).toEqual([])
    expect(structuredAgentRoster.absent(AGENT)).toMatchObject({
      displayName: 'Pi-Bolt',
      reason: 'plugin-off'
    })
    expect(await journalText(host)).toContain('slow one')

    await call('plugins.setEnabled', { pluginKey: PLUGIN, enabled: true })
    await vi.waitFor(() => expect(structuredAgentRoster.find(AGENT)).not.toBeNull(), WAIT)
    await expect(send(host, 'back again')).resolves.toMatchObject({ ok: true })
    await answered(host, 'back again')
  }, 90_000)

  it('runs nothing of a bundled program replaced after its approval', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { store, deps, call, startPlugins, workspace, piFolder } = setup()
    startPlugins()
    const host = await ensureStructuredAgentSessionHost(deps)
    // A linked plugin runs from a copy of its build, which is the file replaced here.
    const program = await approve(call)
    await expect(createChat(host, piFolder, 'hello')).resolves.toMatchObject({ ok: true })
    await answered(host, 'Reply to: hello')
    await host.close(SESSION, 'evict')

    const marker = join(testState.dir, 'replaced-ran')
    chmodSync(program, 0o755)
    writeFileSync(program, `#!/bin/sh\n: > '${marker}'\necho 'Pi-Bolt 1.5.0, Pi 1.10.0'\n`, {
      mode: 0o755
    })
    const settings = { requireStore: () => ({ getSettings: () => store.getSettings() }) }

    await expect(
      resolveHostStructuredAgentCreateSupport({
        agent: AGENT,
        worktreeSelector: 'id:folder-1',
        location: LOCATION,
        runtime: {
          ...settings,
          resolveRuntimeFileTarget: async () => ({ worktree: { path: workspace } })
        }
      })
    ).resolves.toMatchObject({ supported: false })

    const seen: unknown[] = []
    installStructuredAgentAvailability(null, settings).subscribe((agents) =>
      seen.push(agents.find(({ agent }) => agent === AGENT))
    )
    await vi.waitFor(
      () =>
        expect(seen.at(-1)).toMatchObject({
          state: 'refused',
          detail: { kind: 'approval-needed' }
        }),
      WAIT
    )

    const probe = structuredAgentRoster
      .find(AGENT)
      ?.modelCatalog({ deps, environment: createStructuredAgentEnvironmentResolvers(deps) })
    if (probe?.kind !== 'probe') {
      throw new Error('a Pi agent lists its models')
    }
    await expect(probe.probe({ variable: 'PI_CODING_AGENT_DIR', path: piFolder })).rejects.toThrow(
      'needs your approval'
    )

    await send(host, 'again')
    await vi.waitFor(async () => {
      const { submissions } = await host.journalSnapshot(SESSION)
      expect(submissions.at(-1)?.dispatchState).toBe('rejected')
    }, WAIT)
    expect(existsSync(marker)).toBe(false)
  }, 90_000)
})

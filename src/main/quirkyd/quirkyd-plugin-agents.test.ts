// A plugin's agent end to end on a windowless host: the shipped plugin service, approvals, roster,
// registration, session host and Pi driver, over a real child process.

import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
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
import { hashPluginTree } from '../plugins/plugin-content-hash'
import { getUserPluginsDir } from '../plugins/plugin-discovery'
import { installPluginFromLocalPath } from '../plugins/plugin-install'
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

/** Writes what `quirky plugin dev` leaves: the build under its hash, then the marker naming it. */
async function publishBuild(root: string) {
  const metadata = join(root, '.quirky')
  const stage = join(metadata, 'stage')
  for (const file of ['quirky-plugin.json', 'bin/pi-bolt', 'icon.svg']) {
    cpSync(join(root, file), join(stage, file))
  }
  const tree = await hashPluginTree(stage)
  if (!tree.ok) {
    throw new Error(tree.error)
  }
  mkdirSync(join(metadata, 'builds'), { recursive: true })
  renameSync(stage, join(metadata, 'builds', tree.hash))
  const marker = { format: 1, pluginKey: PLUGIN, hash: tree.hash }
  writeFileSync(join(metadata, 'ready.tmp'), JSON.stringify(marker))
  renameSync(join(metadata, 'ready.tmp'), join(metadata, 'ready.json'))
}

/** A linked plugin whose program ships with it, and everything a windowless host runs it on. */
function setup({ chatView = false, extension = false } = {}) {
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
  writeFileSync(join(root, 'icon.svg'), '<svg/>')
  if (extension) {
    writeFileSync(join(root, 'extension.mjs'), 'export default () => {}')
  }
  if (chatView) {
    mkdirSync(join(root, 'view'))
    writeFileSync(join(root, 'view', 'index.mjs'), 'export default 1')
  }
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
      requires: { agentHarness: 1, ...(chatView ? { chatView: 1 } : {}) },
      capabilities: [
        { kind: 'agentHarness:run' },
        ...(chatView ? [{ kind: 'chatView:appCode' }] : [])
      ],
      contributes: {
        ...(chatView
          ? {
              chatViews: [
                { id: 'board', title: 'Board', entry: 'view/index.mjs', defaultFor: ['pi-bolt'] }
              ]
            }
          : {}),
        agentHarnesses: [
          {
            id: 'pi-bolt',
            title: 'Pi-Bolt',
            icon: 'icon.svg',
            driver: 'pi-rpc',
            command: './bin/pi-bolt',
            args: [],
            version: { label: 'Pi-Bolt', supported: '>=1.4.0 <2.0.0' },
            ...(extension
              ? { extension: { entry: 'extension.mjs', modules: ['run-summary'] } }
              : {})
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
  const install = async () => {
    store.updateSettings({ devPluginPaths: [] })
    const pluginsDir = getUserPluginsDir(testState.dir)
    await expect(
      installPluginFromLocalPath({ pluginsDir, sourcePath: root, hostVersion: '2.0.0' })
    ).resolves.toMatchObject({ ok: true })
  }
  /** Chats started over RPC, each one a process of its own; version checks aren't. */
  const chatProcesses = () => launches().filter((argv) => argv.includes('--mode')).length
  const supportsNewChat = () =>
    resolveHostStructuredAgentCreateSupport({
      agent: AGENT,
      worktreeSelector: 'id:folder-1',
      location: LOCATION,
      runtime: {
        requireStore: () => ({ getSettings: () => store.getSettings() }),
        resolveRuntimeFileTarget: async () => ({ worktree: { path: workspace } })
      }
    })
  return {
    root,
    store,
    deps,
    call,
    startPlugins,
    install,
    launches,
    chatProcesses,
    supportsNewChat,
    piFolder
  }
}

/** Links `root` the way `quirky plugin link` does, which binds the folder to the plugin's name. */
async function link(call: ReturnType<typeof setup>['call'], path: string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a preview answers with the folder's hash.
  const { hash } = (await call('plugins.manage', {
    action: 'preview',
    source: { kind: 'folder', path }
  })) as { hash: string }
  const request = { action: 'link', path, pluginKey: PLUGIN, hash, expectedGeneration: null }
  await expect(call('plugins.manage', request)).resolves.not.toMatchObject({ conflict: true })
}

async function agentRow(call: ReturnType<typeof setup>['call']) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the approvals route answers with rows.
  const rows = (await call('plugins.approvals')) as PluginApprovalRow[]
  return rows.find(({ subject }) => subject.kind === 'agent')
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

  it('starts a chat with the modules turned on from the command line, and without them once off', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { deps, call, startPlugins, launches, piFolder } = setup({ extension: true })
    startPlugins()
    const host = await ensureStructuredAgentSessionHost(deps)
    await approve(call)
    const decide = async (decision: Record<string, unknown>) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the approvals route answers with rows.
      const rows = (await call('plugins.approvals', { extensions: true })) as PluginApprovalRow[]
      const row = rows.find(({ subject }) => subject.kind === 'extension')
      return call('plugins.decideApproval', {
        pluginKey: PLUGIN,
        subject: row?.subject,
        reviewedFingerprint: row?.fingerprint,
        ...decision
      })
    }
    const extensionOf = (argv: string[] | undefined) =>
      argv?.includes('-e') ? argv[argv.indexOf('-e') + 1] : undefined
    const lastChat = () =>
      launches().findLast((argv) => argv.includes('--mode') && !argv.includes('--no-session'))

    await decide({ decision: 'approve', modules: ['run-summary'], allowUntested: true })
    await expect(createChat(host, piFolder, 'hello')).resolves.toMatchObject({ ok: true })
    await answered(host, 'Reply to: hello')
    const copy = extensionOf(lastChat())
    expect(copy?.startsWith(join(deps.stateDirectory, 'harness-extensions'))).toBe(true)
    expect(readFileSync(copy ?? '', 'utf8')).toBe('export default () => {}')

    await host.close(SESSION, 'evict')
    await decide({ decision: 'decline' })
    await expect(send(host, 'again')).resolves.toMatchObject({ ok: true })
    await answered(host, 'You first said: hello')
    expect(extensionOf(lastChat())).toBeUndefined()
  }, 90_000)

  it('runs nothing of a bundled program replaced after its approval', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { store, deps, call, startPlugins, install, supportsNewChat, piFolder } = setup()
    // Installed: a linked plugin's checked copy changing rejects the whole plugin instead.
    await install()
    startPlugins()
    const host = await ensureStructuredAgentSessionHost(deps)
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
    // Makes quirkyd read its plugins again, so the reason below holds after any late read.
    store.updateSettings({ pluginViewsOff: {} }, { notifyListeners: true })
    await call('plugins.list')
    await expect(call('plugins.approvals')).resolves.toMatchObject([{ state: 'changed' }])

    await expect(supportsNewChat()).resolves.toMatchObject({ supported: false })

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

  it.each(['folder', 'marker'] as const)(
    'leaves a running turn alone while a linked %s changes under it',
    async (linked) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const chatView = linked === 'folder'
      const fixture = setup({ chatView })
      const { root, store, deps, call, startPlugins, chatProcesses, piFolder } = fixture
      if (linked === 'marker') {
        await publishBuild(root)
      }
      store.updateSettings({ devPluginPaths: [] })
      startPlugins()
      const host = await ensureStructuredAgentSessionHost(deps)
      await link(call, root)
      let program = await approve(call)
      await expect(createChat(host, piFolder, 'hello')).resolves.toMatchObject({ ok: true })
      await answered(host, 'Reply to: hello')
      await expect(send(host, 'slow one')).resolves.toMatchObject({ ok: true })
      await vi.waitFor(() => expect(host.readStatusSummary(SESSION)?.status).toBe('working'), WAIT)
      const running = chatProcesses()
      const removed = vi.spyOn(structuredAgentRoster, 'remove')
      onTestFinished(() => removed.mockRestore())

      const reread = () => {
        store.updateSettings({ pluginViewsOff: {} }, { notifyListeners: true })
        return call('plugins.list')
      }
      const untouched = async (approval: 'approved' | 'changed') => {
        expect(removed).not.toHaveBeenCalled()
        expect(host.loadedSessionIds()).toEqual([SESSION])
        expect(host.readStatusSummary(SESSION)?.status).toBe('working')
        await expect(call(AGENT_SESSION_AGENTS_METHOD, {})).resolves.toMatchObject({
          agents: expect.arrayContaining([expect.objectContaining({ agent: AGENT })])
        })
        await expect(fixture.supportsNewChat()).resolves.toMatchObject({
          supported: approval === 'approved'
        })
      }
      const changes = async (edit: () => void, approval: 'approved' | 'changed') => {
        edit()
        if (linked === 'marker') {
          await publishBuild(root)
        }
        await reread()
        await vi.waitFor(async () => {
          const row = await agentRow(call)
          expect(row?.agent?.resolvedPath).not.toBe(program)
          program = row?.agent?.resolvedPath ?? program
          expect(row?.state).toBe(approval)
        }, WAIT)
        await untouched(approval)
      }
      /** Something an editor or a build is partway through, which leaves the plugin unreadable. */
      const passes = async (halfway: () => void, done: () => unknown) => {
        halfway()
        await expect(reread()).resolves.toMatchObject([{ reloadError: expect.any(String) }])
        await untouched('approved')
        await done()
        await reread()
      }

      if (linked === 'folder') {
        const manifest = join(root, 'quirky-plugin.json')
        const whole = readFileSync(manifest)
        await passes(
          () => writeFileSync(manifest, '{"pluginApi"'),
          () => writeFileSync(manifest, whole)
        )
        await changes(() => writeFileSync(join(root, 'README.md'), 'Read me.'), 'approved')
        await changes(
          () => writeFileSync(join(root, 'view', 'index.mjs'), 'export default 2'),
          'approved'
        )
      } else {
        const builds = join(root, '.quirky')
        await passes(
          () => rmSync(builds, { recursive: true }),
          () => publishBuild(root)
        )
      }
      await changes(() => writeFileSync(join(root, 'icon.svg'), '<svg />'), 'approved')
      await changes(() => appendFileSync(join(root, 'bin', 'pi-bolt'), '\n// edited\n'), 'changed')

      writeFileSync(join(piFolder, 'finish'), '')
      await answered(host, 'Finished after all.')
      expect((await turns(host)).map(({ state }) => state)).toEqual(['completed', 'completed'])
      expect(chatProcesses()).toBe(running)
    },
    90_000
  )
})

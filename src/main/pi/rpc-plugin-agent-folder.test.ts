import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nativeChatShellEnvironmentPolicy } from '../../shared/native-chat-shell-environment'
import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import type { PluginApprovalSettings } from '../../shared/plugins/plugin-approval'
import { fingerprintPluginConsent } from '../../shared/plugins/plugin-consent-fingerprint'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../native-chat/agent-session-journal/journal-host-database-test-support'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import { closeTestStores, createStore, testState } from '../persistence-test-harness'
import { installPluginAgentRegistration } from '../plugins/plugin-agent-registration'
import { createPluginApprovals } from '../plugins/plugin-approvals'
import type { ValidDiscoveredPlugin } from '../plugins/plugin-discovery'
import { bindPluginOwner } from '../plugins/plugin-owner'
import { PluginService } from '../plugins/plugin-service'
import { openTestAgentSessionRecordStore } from '../runtime/agent-session-record-store-test-harness'
import type * as PluginRpcModule from '../runtime/rpc/methods/plugins'
import { resolveHostStructuredAgentLaunchEnvironment } from '../runtime/structured-agent-launch-support'
import { createStructuredAgentRoster } from '../runtime/structured-agent-roster'
import type {
  StructuredAgentAccountHomeServices,
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeRegistration
} from '../runtime/structured-agent-runtime-registration-types'
import { createStructuredAgentSessionDispatchFollowUps } from '../runtime/structured-agent-session-dispatch-followups'
import type { StructuredAgentSessionRuntimeDeps } from '../runtime/structured-agent-session-runtime'
import { createStructuredAgentEnvironmentResolvers } from '../runtime/structured-agent-shell-environment'
import type * as LoginShellEnvironmentModule from '../startup/login-shell-environment'
import { installPluginPiFolderSettings } from './rpc-plugin-agent-folder'
import { PI_RPC_RUNTIME_METADATA } from './rpc-runtime-metadata'
import { pluginPiRpcRuntimeRegistration } from './rpc-runtime-registration'

const shell = vi.hoisted((): { env: Record<string, string> } => ({ env: {} }))
vi.mock('../startup/login-shell-environment', async (importOriginal) => ({
  ...(await importOriginal<typeof LoginShellEnvironmentModule>()),
  resolveLoginShellEnvironment: async () => shell.env
}))
vi.mock('../runtime/rpc/methods/plugins', async (importOriginal) => ({
  ...(await importOriginal<typeof PluginRpcModule>()),
  setPluginServiceForRpc: vi.fn()
}))

const PLUGIN = 'lab.pibolt'
const AGENT = pluginAgentId(PLUGIN, 'agent')
const SESSION = 'session-pi-folder'
const DEFAULT_FOLDER = join(homedir(), '.pi', 'agent')

/** Notes the Pi folder each run was given, in a file named for its first argument. */
const PROGRAM = `#!/bin/sh
printf '%s' "$PI_CODING_AGENT_DIR" > "$0$1.folder"
echo 'Pi-Bolt 1.5.0'
echo 'provider model context max-out thinking images'
echo 'anthropic claude 200K 64K yes yes'
`

let root: string
let program: string
const cleanups: (() => Promise<void> | void)[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'quirky-pi-folder-'))
  program = join(root, 'plugin', 'bin', 'agent')
  shell.env = { PATH: '/usr/bin:/bin' }
  vi.stubEnv('PI_CODING_AGENT_DIR', '')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  installPluginPiFolderSettings(() => ({}))
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  await closeProviderTimelineRigs()
  closeTestJournalHostDatabases()
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

/** An approved `pi-rpc` plugin agent as the host runs it, and the folder its dialog names. */
async function approvedAgent() {
  const rootDir = join(root, 'plugin')
  await mkdir(join(rootDir, 'bin'), { recursive: true })
  await writeFile(program, PROGRAM)
  await chmod(program, 0o755)
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 1,
    pluginApi: 2,
    id: 'pibolt',
    publisher: 'lab',
    name: 'Pi-Bolt',
    version: '1.0.0',
    engines: { quirky: '>=1.0.0' },
    requires: { agentHarness: 1 },
    capabilities: [{ kind: 'agentHarness:run' }],
    contributes: {
      agentHarnesses: [
        {
          id: 'agent',
          title: 'Pi-Bolt',
          driver: 'pi-rpc',
          command: './bin/agent',
          args: [],
          version: { label: 'Pi-Bolt', supported: '>=1.4.0' }
        }
      ]
    }
  })
  const plugin: ValidDiscoveredPlugin = {
    pluginKey: PLUGIN,
    rootDir,
    manifest,
    consentFingerprint: fingerprintPluginConsent(manifest, rootDir),
    contentHash: null,
    isDev: false
  }
  let stored: PluginApprovalSettings = {}
  const approvals = createPluginApprovals({
    options: {
      approvalStore: {
        read: () => stored,
        write: (next) => {
          stored = next
        }
      },
      resolveLoginShellEnv: async () => shell.env
    },
    getDiscovered: () => [plugin],
    findValidPlugin: () => plugin,
    activationState: () => 'approved',
    onChanged: () => () => {}
  })
  const [row] = await approvals.rows()
  await approvals.decide({
    pluginKey: PLUGIN,
    subject: row.subject,
    reviewedFingerprint: row.fingerprint ?? '',
    decision: 'approve'
  })
  const roster = createStructuredAgentRoster()
  const installed = installPluginAgentRegistration({
    approvals,
    roster,
    createPiRpcRegistration: (profile) => pluginPiRpcRuntimeRegistration(profile, { plugins: null })
  })
  cleanups.push(installed.dispose)
  await installed.reconcile()
  const registration = roster.find(AGENT)
  if (!registration) {
    throw new Error('the approved agent did not join')
  }
  const sharedFolder = (await approvals.rows())[0].agent?.sharedFolder
  return { registration, sharedFolder }
}

type ShellSettings = Parameters<typeof resolveHostStructuredAgentLaunchEnvironment>[1]

/** Saves `settings` and binds the plugin owner over them, as both hosts do. */
function bindOwner(settings: ShellSettings): void {
  testState.dir = join(root, 'profile')
  const store = createStore()
  store.updateSettings(settings)
  const service = new PluginService({
    userDataPath: testState.dir,
    hostVersion: '1.0.0',
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => [],
    getPluginConsents: () => ({}),
    getDevPluginPaths: () => []
  })
  cleanups.push(() => service.dispose())
  bindPluginOwner(store, service)
}

async function runtimeContext(settings: ShellSettings): Promise<StructuredAgentAdapterContext> {
  const stateDirectory = join(root, 'state')
  const logger = { warn: vi.fn(), error: vi.fn() }
  const deps: StructuredAgentSessionRuntimeDeps = {
    stateDirectory,
    hostId: 'local',
    claimKeyId: 'key-1',
    resolveWorkspacePath: async () => root,
    resolveLaunchArgs: () => [],
    resolveClaudeAuthPolicy: () => {
      throw new Error('not a Claude chat')
    },
    readProcessStartTime: async () => 12345,
    logger
  }
  return {
    deps,
    journalDatabase: openTestJournalHostDatabase(stateDirectory),
    store: await openTestAgentSessionRecordStore(stateDirectory),
    environment: createStructuredAgentEnvironmentResolvers({
      resolveEnvironment: async () => shell.env,
      resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(settings)
    }),
    deliverLifecycle: () => {},
    followUps: createStructuredAgentSessionDispatchFollowUps({ host: () => null, logger }),
    host: () => null
  }
}

const services: StructuredAgentAccountHomeServices = {
  getClaudeConfigDirectory: vi.fn(),
  prepareCodexLaunchHome: vi.fn(),
  readCodexLaunchHome: vi.fn(),
  workspaceTrustSettings: vi.fn(),
  stateDirectory: '/unused'
}

/** The account home a new chat or a listing pins, given the agent's environment from Settings. */
async function accountHome(
  registration: Pick<StructuredAgentRuntimeRegistration, 'resolveAccountHome'>,
  launchEnv: Record<string, string>
) {
  return registration.resolveAccountHome(
    { launchEnv, location: null, purpose: 'read', workspacePath: null },
    services
  )
}

/** Starts a chat that pins `folder`, lists models under it, and checks the version. */
async function runEverything(
  registration: StructuredAgentRuntimeRegistration,
  home: Awaited<ReturnType<typeof accountHome>>,
  settings: ShellSettings = {}
) {
  const context = await runtimeContext(settings)
  await context.store.reserveOwner({
    sessionId: SESSION,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder-1',
      workspaceKind: 'folder'
    },
    provider: AGENT,
    accountHome: home,
    expectedFence: null,
    spawnToken: 'spawn-1',
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: {
      callerKey: 'client-1',
      operationId: '1800000000000-00000000000000000000000000000001',
      fingerprint: 'create'
    },
    now: 1_800_000_000_000
  })
  const ran = (argument: string) => readFileSync(`${program}${argument}.folder`, 'utf8')

  const env = await resolveHostStructuredAgentLaunchEnvironment(AGENT, settings)
  await expect(registration.declaredLaunchCheck?.({ env, cwd: root })).resolves.toBeNull()
  const versionCheck = ran('--version')

  const catalog = registration.modelCatalog(context)
  if (catalog.kind !== 'probe') {
    throw new Error('the agent lists through a probe')
  }
  await catalog.probe(home, { workspacePath: root })
  const listing = ran('--list-models')

  const rig = await openProviderTimelineRig({ agent: AGENT, sessionId: SESSION })
  const adapter = registration.createAdapter(context)
  cleanups.push(async () => {
    await adapter.closeAll().catch(() => {})
  })
  // The script speaks no RPC, so only what it was started with is of interest.
  await adapter
    .acquire({
      identity: {
        sessionId: SESSION,
        workspaceId: 'folder-1',
        hostId: 'local',
        agent: AGENT,
        providerHandle: null
      },
      fence: 1,
      spawnToken: 'spawn-1',
      events: rig.eventSink
    })
    .catch(() => {})
  const chat = await vi.waitFor(() => {
    const folder = ran('--mode')
    expect(folder).not.toBe('')
    return folder
  })

  return { versionCheck, listing, chat }
}

const everywhere = (folder: string) => ({ versionCheck: folder, listing: folder, chat: folder })

describe('the Pi folder of a plugin agent', () => {
  it('is the login shell’s for the dialog, a new chat, the listing and the version check', async () => {
    const folder = join(root, 'shell-pi')
    shell.env.PI_CODING_AGENT_DIR = folder
    const { registration, sharedFolder } = await approvedAgent()

    const home = await accountHome(registration, {})

    expect(sharedFolder).toBe(folder)
    expect(home).toEqual({ variable: 'PI_CODING_AGENT_DIR', path: folder })
    await expect(runEverything(registration, home)).resolves.toEqual(everywhere(folder))
  })

  it('is ~/.pi/agent for all of them when neither names one', async () => {
    const { registration, sharedFolder } = await approvedAgent()

    const home = await accountHome(registration, {})

    expect(sharedFolder).toBe(DEFAULT_FOLDER)
    expect(home).toEqual({ variable: 'PI_CODING_AGENT_DIR', path: DEFAULT_FOLDER })
    await expect(runEverything(registration, home)).resolves.toEqual(everywhere(DEFAULT_FOLDER))
  })

  it('is the one Settings names for the agent, over the login shell’s', async () => {
    shell.env.PI_CODING_AGENT_DIR = join(root, 'shell-pi')
    const folder = join(root, 'settings-pi')
    const agentEnv = { PI_CODING_AGENT_DIR: folder }
    const agentDefaultEnv: Record<string, Record<string, string>> = { [AGENT]: agentEnv }
    installPluginPiFolderSettings(() => ({ agentDefaultEnv }))
    const { registration, sharedFolder } = await approvedAgent()

    const home = await accountHome(registration, agentEnv)

    expect(sharedFolder).toBe(folder)
    expect(home).toEqual({ variable: 'PI_CODING_AGENT_DIR', path: folder })
    await expect(runEverything(registration, home)).resolves.toEqual(everywhere(folder))
  })

  it.each([
    ['is not one a chat inherits', [], () => DEFAULT_FOLDER],
    ['is listed for chats', ['PI_CODING_AGENT_DIR'], () => join(root, 'shell-pi')]
  ])('follows the owner’s shell policy when the variable %s', async (_name, names, expected) => {
    shell.env.PI_CODING_AGENT_DIR = join(root, 'shell-pi')
    const settings = {
      nativeChatInheritShellEnvironment: false,
      nativeChatShellEnvironmentVariables: names
    }
    bindOwner(settings)
    const { registration, sharedFolder } = await approvedAgent()

    const home = await accountHome(registration, {})

    expect(sharedFolder).toBe(expected())
    expect(home).toEqual({ variable: 'PI_CODING_AGENT_DIR', path: expected() })
    await expect(runEverything(registration, home, settings)).resolves.toEqual(
      everywhere(expected())
    )
  })

  it('stays the folder a chat already stored', async () => {
    shell.env.PI_CODING_AGENT_DIR = join(root, 'shell-pi')
    const { registration } = await approvedAgent()
    const stored = join(root, 'stored-pi')

    const ran = await runEverything(registration, {
      variable: 'PI_CODING_AGENT_DIR',
      path: stored
    })

    expect(ran.chat).toBe(stored)
  })

  it.each([
    ['only in the shell', true, {}, DEFAULT_FOLDER],
    ['in Settings', true, { PI_CODING_AGENT_DIR: '/settings/pi' }, '/settings/pi'],
    ['nowhere', false, {}, DEFAULT_FOLDER]
  ])(
    'leaves built-in Pi as it was with a folder %s',
    async (_where, inShell, launchEnv, expected) => {
      if (inShell) {
        shell.env.PI_CODING_AGENT_DIR = join(root, 'shell-pi')
      }

      await expect(accountHome(PI_RPC_RUNTIME_METADATA, launchEnv)).resolves.toEqual({
        variable: 'PI_CODING_AGENT_DIR',
        path: expected
      })
    }
  )
})

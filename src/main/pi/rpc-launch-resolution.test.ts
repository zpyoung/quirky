import {
  createPiRpcLaunchResolver,
  sharedSkillLaunchFixture,
  TEST_QUIRKY_BUNDLE_LINKS,
  TEST_SHARED_SKILL_BUNDLE
} from '../runtime/structured-agent-launch-composition.test-support'
import {
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  type NativeChatVisualsLaunch
} from '../native-chat/native-chat-visuals-delivery'
import type { PrepareSharedSkills } from '../native-chat/shared-skills/shared-skill-launch'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import type { AgentSessionPeerOf } from '../../shared/consult/consult-peer-record'
import type { DelegatedTaskGrant } from '../../shared/delegation/delegated-task'
import type { AgentSessionJournalIdentity } from '../../shared/agent-session-journal-types'
import type { AgentSessionProviderHandleLink } from '../../shared/agent-session-provider-handle'
import { agentSessionProviderHandleKey } from '../../shared/agent-session-provider-handle'
import { closeTestJournalHostDatabase } from '../native-chat/agent-session-journal/journal-host-database-test-support'
import { openTestAgentSessionRecordStore } from '../runtime/agent-session-record-store-test-harness'
import { buildPiRpcLaunch } from './rpc-launch'
import { piRpcLaunchPart, piRpcProviderLink } from './rpc-launch-resolution'
import type { PiRpcAgentProfile } from './rpc-agent-profile'

const probeVersion = vi.fn(async (..._input: unknown[]) => true)

const identity: AgentSessionJournalIdentity = {
  sessionId: 'session-pi-resolve',
  workspaceId: 'folder-1',
  hostId: 'local',
  agent: 'pi',
  providerHandle: null
}
let root: string
beforeEach(async () => {
  probeVersion.mockReset().mockResolvedValue(true)
  root = await mkdtemp(join(tmpdir(), 'quirky-pi-resolver-'))
})
afterEach(async () => {
  closeTestJournalHostDatabase(root)
  await rm(root, { recursive: true, force: true })
})

async function setup() {
  const store = await openTestAgentSessionRecordStore(root)
  const { record } = await store.reserveOwner({
    sessionId: identity.sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder-1',
      workspaceKind: 'folder'
    },
    provider: 'pi',
    accountHome: { variable: 'PI_CODING_AGENT_DIR', path: '/host/account' },
    expectedFence: null,
    spawnToken: 'spawn-pi',
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: {
      callerKey: 'client-1',
      operationId: '1800000000000-00000000000000000000000000000001',
      fingerprint: 'pi-create'
    },
    now: 1_800_000_000_000
  })
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  const resolveEnvironment = vi.fn(async () => ({
    PATH: '/host/bin',
    HOME: '/host/home',
    PI_CODING_AGENT_DIR: '/inherited/wrong'
  }))
  const resolveCommand = vi.fn((..._input: unknown[]) => '/host/bin/pi')
  const settings: { agentCmdOverrides: Record<string, string> } = { agentCmdOverrides: {} }
  const resolver = createPiRpcLaunchResolver({
    store,
    resolveWorkspacePath: async () => workspace,
    resolveEnvironment,
    resolveCommandSettings: () => settings,
    resolveCommand,
    probeVersion
  })
  const prior = (
    file: string,
    origin: AgentSessionProviderHandleLink['origin'] = 'created'
  ): AgentSessionProviderHandleLink => ({
    linkId: 'prior-link',
    handle: { transport: 'jsonl-rpc', agent: 'pi', nativeId: file },
    origin,
    mintedAtFence: 1,
    observedAt: 100
  })
  const withPrior = (link: AgentSessionProviderHandleLink) => {
    vi.spyOn(store, 'getRecord').mockReturnValue({ ...record, providerHandleChain: [link] })
  }
  return { store, record, workspace, resolver, resolveCommand, settings, prior, withPrior }
}

describe('Pi host launch resolution', () => {
  it('refuses acquisition if the selected binary was replaced by an unsupported version', async () => {
    const h = await setup()
    probeVersion.mockResolvedValue(false)
    await expect(h.resolver(identity)).rejects.toThrow('structured_agent_session_unsupported')
    expect(probeVersion).toHaveBeenCalledWith(
      {
        program: '/host/bin/pi',
        cwd: h.workspace,
        env: { PATH: '/host/bin', HOME: '/host/home', PI_CODING_AGENT_DIR: '/host/account' }
      },
      expect.any(Function)
    )
  })

  it('uses the runtime workspace, binary and account home for a new folder session', async () => {
    const h = await setup()
    const launch = await h.resolver(identity)
    expect(launch).toMatchObject({
      command: '/host/bin/pi',
      cwd: h.workspace,
      env: { PATH: '/host/bin', HOME: '/host/home', PI_CODING_AGENT_DIR: '/host/account' },
      previous: null,
      fullAccess: true
    })
    expect(h.resolveCommand).toHaveBeenCalledWith('pi', {
      pathEnv: '/host/bin',
      homePath: '/host/home'
    })
  })

  it('resolves Pi again after one environment refresh when the snapshot has no Pi', async () => {
    const h = await setup()
    let path = '/before-install'
    const refresh = vi.fn(async () => {
      path = '/host/bin'
    })
    const resolver = createPiRpcLaunchResolver({
      store: h.store,
      resolveWorkspacePath: async () => h.workspace,
      resolveEnvironment: async () => ({ PATH: path, HOME: '/host/home' }),
      refreshAfterMissingProgram: refresh,
      resolveCommand: (name, options) => (options?.pathEnv === '/host/bin' ? '/host/bin/pi' : name),
      probeVersion
    })
    await expect(resolver(identity)).resolves.toMatchObject({
      command: '/host/bin/pi',
      env: { PATH: '/host/bin' }
    })
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('starts a fresh session after clear without reading the previous file', async () => {
    const h = await setup()
    const old = join(root, 'old-malformed.jsonl')
    await writeFile(old, 'not a Pi session header')
    vi.spyOn(h.store, 'getRecord').mockReturnValue({
      ...h.record,
      providerHandleChain: [],
      providerContextBoundary: { operationId: 'clear', afterFence: 2, clearedAt: 100 }
    })
    const launch = await h.resolver({ ...identity, providerHandle: h.prior(old).handle })
    expect(launch.previous).toBeNull()
    expect(launch.sessionFile).toBeUndefined()
    expect(launch.forkFile).toBeUndefined()
    expect(launch.replacement).toBeUndefined()
    expect(buildPiRpcLaunch(launch).args).toEqual(['--mode', 'rpc'])
    expect(piRpcProviderLink(launch, join(root, 'fresh.jsonl'), 3, 'fresh', 101).origin).toBe(
      'created'
    )
  })

  it('spawns the binary the Command setting names, and refuses one that is not runnable', async () => {
    const h = await setup()
    h.settings.agentCmdOverrides = { pi: `"${process.execPath}"` }
    await expect(h.resolver(identity)).resolves.toMatchObject({ command: process.execPath })
    expect(h.resolveCommand).not.toHaveBeenCalled()

    probeVersion.mockClear()
    h.settings.agentCmdOverrides = { pi: '/missing/pi' }
    await expect(h.resolver(identity)).rejects.toMatchObject({
      reason: 'agentCommandNotRunnable'
    })
    expect(probeVersion).not.toHaveBeenCalled()
  })

  it('resumes the same directory and forks a session from a different directory', async () => {
    const h = await setup()
    const same = join(root, 'same.jsonl')
    await writeFile(same, `${JSON.stringify({ type: 'session', cwd: h.workspace })}\n`)
    h.withPrior(h.prior(same))
    const resumed = await h.resolver(identity)
    expect(resumed.sessionFile).toBe(same)
    expect(resumed.forkFile).toBeUndefined()
    expect(piRpcProviderLink(resumed, same, 2, 'next', 200).origin).toBe('resumed')
    expect(() => piRpcProviderLink(resumed, join(root, 'wrong.jsonl'), 2, 'bad', 200)).toThrow(
      'different session file'
    )

    const elsewhere = join(root, 'elsewhere.jsonl')
    await writeFile(elsewhere, `${JSON.stringify({ type: 'session', cwd: join(root, 'other') })}\n`)
    h.withPrior(h.prior(elsewhere))
    const forked = await h.resolver(identity)
    expect(forked.forkFile).toBe(elsewhere)
    expect(forked.sessionFile).toBeUndefined()
    expect(piRpcProviderLink(forked, join(root, 'fork.jsonl'), 2, 'fork', 200)).toMatchObject({
      origin: 'forked',
      forkedFromKey: agentSessionProviderHandleKey(h.prior(elsewhere).handle)
    })
    expect(() => piRpcProviderLink(forked, elsewhere, 2, 'bad', 200)).toThrow('did not fork')
  })

  it('resumes the stored session file after Quirky restarts and reopens the store', async () => {
    const h = await setup()
    const file = join(root, 'conversation.jsonl')
    await writeFile(file, `${JSON.stringify({ type: 'session', cwd: h.workspace })}\n`)
    const fence = h.record.lease.runtimeFence
    await h.store.commitProcessIdentity({
      sessionId: identity.sessionId,
      fence,
      process: { hostId: 'local', pid: 4242, processStartTimeMs: 1, spawnToken: 'spawn-pi' },
      now: 1_800_000_000_001
    })
    await h.store.proveOwner({
      sessionId: identity.sessionId,
      fence,
      link: { ...h.prior(file), mintedAtFence: fence },
      now: 1_800_000_000_002
    })
    // A restart: the store is closed and a fresh one reads the record back from disk.
    closeTestJournalHostDatabase(root)
    const reopened = await openTestAgentSessionRecordStore(root)
    const launch = await createPiRpcLaunchResolver({
      store: reopened,
      resolveWorkspacePath: async () => h.workspace,
      resolveEnvironment: async () => ({ PATH: '/host/bin', HOME: '/host/home' }),
      resolveCommand: () => '/host/bin/pi',
      probeVersion
    })(identity)
    expect(launch.sessionFile).toBe(file)
    expect(buildPiRpcLaunch(launch).args).toEqual(['--mode', 'rpc', '--session', file])
  })

  it('distinguishes an unsaved creation from an existing session that could not restore', async () => {
    const h = await setup()
    const missing = join(root, 'missing.jsonl')
    h.withPrior(h.prior(missing))
    const unsaved = await h.resolver(identity)
    expect(unsaved.replacement).toBe('unsaved')
    expect(piRpcProviderLink(unsaved, join(root, 'new.jsonl'), 2, 'new', 200)).toMatchObject({
      origin: 'created',
      supersedesKey: agentSessionProviderHandleKey(h.prior(missing).handle)
    })
    h.withPrior(h.prior(missing, 'resumed'))
    const lost = await h.resolver(identity)
    expect(lost.replacement).toBe('restore-failed')
    expect(
      piRpcProviderLink(lost, join(root, 'replacement.jsonl'), 2, 'replace', 200)
    ).toMatchObject({ replaces: { reason: 'restore-failed', replacedAt: 200 } })
  })

  it('refuses a different execution host and a foreign account home before resolving paths', async () => {
    const h = await setup()
    const record = h.store.getRecord(identity.sessionId)
    if (!record) {
      throw new Error('record missing')
    }
    vi.spyOn(h.store, 'getRecord').mockReturnValue({
      ...record,
      location: { ...record.location, executionHostId: 'ssh:remote' }
    })
    await expect(h.resolver(identity)).rejects.toThrow('run on the local host')
    vi.spyOn(h.store, 'getRecord').mockReturnValue({
      ...record,
      accountHome: { variable: 'CODEX_HOME', path: '/wrong' }
    })
    await expect(h.resolver(identity)).rejects.toThrow('account home')
    expect(h.resolveCommand).not.toHaveBeenCalled()
  })
})

describe('Pi launch folder of a floating chat', () => {
  async function floatingSetup(launchDirectory?: string) {
    const h = await setup()
    const moved = join(root, 'moved-setting')
    await mkdir(moved)
    const floating = {
      ...h.record,
      location: { ...h.record.location, workspaceId: FLOATING_TERMINAL_WORKTREE_ID },
      ...(launchDirectory ? { launchDirectory } : {})
    }
    vi.spyOn(h.store, 'getRecord').mockReturnValue(floating)
    const pinLaunchDirectory = vi.spyOn(h.store, 'pinLaunchDirectory').mockResolvedValue(floating)
    const resolveWorkspacePath = vi.fn(async () => moved)
    const resolver = createPiRpcLaunchResolver({
      store: h.store,
      resolveWorkspacePath,
      resolveEnvironment: async () => ({ PATH: '/host/bin', HOME: '/host/home' }),
      resolveCommand: () => '/host/bin/pi',
      probeVersion
    })
    return { ...h, floating, moved, resolver, resolveWorkspacePath, pinLaunchDirectory }
  }

  it('resumes in the pinned folder after the floating setting moved, without forking', async () => {
    const h = await floatingSetup(join(root, 'workspace'))
    const file = join(root, 'pinned.jsonl')
    await writeFile(file, `${JSON.stringify({ type: 'session', cwd: h.workspace })}\n`)
    vi.spyOn(h.store, 'getRecord').mockReturnValue({
      ...h.floating,
      providerHandleChain: [h.prior(file)]
    })
    const launch = await h.resolver(identity)
    expect(launch.cwd).toBe(h.workspace)
    expect(launch.sessionFile).toBe(file)
    expect(launch.forkFile).toBeUndefined()
    expect(h.resolveWorkspacePath).not.toHaveBeenCalled()
  })

  it('refuses with the folder-missing reason when the pinned folder is gone', async () => {
    const h = await floatingSetup(join(root, 'gone'))
    await expect(h.resolver(identity)).rejects.toMatchObject({
      name: 'AgentSessionPreSpawnError',
      reason: 'launchFolderMissing'
    })
    expect(probeVersion).not.toHaveBeenCalled()
  })

  it('pins an unpinned floating record to the folder its first launch runs in', async () => {
    const h = await floatingSetup()
    await expect(h.resolver(identity)).resolves.toMatchObject({ cwd: h.moved })
    expect(h.pinLaunchDirectory).toHaveBeenCalledExactlyOnceWith(identity.sessionId, h.moved)
  })

  it('launches an adopted folder chat in its recorded subfolder', async () => {
    const h = await setup()
    const subfolder = join(h.workspace, 'adopted')
    await mkdir(subfolder)
    vi.spyOn(h.store, 'getRecord').mockReturnValue({ ...h.record, launchDirectory: subfolder })
    await expect(h.resolver(identity)).resolves.toMatchObject({ cwd: subfolder })
  })
})

describe('Pi launch skills and visuals', () => {
  const VISUALS: NativeChatVisualsLaunch = {
    folder: '/state/chat-scratch/abc',
    skill: { pluginDir: '/app/native-chat-visuals', skillsRoot: '/app/native-chat-visuals/skills' }
  }

  async function resolverWith(options: { visuals: boolean; sharedSkills?: PrepareSharedSkills }) {
    const h = await setup()
    const resolver = createPiRpcLaunchResolver({
      store: h.store,
      resolveWorkspacePath: async () => h.workspace,
      resolveEnvironment: async () => ({
        PATH: '/host/bin',
        HOME: '/host/home',
        [NATIVE_CHAT_SCRATCH_DIR_ENV]: '/another/chat'
      }),
      resolveCommand: () => '/host/bin/pi',
      // As the real probe: the release is read, then the launch's gate decides.
      probeVersion: async (_input, supports) => supports('1.5.2'),
      prepareVisuals: async () => (options.visuals ? VISUALS : null),
      ...(options.sharedSkills ? { prepareSharedSkills: options.sharedSkills } : {})
    })
    return resolver
  }

  const delivering = () =>
    vi.fn<PrepareSharedSkills>(async ({ channel }) =>
      sharedSkillLaunchFixture({ engine: 'pi', channel, delivered: channel === 'pi-skill' })
    )

  it("loads the bundle and Quirky's skills by --skill and names the chat's scratch folder", async () => {
    const prepare = delivering()
    const launch = await (await resolverWith({ visuals: true, sharedSkills: prepare }))(identity)
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'pi-skill', quirkySkillsRoot: VISUALS.skill.skillsRoot })
    )
    expect(launch.extraArgs).toEqual([
      '--skill',
      TEST_SHARED_SKILL_BUNDLE.skillRoot,
      '--skill',
      VISUALS.skill.skillsRoot
    ])
    expect(buildPiRpcLaunch(launch).args).toEqual(['--mode', 'rpc', ...(launch.extraArgs ?? [])])
    expect(launch.env?.[NATIVE_CHAT_SCRATCH_DIR_ENV]).toBe(VISUALS.folder)
    expect(launch.envToDelete).not.toContain(NATIVE_CHAT_SCRATCH_DIR_ENV)
  })

  it('loads the filtered Quirky links, never the shipped folder, once a Quirky skill is switched off', async () => {
    const prepare = vi.fn<PrepareSharedSkills>(async ({ channel }) =>
      sharedSkillLaunchFixture({
        engine: 'pi',
        channel,
        delivered: true,
        quirkyFiltered: 'built'
      })
    )
    const launch = await (await resolverWith({ visuals: true, sharedSkills: prepare }))(identity)
    expect(launch.extraArgs).toEqual([
      '--skill',
      TEST_SHARED_SKILL_BUNDLE.skillRoot,
      '--skill',
      TEST_QUIRKY_BUNDLE_LINKS.skillRoot
    ])
    expect(launch.env?.[NATIVE_CHAT_SCRATCH_DIR_ENV]).toBe(VISUALS.folder)
  })

  it('loads no Quirky skills when the filtered set could not be built', async () => {
    const prepare = vi.fn<PrepareSharedSkills>(async ({ channel }) =>
      sharedSkillLaunchFixture({
        engine: 'pi',
        channel,
        delivered: false,
        quirkyFiltered: 'unbuilt'
      })
    )
    const launch = await (await resolverWith({ visuals: true, sharedSkills: prepare }))(identity)
    expect(launch).not.toHaveProperty('extraArgs')
  })

  it('without visuals, drops an inherited scratch folder and loads only the bundle', async () => {
    const launch = await (
      await resolverWith({ visuals: false, sharedSkills: delivering() })
    )(identity)
    expect(launch.extraArgs).toEqual(['--skill', TEST_SHARED_SKILL_BUNDLE.skillRoot])
    expect(launch.env).not.toHaveProperty(NATIVE_CHAT_SCRATCH_DIR_ENV)
    expect(launch.envToDelete).toContain(NATIVE_CHAT_SCRATCH_DIR_ENV)
  })

  it('passes no --skill when the chat has nothing to load', async () => {
    const launch = await (await resolverWith({ visuals: false }))(identity)
    expect(launch).not.toHaveProperty('extraArgs')
  })
})

describe('the launch of a delegated task', () => {
  const task: DelegatedTaskGrant = {
    taskId: 'edit-1',
    delegationId: 'delegation-1',
    kind: 'edit',
    title: 'Retry',
    tools: ['read', 'edit'],
    paths: [],
    directory: '/state/delegated-tasks/delegation-1/edit-1/files',
    deadlineAt: 1_800_000_600_000,
    budgetMicros: 1_000_000,
    background: false,
    reviews: null
  }

  async function launchAs(over: Partial<AgentSessionPeerOf>, stateDirectory?: string) {
    const h = await setup()
    vi.spyOn(h.store, 'getRecord').mockReturnValue({
      ...h.record,
      peerOf: {
        leadSessionId: 'lead',
        peerKey: 'task:edit-1',
        peer: {
          name: 'Edit: Retry',
          agent: 'pi',
          model: 'model-a',
          effort: null,
          color: 'peer-1',
          harnessVersion: null
        },
        lastContextItemId: null,
        retiredAt: null,
        task,
        ...over
      }
    })
    return createPiRpcLaunchResolver({
      store: h.store,
      resolveWorkspacePath: async () => h.workspace,
      resolveEnvironment: async () => ({ PATH: '/host/bin', HOME: '/host/home' }),
      resolveCommand: () => '/host/bin/pi',
      probeVersion,
      ...(stateDirectory ? { stateDirectory } : {})
    })(identity)
  }

  it('runs in the task’s copy with nothing loaded but the guard', async () => {
    const launch = await launchAs({}, '/state')
    expect(launch.cwd).toBe(task.directory)
    expect(launch.extraArgs).toEqual([
      '--no-extensions',
      '--no-mcp',
      '--no-skills',
      '--no-prompt-templates',
      '--no-builtin-tools',
      '-e',
      '/state/delegated-tasks/delegation-1/edit-1/guard.mjs'
    ])
  })

  it.each([
    ['is over', { retiredAt: 1 }, '/state'],
    ['has a grant this build can’t read', { task: { ...task, budgetMicros: -1 } }, '/state'],
    ['has no folder for its guard', {}, undefined]
  ])('never starts a task that %s as an ordinary chat', async (_name, over, stateDirectory) => {
    await expect(launchAs(over, stateDirectory)).rejects.toThrow('This delegated task is over.')
  })
})

describe('a plugin agent’s launch', () => {
  const agent = 'pi-bolt-p0123456789'
  const profile: PiRpcAgentProfile = {
    agent,
    displayName: 'Pi-Bolt',
    resolveCommand: () => '/host/bin/pi-bolt',
    extraArgs: ['--verbose'],
    versionArgs: ['version', '--plain'],
    checkVersion: (output) => ({ supported: output.startsWith('Pi-Bolt 1.'), found: null }),
    supportsSkillFlag: () => false
  }

  async function launchWith(output: string | null, handleAgent = agent) {
    const h = await setup()
    const file = join(h.workspace, 'session.jsonl')
    await writeFile(file, `${JSON.stringify({ type: 'session', cwd: h.workspace })}\n`)
    const record = h.store.getRecord(identity.sessionId)
    if (!record) {
      throw new Error('record missing')
    }
    const previous: AgentSessionProviderHandleLink = {
      linkId: 'previous',
      handle: { transport: 'jsonl-rpc', agent: handleAgent, nativeId: file },
      origin: 'created',
      mintedAtFence: 0,
      observedAt: 1
    }
    const readVersionOutput = vi.fn(async (_input: { args: readonly string[] }) => output)
    const environment = async () => ({ PATH: '/host/bin', HOME: '/host/home' })
    const launch = piRpcLaunchPart({ profile, readVersionOutput })(
      {
        record: { ...record, providerHandleChain: [previous] },
        launchDirectory: async () => h.workspace,
        baseEnvironment: environment,
        launchEnv: () => ({}),
        environment,
        visuals: async () => null,
        sharedSkills: async () => null,
        markSharedSkillDeliveryRefused: () => {},
        commandSettings: () => ({})
      },
      identity
    )
    return { launch, file, readVersionOutput }
  }

  it('resumes its own handle and reads the version with the declared arguments', async () => {
    const { launch, file, readVersionOutput } = await launchWith('Pi-Bolt 1.5.0')
    await expect(launch).resolves.toMatchObject({
      launch: {
        command: '/host/bin/pi-bolt',
        displayName: 'Pi-Bolt',
        extraArgs: ['--verbose'],
        sessionFile: file
      }
    })
    expect(readVersionOutput).toHaveBeenCalledWith(
      expect.objectContaining({ args: ['version', '--plain'] })
    )
    const resolved = { ...(await launch).launch, cwd: '/workspace' }
    const link = piRpcProviderLink(resolved, file, 2, 'next', 2, agent)
    expect(link.handle).toMatchObject({ agent })
  })

  it('refuses built-in Pi’s handle', async () => {
    const { launch } = await launchWith('Pi-Bolt 1.5.0', 'pi')
    await expect(launch).rejects.toThrow('Pi-Bolt resume handle')
  })

  it.each(['Pi-Bolt 0.9.2, Pi 1.10.0', null])(
    'refuses a release it cannot run: %s',
    async (out) => {
      const { launch } = await launchWith(out)
      await expect(launch).rejects.toThrow('structured_agent_session_unsupported')
    }
  )
})

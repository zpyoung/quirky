import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type * as DeclaredAcpLaunchSpecModule from '../acp/acp-declared-launch-spec'
import type { AcpLaunchSpec } from '../acp/acp-launch-specs'
import type { ApprovedPluginAgent, PluginApprovalRow } from '../../shared/plugins/plugin-approval'
import { agentChatPermissionModes } from '../../shared/agent-chat-permission-mode'
import type { PiRpcAgentProfile } from '../pi/rpc-agent-profile'
import { resolvePiRpcInvocation } from '../pi/rpc-launch-resolution'
import { createStructuredAgentRoster } from '../runtime/structured-agent-roster'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentModelCatalogContext,
  StructuredAgentRuntimeRegistration
} from '../runtime/structured-agent-runtime-registration-types'
import {
  testAdapter,
  testPluginRegistration
} from '../runtime/structured-agent-roster.test-support'
import { installPluginAgentRegistration } from './plugin-agent-registration'
import { testApprovedAgent, testHarness } from './plugin-agent-registration.test-support'

const acpSpecs = vi.hoisted((): AcpLaunchSpec[] => [])
vi.mock('../acp/acp-declared-launch-spec', async (importOriginal) => {
  const actual = await importOriginal<typeof DeclaredAcpLaunchSpecModule>()
  return {
    declaredAcpLaunchSpec: (...args: Parameters<typeof actual.declaredAcpLaunchSpec>) => {
      const spec = actual.declaredAcpLaunchSpec(...args)
      acpSpecs.push(spec)
      return spec
    }
  }
})

const PI = testApprovedAgent()
const ACP = testApprovedAgent({
  harness: testHarness({ id: 'helper', title: 'Helper', driver: 'acp', command: './bin/helper' }),
  resolvedPath: '/plugins/bolt/bin/helper',
  iconDataUrl: 'data:image/png;base64,AAAA'
})

function setup(initial: ApprovedPluginAgent[], rows: PluginApprovalRow[] = []) {
  // `onDisk` is what a fresh read finds; until one runs, `approved` is the cached answer.
  const state: {
    approved: ApprovedPluginAgent[]
    rows: PluginApprovalRow[]
    onDisk?: ApprovedPluginAgent[] | Error
  } = { approved: initial, rows }
  let changed = () => {}
  const profiles: PiRpcAgentProfile[] = []
  const contexts: StructuredAgentAdapterContext[] = []
  const listings: StructuredAgentModelCatalogContext[] = []
  const roster = createStructuredAgentRoster()
  const host = {
    mount: vi.fn(),
    unmount: vi.fn(async () => {}),
    storedAgents: () => [],
    storedDriver: () => null
  }
  // Plugins initialize after the session host may exist.
  roster.attach(host)
  const registration = installPluginAgentRegistration({
    roster,
    approvals: {
      approvedAgents: () => state.approved,
      rows: async () => {
        if (state.onDisk instanceof Error) {
          throw state.onDisk
        }
        state.approved = state.onDisk ?? state.approved
        return state.rows
      },
      onChanged: (listener) => {
        changed = listener
        return () => {}
      }
    },
    createPiRpcRegistration: (profile): StructuredAgentRuntimeRegistration => {
      profiles.push(profile)
      return {
        ...testPluginRegistration(profile.agent),
        modelCatalog: (context) => {
          listings.push(context)
          return { kind: 'unavailable', reason: 'test' }
        },
        createAdapter: (context) => {
          contexts.push(context)
          return testAdapter()
        }
      }
    }
  })
  const change = async (approved: ApprovedPluginAgent[]) => {
    state.approved = approved
    changed()
    await registration.reconcile()
  }
  const find = (agent: string) => roster.find(agent)
  /** A chat start or resume of the Pi agent, as far as naming the program it would run. */
  const startPi = () => {
    if (contexts.length === 0) {
      find(PI.agent)?.createAdapter(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a launch here reads only the agent's environment.
        {
          environment: { resolveAgentEnvironment: async () => ({ PATH: '/usr/bin:/bin' }) }
        } as unknown as StructuredAgentAdapterContext
      )
    }
    return resolvePiRpcInvocation({
      accountDir: '/home/test/.pi/agent',
      profile: profiles[0],
      resolveEnvironment: () => contexts[0].environment.resolveAgentEnvironment(PI.agent)
    })
  }
  /** The environment a model listing of the Pi agent starts from. */
  const listPi = () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a listing here reads only the agent's environment.
    find(PI.agent)?.modelCatalog({
      environment: { resolveAgentEnvironment: async () => ({ PATH: '/usr/bin:/bin' }) }
    } as unknown as StructuredAgentModelCatalogContext)
    return listings.at(-1)?.environment.resolveAgentEnvironment(PI.agent)
  }
  return { state, roster, host, profiles, registration, change, find, startPi, listPi }
}

const directory = mkdtempSync(join(tmpdir(), 'quirky-plugin-agent-'))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

/** A supported release that leaves `<path>.ran` behind each time it runs. */
function program(name: string): string {
  const path = join(directory, name)
  writeFileSync(path, `#!/bin/sh\n: > "$0.ran"\necho 'Pi-Bolt 1.5.0'\n`)
  chmodSync(path, 0o755)
  return path
}

describe('plugin agent registration', () => {
  it('runs each approved agent on its driver, on a host that already exists', async () => {
    const { registration, host, find, profiles } = setup([PI, ACP])
    await registration.reconcile()

    for (const { agent } of [PI, ACP]) {
      expect(host.mount).toHaveBeenCalledWith(find(agent))
    }
    expect(profiles.map(({ agent, displayName }) => [agent, displayName])).toEqual([
      [PI.agent, 'Pi-Bolt']
    ])
    expect(find(PI.agent)).toMatchObject({
      presentation: { displayName: 'Pi-Bolt', driver: 'pi-rpc' },
      transcriptImport: null,
      sessionHistory: { rowAgents: ['pi'], binaryNames: ['pi-bolt'] }
    })
    expect(find(ACP.agent)).toMatchObject({
      definition: { agent: ACP.agent, handleTransport: 'acp' },
      presentation: { driver: 'acp', icon: ACP.iconDataUrl, plugin: { key: 'acme.bolt' } },
      transcriptImport: null,
      sessionHistory: { rowAgents: [] }
    })
    expect(agentChatPermissionModes(PI.agent)?.modes).toEqual(['full-access'])
    expect(agentChatPermissionModes(ACP.agent)?.modes).toEqual(['ask', 'full-access'])
  })

  it('removes the agents that are no longer approved and picks up a new declaration', async () => {
    const { registration, change, find, roster, profiles } = setup([PI, ACP])
    await registration.reconcile()
    const added = find(PI.agent)
    const before = roster.revision()

    await change([testApprovedAgent({ harness: testHarness({ title: 'Bolt', args: ['--fast'] }) })])

    expect(find(ACP.agent)).toBeNull()
    expect(find(PI.agent)).toBe(added)
    expect(find(PI.agent)?.presentation?.displayName).toBe('Bolt')
    expect(profiles[0]?.extraArgs).toEqual(['--fast'])
    expect(roster.revision()).toBeGreaterThan(before)
  })

  it('refuses to hand the Pi driver a program whose approval no longer holds', async () => {
    const { registration, change, profiles } = setup([
      testApprovedAgent({ resolvedPath: process.execPath })
    ])
    await registration.reconcile()
    expect(profiles[0]?.resolveCommand({})).toBe(process.execPath)

    await change([testApprovedAgent({ resolvedPath: process.execPath, problem: 'changed' })])
    expect(() => profiles[0]?.resolveCommand({})).toThrow('needs your approval')

    await change([testApprovedAgent({ resolvedPath: null, problem: 'program-missing' })])
    expect(() => profiles[0]?.resolveCommand({})).toThrow('brew install pi-bolt')
  })

  it('reads the Pi-Bolt release, and the Pi release for skills', async () => {
    const version = { args: ['version'], label: 'Pi-Bolt', supported: '>=1.4.0 <2.0.0' }
    const { registration, profiles } = setup([
      testApprovedAgent({ harness: testHarness({ version }) })
    ])
    await registration.reconcile()

    expect(profiles[0]?.versionArgs).toEqual(['version'])

    expect(profiles[0]?.checkVersion('Pi-Bolt 0.9.2, Pi 1.10.0')).toEqual({
      supported: false,
      found: '0.9.2'
    })
    expect(profiles[0]?.supportsSkillFlag('Pi-Bolt 1.5.0, Pi 1.10.0')).toBe(true)
    expect(profiles[0]?.supportsSkillFlag('Pi-Bolt 1.5.0')).toBe(false)
  })

  it('reports a declared agent that waits for approval', async () => {
    const { registration, roster } = setup(
      [],
      [
        {
          pluginKey: 'acme.bolt',
          pluginName: 'Bolt',
          pluginVersion: '1.0.0',
          subject: { kind: 'agent', id: 'pi-bolt' },
          title: 'Pi-Bolt',
          state: 'pending',
          fingerprint: 'unapproved',
          agent: {
            driver: 'pi-rpc',
            commandLine: ['pi-bolt'],
            resolvedPath: '/usr/local/bin/pi-bolt',
            fullAccess: true
          }
        }
      ]
    )
    await registration.reconcile()

    expect(roster.absent(PI.agent)).toMatchObject({
      reason: 'approval-needed',
      displayName: 'Pi-Bolt',
      sessionHistory: { rowAgents: ['pi'], binaryNames: ['pi-bolt'] }
    })
  })

  it('keeps the old driver until it can be removed, and starts nothing on it meanwhile', async () => {
    const pi = testApprovedAgent({ resolvedPath: process.execPath })
    const acp = testApprovedAgent({
      harness: testHarness({ driver: 'acp' }),
      resolvedPath: process.execPath,
      fingerprint: 'approved-2'
    })
    const { registration, change, find, host, profiles } = setup([pi])
    await registration.reconcile()
    const old = find(pi.agent)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // A change runs two passes here, and neither can stop the chats.
    host.unmount
      .mockRejectedValueOnce(new Error('still running'))
      .mockRejectedValueOnce(new Error('still running'))

    await change([acp])

    expect(find(pi.agent)).toBe(old)
    expect(() => profiles[0]?.resolveCommand({})).toThrow('needs your approval')
    await expect(old?.declaredLaunchCheck?.({ env: {}, cwd: directory })).resolves.toEqual({
      kind: 'approval-needed'
    })

    await registration.reconcile()

    expect(host.unmount).toHaveBeenCalledTimes(3)
    expect(find(pi.agent)?.presentation?.driver).toBe('acp')
    warn.mockRestore()
  })

  it('keeps an agent whose driver changed until the new one is approved', async () => {
    const pi = testApprovedAgent({ resolvedPath: process.execPath })
    const acp = testApprovedAgent({
      harness: testHarness({ driver: 'acp' }),
      resolvedPath: process.execPath
    })
    const { registration, change, find, host, profiles } = setup([pi])
    await registration.reconcile()
    const old = find(pi.agent)

    await change([{ ...acp, problem: 'changed' }])

    expect(find(pi.agent)).toBe(old)
    expect(host.unmount).not.toHaveBeenCalled()
    expect(() => profiles[0]?.resolveCommand({})).toThrow('needs your approval')

    await change([{ ...acp, fingerprint: 'approved-2' }])

    expect(host.unmount).toHaveBeenCalledOnce()
    expect(find(pi.agent)?.presentation?.driver).toBe('acp')
  })

  it('starts a Pi chat only while a fresh read of the approval still matches', async () => {
    const pi = testApprovedAgent({ resolvedPath: process.execPath })
    const { registration, state, startPi } = setup([pi])
    await registration.reconcile()
    await expect(startPi()).resolves.toMatchObject({ command: process.execPath })

    state.onDisk = [{ ...pi, problem: 'changed' }]
    await expect(startPi()).rejects.toThrow('needs your approval')

    state.approved = [pi]
    state.onDisk = new Error('manifest unreadable')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(startPi()).rejects.toThrow('could not be checked')
    warn.mockRestore()
  })

  it('reads the approval afresh before a version check or a model listing', async () => {
    const resolvedPath = program('checked')
    const pi = testApprovedAgent({ resolvedPath })
    const { registration, state, find, listPi } = setup([pi])
    await registration.reconcile()
    const check = () =>
      find(pi.agent)?.declaredLaunchCheck?.({ env: { PATH: '/usr/bin:/bin' }, cwd: directory })

    state.onDisk = [{ ...pi, problem: 'changed' }]
    await expect(check()).resolves.toEqual({ kind: 'approval-needed' })
    state.approved = [pi]
    await expect(listPi()).rejects.toThrow('needs your approval')
    state.onDisk = new Error('manifest unreadable')
    state.approved = [pi]
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(check()).resolves.toBe('inconclusive')
    await expect(listPi()).rejects.toThrow('could not be checked')
    warn.mockRestore()
    expect(existsSync(`${resolvedPath}.ran`)).toBe(false)

    state.onDisk = [pi]
    await expect(check()).resolves.toBeNull()
    await expect(listPi()).resolves.toEqual({ PATH: '/usr/bin:/bin' })
    expect(existsSync(`${resolvedPath}.ran`)).toBe(true)
  })

  it('stops following approvals once disposed', async () => {
    const { registration, change, find } = setup([PI])
    await registration.reconcile()

    registration.dispose()
    await change([])

    expect(find(PI.agent)).not.toBeNull()
  })

  it('leaves the roster alone once disposed, though a removal was still under way', async () => {
    const { registration, change, find, host } = setup([PI])
    await registration.reconcile()
    const mounted = host.mount.mock.calls.length
    let finishRemoval = () => {}
    host.unmount.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishRemoval = resolve
        })
    )

    const changing = change([ACP])
    await vi.waitFor(() => expect(host.unmount).toHaveBeenCalled())
    registration.dispose()
    finishRemoval()
    await changing

    expect(find(ACP.agent)).toBeNull()
    expect(host.mount).toHaveBeenCalledTimes(mounted)
  })

  it('runs a Pi chat with the arguments of the approval that was checked', async () => {
    const harness = testHarness({ args: ['--approved'], version: PI.harness.version })
    const pi = testApprovedAgent({ harness, resolvedPath: process.execPath })
    const { registration, state, startPi, profiles } = setup([pi])
    await registration.reconcile()
    await startPi()

    state.approved = [
      { ...pi, harness: testHarness({ args: ['--unapproved'] }), problem: 'changed' }
    ]

    expect(profiles[0]?.extraArgs).toEqual(['--approved'])
  })

  it('starts a program only under the approval its arguments were read from', async () => {
    const resolvedPath = program('pinned')
    const pi = testApprovedAgent({ resolvedPath })
    const { registration, state, startPi, profiles } = setup([pi])
    await registration.reconcile()
    await startPi()
    const start = profiles[0]?.pinStart?.()
    const spawn = vi.fn()

    await start?.(resolvedPath, spawn)
    expect(spawn).toHaveBeenCalledTimes(1)

    state.onDisk = [{ ...pi, fingerprint: 'approved-2' }]
    await expect(start?.(resolvedPath, spawn)).rejects.toThrow('needs your approval')
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('runs an ACP program only after a fresh read of its approval', async () => {
    const resolvedPath = program('helper')
    const acp = { ...ACP, resolvedPath, harness: { ...ACP.harness, args: ['--acp'] } }
    const { registration, state } = setup([acp])
    await registration.reconcile()
    const spec = acpSpecs.at(-1)
    const verify = async () =>
      spec?.verifyLaunch?.({
        command: resolvedPath,
        env: { PATH: '/usr/bin:/bin' },
        cwd: directory
      })

    state.onDisk = [{ ...acp, problem: 'changed' }]
    await expect(verify()).rejects.toThrow('needs your approval')
    state.approved = [acp]
    state.onDisk = new Error('manifest unreadable')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(verify()).rejects.toThrow('could not be checked')
    warn.mockRestore()
    expect(existsSync(`${resolvedPath}.ran`)).toBe(false)

    state.onDisk = [acp]
    await expect(verify()).resolves.toBeUndefined()
    state.approved = [
      { ...acp, harness: { ...acp.harness, args: ['--other'] }, problem: 'changed' }
    ]
    expect(spec?.args({ fullAccess: false })).toEqual(['--acp'])
  })
})

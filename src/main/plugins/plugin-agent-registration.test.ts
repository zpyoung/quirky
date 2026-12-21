import { describe, expect, it, vi } from 'vitest'
import type { ApprovedPluginAgent, PluginApprovalRow } from '../../shared/plugins/plugin-approval'
import { agentChatPermissionModes } from '../../shared/agent-chat-permission-mode'
import { createStructuredAgentRoster } from '../runtime/structured-agent-roster'
import type { StructuredAgentRuntimeRegistration } from '../runtime/structured-agent-runtime-registration-types'
import { testPluginRegistration } from '../runtime/structured-agent-roster.test-support'
import { installPluginAgentRegistration, type PiRpcAgentProfile } from './plugin-agent-registration'
import { testApprovedAgent, testHarness } from './plugin-agent-registration.test-support'

const PI = testApprovedAgent()
const ACP = testApprovedAgent({
  harness: testHarness({ id: 'helper', title: 'Helper', driver: 'acp', command: './bin/helper' }),
  resolvedPath: '/plugins/bolt/bin/helper',
  iconDataUrl: 'data:image/png;base64,AAAA'
})

function setup(initial: ApprovedPluginAgent[], rows: PluginApprovalRow[] = []) {
  const state = { approved: initial, rows }
  let changed = () => {}
  const profiles: PiRpcAgentProfile[] = []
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
      rows: async () => state.rows,
      onChanged: (listener) => {
        changed = listener
        return () => {}
      }
    },
    createPiRpcRegistration: (profile): StructuredAgentRuntimeRegistration => {
      profiles.push(profile)
      return testPluginRegistration(profile.agent)
    }
  })
  const change = async (approved: ApprovedPluginAgent[]) => {
    state.approved = approved
    changed()
    await registration.reconcile()
  }
  const find = (agent: string) => roster.find(agent)
  return { roster, host, profiles, registration, change, find }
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
})

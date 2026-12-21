import { describe, expect, it, vi } from 'vitest'
import {
  createStructuredAgentRoster,
  type StructuredAgentRosterHost
} from './structured-agent-roster'
import {
  TEST_ACP_AGENT,
  TEST_PI_AGENT,
  testPluginRegistration
} from './structured-agent-roster.test-support'
import { STRUCTURED_AGENT_IDS } from './structured-agent-ids'

function host(overrides: Partial<StructuredAgentRosterHost> = {}): StructuredAgentRosterHost {
  return {
    mount: vi.fn(),
    unmount: vi.fn(async () => {}),
    storedAgents: () => [],
    storedDriver: () => null,
    ...overrides
  }
}

const ids = (roster: ReturnType<typeof createStructuredAgentRoster>) =>
  roster.metadata().map(({ definition }) => definition.agent)

describe('structured agent roster', () => {
  it('starts with the static catalog, whose agents can be neither replaced nor removed', async () => {
    const roster = createStructuredAgentRoster()

    expect(ids(roster)).toEqual(STRUCTURED_AGENT_IDS)
    expect(() => roster.add(testPluginRegistration('claude'))).toThrow('structured_agent_builtin')
    await expect(roster.remove('claude')).rejects.toThrow('structured_agent_builtin')
    expect(ids(roster)).toEqual(STRUCTURED_AGENT_IDS)
  })

  it('adds an agent before or after a host exists, once', () => {
    const roster = createStructuredAgentRoster()
    const attached = host()
    const early = testPluginRegistration(TEST_PI_AGENT)
    const late = testPluginRegistration(TEST_ACP_AGENT, { driver: 'acp' })
    roster.add(early)
    roster.attach(attached)
    expect(attached.mount).toHaveBeenCalledWith(early)

    roster.add(late)

    expect(attached.mount).toHaveBeenCalledWith(late)
    expect(roster.find(TEST_ACP_AGENT)).toBe(late)
    expect(() => roster.add(testPluginRegistration(TEST_ACP_AGENT))).toThrow('registered twice')
  })

  it("keeps nothing of an agent the host refuses, and keeps the others' chats", () => {
    const roster = createStructuredAgentRoster()
    const refuse = host({
      mount: ({ definition }) => {
        if (definition.agent === TEST_PI_AGENT) {
          throw new Error('declares a capability its adapter has no compact for')
        }
      }
    })
    roster.add(testPluginRegistration(TEST_PI_AGENT))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    roster.attach(refuse)

    expect(ids(roster)).toEqual(STRUCTURED_AGENT_IDS)
    expect(() => roster.add(testPluginRegistration(TEST_PI_AGENT))).toThrow('no compact for')
    expect(roster.find(TEST_PI_AGENT)).toBeNull()
    warn.mockRestore()
  })

  it('drops an agent only after the host has stopped and closed it', async () => {
    const roster = createStructuredAgentRoster()
    const seen: boolean[] = []
    const changed = vi.fn()
    roster.attach(
      host({
        unmount: async () => {
          seen.push(ids(roster).includes(TEST_PI_AGENT))
        }
      })
    )
    roster.add(testPluginRegistration())
    roster.subscribe(changed)

    await Promise.all([roster.remove(TEST_PI_AGENT), roster.remove(TEST_PI_AGENT)])

    expect(seen).toEqual([true])
    expect(ids(roster)).not.toContain(TEST_PI_AGENT)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('keeps an agent whose chats could not be stopped', async () => {
    const roster = createStructuredAgentRoster()
    roster.attach(
      host({
        unmount: async () => {
          throw new Error('still running')
        }
      })
    )
    roster.add(testPluginRegistration())

    await expect(roster.remove(TEST_PI_AGENT)).rejects.toThrow('still running')
    expect(ids(roster)).toContain(TEST_PI_AGENT)
  })

  it('keeps the name and session history of an agent that left', async () => {
    const roster = createStructuredAgentRoster()
    roster.add(testPluginRegistration())
    expect(roster.absent(TEST_PI_AGENT)).toBeNull()

    await roster.remove(TEST_PI_AGENT)

    expect(roster.absent(TEST_PI_AGENT)).toMatchObject({
      displayName: 'Pi-Bolt',
      driver: 'pi-rpc',
      reason: 'plugin-off',
      sessionHistory: { rowAgents: ['pi'], binaryNames: ['pi-bolt'] }
    })
  })

  it("reads an unknown plugin agent's history off the chats this host stores", () => {
    const roster = createStructuredAgentRoster()
    const changed = vi.fn()
    roster.subscribe(changed)
    roster.attach(
      host({
        storedAgents: () => ['claude', TEST_PI_AGENT],
        storedDriver: (agent) => (agent === TEST_PI_AGENT ? 'pi-rpc' : null)
      })
    )
    expect(changed).toHaveBeenCalledTimes(1)
    expect(roster.absentAgents()).toMatchObject([{ agent: TEST_PI_AGENT, reason: 'plugin-off' }])

    expect(roster.absent(TEST_PI_AGENT)?.sessionHistory.rowAgents).toEqual(['pi'])
    expect(roster.absent(TEST_ACP_AGENT)).toBeNull()
  })

  it('reports an agent waiting for approval, and plugin-off once it is no longer listed', () => {
    const roster = createStructuredAgentRoster()
    const waiting = {
      agent: TEST_PI_AGENT,
      displayName: 'Pi-Bolt',
      driver: 'pi-rpc' as const,
      sessionHistory: testPluginRegistration().sessionHistory,
      reason: 'approval-needed' as const
    }
    roster.noteUnapproved([waiting])
    expect(roster.absentAgents()).toMatchObject([{ reason: 'approval-needed' }])

    roster.noteUnapproved([])

    expect(roster.absentAgents()).toMatchObject([{ reason: 'plugin-off' }])
  })

  it('raises its revision for an added, renamed or removed agent, and no other change', async () => {
    const roster = createStructuredAgentRoster()
    expect(roster.revision()).toBe(0)
    const names = { displayName: 'Pi-Bolt' }
    const registration = testPluginRegistration()
    roster.add({
      ...registration,
      presentation: {
        ...registration.presentation!,
        get displayName() {
          return names.displayName
        }
      }
    })
    expect(roster.revision()).toBe(1)
    roster.noteChanged()
    expect(roster.revision()).toBe(1)

    names.displayName = 'Bolt'
    roster.noteChanged()
    expect(roster.revision()).toBe(2)

    await roster.remove(TEST_PI_AGENT)
    expect(roster.revision()).toBe(3)
  })

  it('raises its revision when an agent leaves and returns as it was, with no read between', async () => {
    const roster = createStructuredAgentRoster()
    const registration = testPluginRegistration()
    roster.add(registration)
    const before = roster.revision()

    const removal = roster.remove(TEST_PI_AGENT)
    await removal
    roster.add(registration)

    expect(roster.revision()).toBe(before + 2)
  })

  it('raises its revision for a changed driver or capability', () => {
    const roster = createStructuredAgentRoster()
    const registration = testPluginRegistration()
    roster.add(registration)

    registration.presentation!.driver = 'acp'
    roster.noteChanged()
    expect(roster.revision()).toBe(2)

    registration.definition.capabilities.imagePrompts =
      !registration.definition.capabilities.imagePrompts
    roster.noteChanged()
    expect(roster.revision()).toBe(3)
  })
})

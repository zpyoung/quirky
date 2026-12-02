// A running chat's fresh view is rebuilt when a read finds it older than the inventory's lifetime,
// so a skill installed mid-chat shows as pending without any other event.

import { dirname } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../../shared/agent-session-record.test-fixture'
import type { SharedSkill, SharedSkillLaunch } from '../../../shared/native-chat-shared-skills'
import { SharedSkillSessionRegistry } from '../shared-skills/shared-skill-session-registry'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'
import { StructuredAgentSessionSharedSkills } from './structured-agent-session-shared-skills'

const inventoryBuilds: { skills: unknown[]; count: number } = vi.hoisted(() => ({
  skills: [],
  count: 0
}))

vi.mock('../shared-skills/shared-skill-inventory', () => ({
  buildSharedSkillInventory: async () => {
    inventoryBuilds.count += 1
    return { skills: inventoryBuilds.skills, builtAt: 0 }
  }
}))

const TTL_MS = 5 * 60_000

function skillNamed(name: string): SharedSkill {
  const file = `/home/.agents/skills/${name}/SKILL.md`
  return {
    key: `key:${name}`,
    displayName: name,
    frontmatterName: name,
    description: '',
    source: { kind: 'personal', label: 'Personal' },
    directoryPath: `/home/.agents/skills/${name}`,
    skillFilePath: file,
    copies: [file],
    contentHash: `hash:${name}`,
    shared: true
  }
}

function runningChat(launchOverrides: Partial<SharedSkillLaunch> = {}) {
  const registry = new SharedSkillSessionRegistry()
  const launch: SharedSkillLaunch = {
    view: { engine: 'codex', channel: 'codex-roots', entries: [] },
    bundle: null,
    snapshot: { builtAt: 1, entries: [] },
    deliveryRefused: false,
    ...launchOverrides
  }
  registry.set('session-1', launch)
  let now = 1_000
  const republish = vi.fn()
  const record = { ...agentSessionRecordFixture(), provider: 'codex' }
  const deps = {
    store: { getRecord: (id: string) => (id === 'session-1' ? record : null) },
    sharedSkills: { registry, homeDir: '/home' }
  }
  const skills = new StructuredAgentSessionSharedSkills({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the view reads only the store's record lookup and the shared-skill deps.
    deps: () => deps as unknown as StructuredAgentSessionHostDeps,
    republish,
    now: () => now
  })
  return { skills, republish, advance: (ms: number) => (now += ms) }
}

describe('StructuredAgentSessionSharedSkills view refresh', () => {
  it('marks a skill installed after the first view as pending once a read finds the view stale', async () => {
    inventoryBuilds.skills = []
    inventoryBuilds.count = 0
    const { skills, republish, advance } = runningChat()

    await skills.viewReady('session-1', 1_000)
    expect(inventoryBuilds.count).toBe(1)
    expect(skills.mergeCommands('session-1', [])).toEqual([])

    inventoryBuilds.skills = [skillNamed('deploy-check')]
    advance(TTL_MS + 1)
    skills.mergeCommands('session-1', [])
    await skills.viewReady('session-1', 1_000)

    expect(inventoryBuilds.count).toBe(2)
    expect(republish).toHaveBeenCalled()
    expect(skills.mergeCommands('session-1', [])).toEqual([
      expect.objectContaining({ name: 'deploy-check', pending: 'added' })
    ])
  })

  it('does not scan again for reads within the inventory lifetime', async () => {
    inventoryBuilds.skills = []
    inventoryBuilds.count = 0
    const { skills, advance } = runningChat()

    await skills.viewReady('session-1', 1_000)
    advance(TTL_MS - 1)
    skills.mergeCommands('session-1', [])
    await skills.viewReady('session-1', 1_000)

    expect(inventoryBuilds.count).toBe(1)
  })

  it('returns from a stale read without waiting for the rebuild', async () => {
    inventoryBuilds.skills = []
    inventoryBuilds.count = 0
    const { skills, advance } = runningChat()
    await skills.viewReady('session-1', 1_000)
    advance(TTL_MS + 1)

    expect(skills.mergeCommands('session-1', [])).toEqual([])
    expect(inventoryBuilds.count).toBe(1)
  })

  it('keeps Quirky skills pick-to-use on refresh when the launch could not deliver its filtered set', async () => {
    const bundled = '/app/resources/native-chat-visuals/skills/quirky-chat-visuals/SKILL.md'
    inventoryBuilds.skills = [
      {
        ...skillNamed('quirky-chat-visuals'),
        source: { kind: 'quirky', label: 'Quirky' },
        directoryPath: dirname(bundled),
        skillFilePath: bundled,
        copies: [bundled]
      }
    ]
    const { skills } = runningChat({ quirkyFiltered: true })

    await skills.viewReady('session-1', 1_000)

    expect(skills.freshFor('session-1')?.entries.map(({ state }) => state)).toEqual(['pickToUse'])
  })
})

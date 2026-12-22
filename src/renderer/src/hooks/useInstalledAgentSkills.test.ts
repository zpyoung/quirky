import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DiscoveredSkill, SkillDiscoveryResult } from '../../../shared/skills'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  _installedAgentSkillDiscoveryInternalsForTests,
  hasInstalledAgentSkill,
  hasInstalledAgentSkillNamed,
  notifyInstalledAgentSkillsRefreshed
} from './useInstalledAgentSkills'
import { localRuntimeApi } from '@/runtime/local-runtime-call.test-fixture'

afterEach(() => {
  _installedAgentSkillDiscoveryInternalsForTests.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function skill(overrides: Partial<DiscoveredSkill>): DiscoveredSkill {
  return {
    id: 'skill-1',
    name: 'Example Skill',
    description: null,
    providers: ['agent-skills'],
    sourceKind: 'home',
    sourceLabel: 'Agent skills home',
    rootPath: '/Users/test/.agents/skills',
    directoryPath: '/Users/test/.agents/skills/example-skill',
    skillFilePath: '/Users/test/.agents/skills/example-skill/SKILL.md',
    installed: true,
    updatedAt: null,
    ...overrides
  }
}

function discoveryResult(skills: DiscoveredSkill[] = []): SkillDiscoveryResult {
  return {
    skills,
    sources: [],
    scannedAt: Date.now()
  }
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('hasInstalledAgentSkill', () => {
  it('matches installed skills by summarized name', () => {
    expect(hasInstalledAgentSkill([skill({ name: 'quirky-cli' })], 'quirky-cli')).toBe(true)
  })

  it('matches installed skills by directory name when frontmatter has a display name', () => {
    expect(
      hasInstalledAgentSkill(
        [
          skill({
            name: 'Quirky CLI',
            directoryPath: 'C:\\Users\\test\\.agents\\skills\\quirky-cli'
          })
        ],
        'quirky-cli'
      )
    ).toBe(true)
  })

  it('ignores non-installed discovery entries', () => {
    expect(
      hasInstalledAgentSkill([skill({ name: 'quirky-cli', installed: false })], 'quirky-cli')
    ).toBe(false)
  })

  it('does not count repo or plugin skills when matching global installs', () => {
    expect(
      hasInstalledAgentSkill(
        [
          skill({
            name: 'quirky-cli',
            sourceKind: 'repo',
            sourceLabel: 'Repo test .agents',
            rootPath: '/repo/.agents/skills',
            directoryPath: '/repo/.agents/skills/quirky-cli',
            skillFilePath: '/repo/.agents/skills/quirky-cli/SKILL.md'
          }),
          skill({
            id: 'skill-2',
            name: 'quirky-cli',
            sourceKind: 'plugin',
            sourceLabel: 'Codex plugin cache',
            rootPath: '/Users/test/.codex/plugins/cache',
            directoryPath: '/Users/test/.codex/plugins/cache/vendor/quirky-cli',
            skillFilePath: '/Users/test/.codex/plugins/cache/vendor/quirky-cli/SKILL.md'
          })
        ],
        'quirky-cli',
        { sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS }
      )
    ).toBe(false)
  })

  it('counts home skills when matching global installs', () => {
    expect(
      hasInstalledAgentSkill([skill({ name: 'quirky-cli' })], 'quirky-cli', {
        sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
      })
    ).toBe(true)
  })

  it('matches installed skills by any accepted name', () => {
    expect(
      hasInstalledAgentSkillNamed(
        [skill({ name: 'linear-tickets' })],
        ['quirky-linear', 'linear-tickets']
      )
    ).toBe(true)
  })

  it('matches accepted names by POSIX directory basename', () => {
    expect(
      hasInstalledAgentSkillNamed(
        [
          skill({
            name: 'Linear Tickets',
            directoryPath: '/Users/test/.agents/skills/linear-tickets'
          })
        ],
        ['quirky-linear', 'linear-tickets']
      )
    ).toBe(true)
  })

  it('keeps aliases opt-in for unrelated single-name checks', () => {
    expect(hasInstalledAgentSkill([skill({ name: 'linear-tickets' })], 'quirky-linear')).toBe(false)
  })
})

describe('isOrchestrationSkillName', () => {
  it('matches only the orchestration skill name', () => {
    expect(
      _installedAgentSkillDiscoveryInternalsForTests.isOrchestrationSkillName(
        'quirky-orchestration'
      )
    ).toBe(true)
    expect(
      _installedAgentSkillDiscoveryInternalsForTests.isOrchestrationSkillName(
        ' Quirky-Orchestration '
      )
    ).toBe(true)
    expect(
      _installedAgentSkillDiscoveryInternalsForTests.isOrchestrationSkillName('computer-use')
    ).toBe(false)
  })
})

describe('discoverInstalledAgentSkills', () => {
  it('starts a fresh scan when a forced refresh arrives during a background scan', async () => {
    const firstScan = deferred<SkillDiscoveryResult>()
    const secondScan = deferred<SkillDiscoveryResult>()
    const discover = vi.fn<() => Promise<SkillDiscoveryResult>>()
    discover.mockReturnValueOnce(firstScan.promise)
    discover.mockReturnValueOnce(secondScan.promise)
    vi.stubGlobal('window', {
      api: { runtime: localRuntimeApi({ 'skills.discover': discover }) }
    })

    const backgroundRefresh =
      _installedAgentSkillDiscoveryInternalsForTests.discoverInstalledAgentSkills(false)
    const forcedRefresh =
      _installedAgentSkillDiscoveryInternalsForTests.discoverInstalledAgentSkills(true)

    expect(discover).toHaveBeenCalledTimes(1)

    const staleResult = discoveryResult([])
    firstScan.resolve(staleResult)
    await expect(backgroundRefresh).resolves.toBe(staleResult)

    expect(discover).toHaveBeenCalledTimes(2)

    const freshResult = discoveryResult([skill({ name: 'quirky-cli' })])
    secondScan.resolve(freshResult)
    await expect(forcedRefresh).resolves.toBe(freshResult)
  })

  it('lets completed-scan broadcasts reuse the cached result', async () => {
    const discover = vi
      .fn<() => Promise<SkillDiscoveryResult>>()
      .mockResolvedValue(discoveryResult([skill({ name: 'quirky-linear' })]))
    vi.stubGlobal('window', {
      api: { runtime: localRuntimeApi({ 'skills.discover': discover }) },
      dispatchEvent: vi.fn(),
      CustomEvent: class {}
    })

    await _installedAgentSkillDiscoveryInternalsForTests.discoverInstalledAgentSkills(true)
    notifyInstalledAgentSkillsRefreshed()
    const fromSubscribers = [1, 2, 3].map(() =>
      _installedAgentSkillDiscoveryInternalsForTests.discoverInstalledAgentSkills(false)
    )

    expect(discover).toHaveBeenCalledTimes(1)
    for (const pending of fromSubscribers) {
      await expect(pending).resolves.toMatchObject({
        skills: [expect.objectContaining({ name: 'quirky-linear' })]
      })
    }
    expect(discover).toHaveBeenCalledTimes(1)
  })

  it('forwards filters and isolates filtered discovery caches', async () => {
    const orchestrationResult = discoveryResult([skill({ name: 'quirky-orchestration' })])
    const computerUseResult = discoveryResult([skill({ name: 'quirky-computer-use' })])
    const discover = vi
      .fn()
      .mockResolvedValueOnce(orchestrationResult)
      .mockResolvedValueOnce(computerUseResult)
    vi.stubGlobal('window', { api: { runtime: localRuntimeApi({ 'skills.discover': discover }) } })

    await _installedAgentSkillDiscoveryInternalsForTests.discoverInstalledAgentSkills(
      false,
      undefined,
      undefined,
      ['quirky-orchestration'],
      GLOBAL_AGENT_SKILL_SOURCE_KINDS
    )
    await _installedAgentSkillDiscoveryInternalsForTests.discoverInstalledAgentSkills(
      false,
      undefined,
      undefined,
      ['quirky-computer-use'],
      GLOBAL_AGENT_SKILL_SOURCE_KINDS
    )

    expect(discover).toHaveBeenNthCalledWith(1, {
      names: ['quirky-orchestration'],
      sourceKinds: ['home']
    })
    expect(discover).toHaveBeenNthCalledWith(2, {
      names: ['quirky-computer-use'],
      sourceKinds: ['home']
    })
  })
})
